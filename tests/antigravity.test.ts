import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { antigravityAdapter } from "../src/providers/antigravity.ts";
import { runCommand } from "../src/core/run.ts";
import { configWith, fakeContext } from "./support/fixtures.ts";

/** 手元の agy usage --json の出力の形 */
const AGY_OUTPUT = JSON.stringify({
	conversation_id: "",
	status: "SUCCESS",
	response: "Gemini Models\tWeekly Limit Remaining\t0%\n",
	command: {
		name: "usage",
		data: {
			description: "Within each group, models share a weekly limit and a 5-hour limit.",
			groups: [
				{ name: "Gemini Models", buckets: [
					{ id: "gemini-weekly", window: "weekly", remaining_fraction: 0, reset_time: "2026-12-12T22:59:59Z" },
					{ id: "gemini-5h", window: "5h", disabled: true, remaining_fraction: 1 },
				] },
				{ name: "Claude and GPT models", buckets: [
					{ id: "3p-weekly", window: "weekly", remaining_fraction: 0.2336, reset_time: "2026-12-13T01:55:10Z" },
					{ id: "3p-5h", window: "5h", remaining_fraction: 1 },
				] },
			],
		},
	},
});

const failWith = (code: string, message = "boom") => async () => {
	throw Object.assign(new Error(message), { code });
};
const fetchWith = (stdout: string | (() => Promise<{ stdout: string }>), config = configWith()) => {
	const fake = fakeContext({ config, run: typeof stdout === "string" ? async () => ({ stdout }) : stdout });
	return { result: antigravityAdapter.fetch(fake.context), calls: fake.calls };
};
const windowsOf = async (stdout: string) => {
	const result = await fetchWith(stdout).result;
	assert.equal(result.kind, "ok");
	return result.kind === "ok" ? result.windows : [];
};

test("T055 実出力の形の JSON から、Gemini と Claude/GPT の 5h と wk の 4 枠を作る", async () => {
	const windows = await windowsOf(AGY_OUTPUT);
	assert.deepEqual(windows.map((entry) => `${entry.scope}:${entry.kind}`).sort(), ["Claude/GPT:5h", "Claude/GPT:wk", "Gemini:5h", "Gemini:wk"]);
});

test("T056 remaining_fraction 0.2336 を残量 23.36 に、reset_time をミリ秒にする", async () => {
	const weekly = (await windowsOf(AGY_OUTPUT)).find((entry) => entry.scope === "Claude/GPT" && entry.kind === "wk");
	assert.ok(weekly);
	assert.ok(Math.abs(weekly.remainingPercent! - 23.36) < 1e-9);
	assert.equal(weekly.resetsAt, Date.parse("2026-12-13T01:55:10Z"));
});

test("T057 disabled: true のバケットを active: false にする", async () => {
	const windows = await windowsOf(AGY_OUTPUT);
	assert.equal(windows.find((entry) => entry.scope === "Gemini" && entry.kind === "5h")!.active, false);
	assert.equal(windows.find((entry) => entry.scope === "Claude/GPT" && entry.kind === "5h")!.active, true);
});

test("T058 reset_time の無いバケットを resetsAt: null にする", async () => {
	const windows = await windowsOf(AGY_OUTPUT);
	assert.equal(windows.find((entry) => entry.scope === "Claude/GPT" && entry.kind === "5h")!.resetsAt, null);
});

const single = (group: string, bucket: Record<string, unknown>) => JSON.stringify({ status: "SUCCESS", command: { data: { groups: [{ name: group, buckets: [bucket] }] } } });

test("T059 知らない名前のグループは、名前を正規化して scope にする", async () => {
	const [only] = await windowsOf(single("Other <Models>", { window: "weekly", remaining_fraction: 0.5 }));
	assert.equal(only!.scope, "Other--Models-");
});

test("T060 window が 5h でも weekly でもないバケットを kind: x にする", async () => {
	const [only] = await windowsOf(single("Gemini Models", { window: "monthly", remaining_fraction: 0.5 }));
	assert.equal(only!.kind, "x");
	assert.equal(only!.remainingPercent, 50);
});

