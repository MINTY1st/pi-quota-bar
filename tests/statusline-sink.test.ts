import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stateDirectory } from "../src/core/config.ts";
import { runSink, statusLineInput } from "./support/sink.ts";

function sandbox(t: { after(callback: () => void): void }) {
	const root = mkdtempSync(join(tmpdir(), "qb-sink-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const state = join(root, "state");
	const environment = { PI_QUOTA_BAR_STATE_DIR: state, HOME: join(root, "home"), USERPROFILE: join(root, "home"), PATH: process.env.PATH };
	const file = join(state, "claude-code.json");
	const read = () => JSON.parse(readFileSync(file, "utf8"));
	return { root, state, environment, file, read };
}

const LIMITS = {
	five_hour: { used_percentage: 5, resets_at: 1_765_446_380 },
	seven_day: { used_percentage: 54, resets_at: 1_765_712_000 },
};

test("T025 rate_limits の five_hour と seven_day を、used と resetsAt の 2 枠で書く", (t) => {
	const box = sandbox(t);
	const result = runSink(statusLineInput(LIMITS), box.environment);
	assert.equal(result.status, 0);
	const written = box.read();
	assert.equal(written.v, 1);
	assert.ok(Number.isInteger(written.observedAt) && written.observedAt > 0);
	assert.deepEqual(written.limits, { five_hour: { used: 5, resetsAt: 1_765_446_380 }, seven_day: { used: 54, resetsAt: 1_765_712_000 } });
});

test("T026 seven_day_fable のような知らないキーも、形に合えば書く", (t) => {
	const box = sandbox(t);
	runSink(statusLineInput({ ...LIMITS, seven_day_fable: { used_percentage: 28, resets_at: 1_765_712_000 } }), box.environment);
	assert.deepEqual(box.read().limits.seven_day_fable, { used: 28, resetsAt: 1_765_712_000 });
});

test("T027 書いたファイルのキーは v・observedAt・limits だけで、入力のほかの項目を含まない", (t) => {
	const box = sandbox(t);
	runSink(statusLineInput(LIMITS, { sessionId: "decoy-session-7781", transcriptPath: "/tmp/decoy-transcript.jsonl", cwd: "/tmp/decoy-cwd" }), box.environment);
	const text = readFileSync(box.file, "utf8");
	assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ["limits", "observedAt", "v"]);
	for (const decoy of ["decoy-session-7781", "decoy-transcript", "decoy-cwd", "claude-opus", "Opus", "1.23", "session_id", "cost"]) assert.ok(!text.includes(decoy), decoy);
});

test("T028 rate_limits の無い入力では、すでにある状態ファイルを変えない", (t) => {
	const box = sandbox(t);
	runSink(statusLineInput(LIMITS), box.environment);
	const before = readFileSync(box.file, "utf8");
	const result = runSink(statusLineInput(undefined), box.environment);
	assert.equal(result.status, 0);
	assert.equal(readFileSync(box.file, "utf8"), before);
});

test("T029 rate_limits が空のオブジェクト・配列・文字列なら、状態ファイルを作らない", (t) => {
	const box = sandbox(t);
	for (const value of [{}, [LIMITS.five_hour], "five_hour"]) {
		assert.equal(runSink(statusLineInput(value), box.environment).status, 0);
		assert.equal(existsSync(box.file), false, JSON.stringify(value));
	}
});

test("T030 used_percentage は 0〜100 に丸め込み、文字列や数でない値の枠は捨てる", (t) => {
	const box = sandbox(t);
	// JSON は NaN を表せないので、Claude Code から来うる「数でない値」は null と文字列で確かめる
	runSink(statusLineInput({ five_hour: { used_percentage: 120 }, seven_day: { used_percentage: -5 }, a: { used_percentage: "50" }, b: { used_percentage: null }, c: {} }), box.environment);
	assert.deepEqual(box.read().limits, { five_hour: { used: 100, resetsAt: null }, seven_day: { used: 0, resetsAt: null } });
});

test("T031 resets_at が無い・0・文字列の枠は resetsAt: null で書く", (t) => {
	const box = sandbox(t);
	runSink(statusLineInput({ a: { used_percentage: 1 }, b: { used_percentage: 2, resets_at: 0 }, c: { used_percentage: 3, resets_at: "1765446380" }, d: { used_percentage: 4, resets_at: 1_765_446_380.7 } }), box.environment);
	assert.deepEqual(box.read().limits, { a: { used: 1, resetsAt: null }, b: { used: 2, resetsAt: null }, c: { used: 3, resetsAt: null }, d: { used: 4, resetsAt: 1_765_446_380 } });
});

test("T032 キーが形に合わない枠を捨て、17 個目以降を捨てる", (t) => {
	const box = sandbox(t);
	const odd = `{"rate_limits":{"Five_Hour":{"used_percentage":1},"five-hour":{"used_percentage":1},"${"k".repeat(41)}":{"used_percentage":1},"__proto__":{"used_percentage":1},"ok_key":{"used_percentage":1}}}`;
	runSink(odd, box.environment);
	assert.deepEqual(Object.keys(box.read().limits), ["ok_key"]);
	const many = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`limit_${index}`, { used_percentage: index }]));
	runSink(statusLineInput(many), box.environment);
	assert.deepEqual(Object.keys(box.read().limits), Array.from({ length: 16 }, (_, index) => `limit_${index}`));
});