test("T061 run を usage --json の引数だけで呼び、コマンドは設定の antigravity.command である", async () => {
	const { result, calls } = fetchWith(AGY_OUTPUT, configWith({ antigravity: { command: "/opt/agy/bin/agy", timeoutSec: 7 } }));
	await result;
	assert.deepEqual(calls.run, [{ command: "/opt/agy/bin/agy", commandArguments: ["usage", "--json"], timeoutMs: 7000 }]);
});

test("T062 run が ENOENT で失敗すれば unavailable NOT_INSTALLED を返す", async () => {
	assert.deepEqual(await fetchWith(failWith("ENOENT")).result, { kind: "unavailable", reason: "NOT_INSTALLED" });
});

test("T063 run が ETIMEDOUT で失敗すれば error AGY_TIMEOUT を返す", async () => {
	assert.deepEqual(await fetchWith(failWith("ETIMEDOUT")).result, { kind: "error", code: "AGY_TIMEOUT" });
});

test("T064 run がそれ以外で失敗すれば error AGY_FAILED を返し、例外の message を含めない", async () => {
	const result = await fetchWith(failWith("EFAILED", "secret-ish detail 12345")).result;
	assert.deepEqual(result, { kind: "error", code: "AGY_FAILED" });
	assert.ok(!JSON.stringify(result).includes("12345"));
	assert.deepEqual(await fetchWith(async () => Promise.reject(new Error("no code"))).result, { kind: "error", code: "AGY_FAILED" });
});

test("T065 出力が JSON でない・groups が無いとき error AGY_UNPARSEABLE を返す", async () => {
	for (const stdout of ["Gemini Models\tWeekly\t0%", JSON.stringify({ status: "SUCCESS", command: { data: {} } }), JSON.stringify({ command: { data: { groups: "x" } } })]) {
		assert.deepEqual(await fetchWith(stdout).result, { kind: "error", code: "AGY_UNPARSEABLE" }, stdout);
	}
});

test("T066 groups が無く、response にサインインを促す語があれば unavailable NOT_SIGNED_IN を返す", async () => {
	for (const response of ["Please sign in first", "Run agy login", "unauthenticated"]) {
		assert.deepEqual(await fetchWith(JSON.stringify({ status: "ERROR", response })).result, { kind: "unavailable", reason: "NOT_SIGNED_IN" }, response);
	}
	assert.deepEqual(await fetchWith("You are not logged in.").result, { kind: "unavailable", reason: "NOT_SIGNED_IN" });
});

test("T067 JSON の前にログの行がある出力でも、{ で始まる行から読む", async () => {
	assert.equal((await windowsOf(`[info] starting\nupdate available\n${AGY_OUTPUT}\n`)).length, 4);
	assert.equal((await windowsOf(`log line\n${JSON.stringify(JSON.parse(AGY_OUTPUT), null, 2)}`)).length, 4);
});

test("T068 空の出力で error AGY_UNPARSEABLE を返す", async () => {
	assert.deepEqual(await fetchWith("").result, { kind: "error", code: "AGY_UNPARSEABLE" });
	assert.deepEqual(await fetchWith("\n  \n").result, { kind: "error", code: "AGY_UNPARSEABLE" });
});

const posixOnly = { skip: process.platform === "win32" };

test("T069 実際の run は、; touch を含むコマンド名をシェルに解釈させない", posixOnly, async (t) => {
	const directory = mkdtempSync(join(tmpdir(), "qb-run-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const marker = join(directory, "marker");
	await assert.rejects(runCommand(`true; touch ${marker}`, ["usage", "--json"], { timeoutMs: 2000, maxBytes: 1024 }), { code: "ENOENT" });
	assert.equal(existsSync(marker), false);
	const echoed = await runCommand("/bin/echo", ["$HOME", "`id`"], { timeoutMs: 2000, maxBytes: 1024 });
	assert.equal(echoed.stdout, "$HOME `id`\n");
});

test("T070 実際の run は、打ち切りの時間を過ぎた子プロセスを止めて ETIMEDOUT で失敗する", posixOnly, async () => {
	const started = Date.now();
	await assert.rejects(runCommand(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { timeoutMs: 300, maxBytes: 1024 }), { code: "ETIMEDOUT" });
	assert.ok(Date.now() - started < 5000);
	await assert.rejects(runCommand(process.execPath, ["-e", "process.exit(3)"], { timeoutMs: 2000, maxBytes: 1024 }), { code: "EFAILED" });
});