test("T033 T034 壊れた JSON・空の入力・1 MiB を超える入力では、終了コード 0 で何も出さず、状態ファイルを作らない", (t) => {
	const box = sandbox(t);
	const large = statusLineInput(LIMITS).replace('"cwd":', `"padding":"${"x".repeat(1024 * 1024)}","cwd":`);
	for (const input of ["{ broken", "", "null", large]) {
		const result = runSink(input, box.environment);
		assert.deepEqual(result, { status: 0, stdout: "", stderr: "" }, input.slice(0, 20));
		assert.equal(existsSync(box.file), false, input.slice(0, 20));
	}
});

test("T034 正しい入力でも、標準出力と標準エラーに 1 バイトも書かない", (t) => {
	const box = sandbox(t);
	assert.deepEqual(runSink(statusLineInput(LIMITS), box.environment), { status: 0, stdout: "", stderr: "" });
});

test("T035 状態のディレクトリが無ければ作り、ファイルを 0600、ディレクトリを 0700 にする", { skip: process.platform === "win32" }, (t) => {
	const box = sandbox(t);
	const nested = join(box.root, "deep", "state");
	runSink(statusLineInput(LIMITS), { ...box.environment, PI_QUOTA_BAR_STATE_DIR: nested });
	assert.equal(statSync(nested).mode & 0o777, 0o700);
	assert.equal(statSync(join(nested, "claude-code.json")).mode & 0o777, 0o600);
});

test("T036 状態のディレクトリに書けないときも、終了コード 0 で何も出さない", (t) => {
	const box = sandbox(t);
	const blocked = join(box.root, "blocked");
	writeFileSync(blocked, "a file, not a directory");
	assert.deepEqual(runSink(statusLineInput(LIMITS), { ...box.environment, PI_QUOTA_BAR_STATE_DIR: blocked }), { status: 0, stdout: "", stderr: "" });
	assert.equal(readFileSync(blocked, "utf8"), "a file, not a directory");
});

test("T037 sink が書く場所は、同じ環境変数での core/config.ts の状態のディレクトリと一致する", (t) => {
	const box = sandbox(t);
	const home = join(box.root, "home");
	const cases: Array<Record<string, string>> = [
		{ PI_QUOTA_BAR_STATE_DIR: join(box.root, "explicit") },
		{ XDG_STATE_HOME: join(box.root, "xdg") },
		{},
	];
	for (const variables of cases) {
		const environment = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, ...variables };
		runSink(statusLineInput(LIMITS), environment);
		const expected = join(stateDirectory(environment, home), "claude-code.json");
		assert.ok(existsSync(expected), JSON.stringify(variables));
	}
});

test("T038 書き込みの途中のファイル（.tmp）が、終わった後に残らない", (t) => {
	const box = sandbox(t);
	runSink(statusLineInput(LIMITS), box.environment);
	runSink(statusLineInput(LIMITS), box.environment);
	assert.deepEqual(readdirSync(box.state), ["claude-code.json"]);
});
