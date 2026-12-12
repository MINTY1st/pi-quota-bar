import { test } from "node:test";
import assert from "node:assert/strict";
import { openAiCodexAdapter } from "../src/providers/openai-codex.ts";
import { createCollector } from "../src/core/collector.ts";
import { emptySnapshot } from "../src/core/model.ts";
import { configWith, decoyToken, fakeContext } from "./support/fixtures.ts";
import type { FakeContextOptions } from "./support/fixtures.ts";

const host = (token: string | undefined | Error) => ({
	hasProvider: () => true,
	apiKey: async () => {
		if (token instanceof Error) throw token;
		return token;
	},
});

const fetchWith = (overrides: FakeContextOptions = {}) => {
	const fake = fakeContext({ host: host(decoyToken()), ...overrides });
	return { result: openAiCodexAdapter.fetch(fake.context), calls: fake.calls };
};

test("T282 host が無ければ unavailable NEEDS_HOST を返し、通信しない", async () => {
	const { result, calls } = fetchWith({ host: undefined });
	assert.deepEqual(await result, { kind: "unavailable", reason: "NEEDS_HOST" });
	assert.deepEqual(calls.requests, []);
});

test("T283 host.apiKey が undefined・空文字・例外なら unavailable NOT_SIGNED_IN を返し、通信しない", async () => {
	for (const token of [undefined, "", new Error("no auth")]) {
		const { result, calls } = fetchWith({ host: host(token) });
		assert.deepEqual(await result, { kind: "unavailable", reason: "NOT_SIGNED_IN" }, String(token));
		assert.deepEqual(calls.requests, []);
	}
});

/** ChatGPT のアクセストークンの形（JWT）を実行時に組み立てる。署名は検査しないので偽物でよい */
const fakeJwt = (claims: Record<string, unknown>): string => {
	const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
	return [part({ alg: "none" }), part(claims), "c2ln"].join(".");
};
const AUTH_CLAIM = "https://api.openai.com/auth";

test("T284 トークンを Authorization にだけ載せ、JWT の chatgpt_account_id を chatgpt-account-id にして、wham/usage を GET する", async () => {
	const token = fakeJwt({ [AUTH_CLAIM]: { chatgpt_account_id: "acct-123" } });
	const { result, calls } = fetchWith({ host: host(token), request: async () => ({ status: 200, body: "{}" }) });
	await result;
	assert.equal(calls.requests.length, 1);
	const [sent] = calls.requests;
	assert.equal(sent!.url, "https://chatgpt.com/backend-api/wham/usage");
	assert.equal(sent!.headers.Authorization, `Bearer ${token}`);
	assert.equal(sent!.headers["chatgpt-account-id"], "acct-123");
	assert.equal(sent!.timeoutMs, 12000);
	const others = Object.entries(sent!.headers).filter(([name]) => name !== "Authorization");
	assert.ok(!JSON.stringify(others).includes(token));
});

test("T285 トークンが JWT の形でない、またはアカウント ID が無ければ、chatgpt-account-id を付けずに GET する", async () => {
	for (const token of [decoyToken(), fakeJwt({ sub: "someone" }), "a.%%%.b"]) {
		const { result, calls } = fetchWith({ host: host(token), request: async () => ({ status: 200, body: "{}" }) });
		await result;
		assert.equal(calls.requests.length, 1, token);
		assert.equal(calls.requests[0]!.headers["chatgpt-account-id"], undefined);
	}
});

const NOW_SEC = 1_765_430_000;
const usageWindow = (usedPercent: number, windowSeconds: number, resetAfter: number) => ({ used_percent: usedPercent, limit_window_seconds: windowSeconds, reset_after_seconds: resetAfter, reset_at: NOW_SEC + resetAfter });
const answer = (body: unknown, status = 200) => async () => ({ status, body: typeof body === "string" ? body : JSON.stringify(body) });

test("T286 rate_limit の primary（5 時間）と secondary（週）を、使用率を残量にした 5h と wk の枠にする", async () => {
	const body = { plan_type: "plus", rate_limit: { allowed: true, limit_reached: false, primary_window: usageWindow(34, 18_000, 3_600), secondary_window: usageWindow(5, 604_800, 86_400) } };
	assert.deepEqual(await fetchWith({ request: answer(body) }).result, {
		kind: "ok",
		observedAt: 1_765_430_000_000,
		windows: [
			{ kind: "5h", scope: undefined, remainingPercent: 66, resetsAt: (NOW_SEC + 3_600) * 1000, active: true },
			{ kind: "wk", scope: undefined, remainingPercent: 95, resetsAt: (NOW_SEC + 86_400) * 1000, active: true },
		],
	});
});

const windowsOf = async (rateLimit: unknown) => {
	const result = await fetchWith({ request: answer({ rate_limit: rateLimit }) }).result;
	assert.equal(result.kind, "ok", JSON.stringify(result));
	return result.kind === "ok" ? result.windows : [];
};

test("T287 枠の種類は limit_window_seconds で決める（1 日は d、約 30 日は mo、それ以外は x）。無料プランの primary が週枠でも wk にする", async () => {
	const kinds = async (seconds: unknown) => (await windowsOf({ primary_window: { used_percent: 10, limit_window_seconds: seconds, reset_at: NOW_SEC + 60 } }))[0]?.kind;
	assert.equal(await kinds(604_800), "wk");
	assert.equal(await kinds(18_000), "5h");
	assert.equal(await kinds(86_400), "d");
	assert.equal(await kinds(2_592_000), "mo");
	assert.equal(await kinds(2_678_400), "mo");
	assert.equal(await kinds(3_600), "x");
	assert.equal(await kinds(undefined), "x");
});

test("T288 reset_at が無ければ今から reset_after_seconds 後を、どちらも無ければ null を入れ、used_percent の無い枠は出さない", async () => {
	const windows = await windowsOf({
		primary_window: { used_percent: 20, limit_window_seconds: 18_000, reset_after_seconds: 600 },
		secondary_window: { used_percent: 50, limit_window_seconds: 604_800 },
	});
	assert.deepEqual(windows, [
		{ kind: "5h", scope: undefined, remainingPercent: 80, resetsAt: 1_765_430_000_000 + 600_000, active: true },
		{ kind: "wk", scope: undefined, remainingPercent: 50, resetsAt: null, active: true },
	]);
	const partial = await windowsOf({ primary_window: { used_percent: 20, limit_window_seconds: 18_000 }, secondary_window: { limit_window_seconds: 604_800 } });
	assert.deepEqual(partial.map((entry) => entry.kind), ["5h"]);
});

test("T289 additional_rate_limits の枠を、limit_name を正規化した scope つきで足す", async () => {
	const body = {
		rate_limit: { primary_window: usageWindow(10, 18_000, 60) },
		additional_rate_limits: [
			{ limit_name: "GPT-6 Astra <pro>", metered_feature: "codex", rate_limit: { primary_window: usageWindow(40, 18_000, 120), secondary_window: usageWindow(70, 604_800, 240) } },
			{ limit_name: "empty", rate_limit: null },
			"broken",
		],
	};
	const result = await fetchWith({ request: answer(body) }).result;
	assert.deepEqual(result.kind === "ok" && result.windows, [
		{ kind: "5h", scope: undefined, remainingPercent: 90, resetsAt: (NOW_SEC + 60) * 1000, active: true },
		{ kind: "5h", scope: "GPT-6-Astra--pro-", remainingPercent: 60, resetsAt: (NOW_SEC + 120) * 1000, active: true },
		{ kind: "wk", scope: "GPT-6-Astra--pro-", remainingPercent: 30, resetsAt: (NOW_SEC + 240) * 1000, active: true },
	]);
});

test("T290 rate_limit が null、または primary と secondary がどちらも null なら、正規の「枠なし」として枠なしの ok を返す", async () => {
	const empty = { kind: "ok", observedAt: 1_765_430_000_000, windows: [] };
	assert.deepEqual(await fetchWith({ request: answer({ plan_type: "free", rate_limit: null }) }).result, empty);
	assert.deepEqual(await fetchWith({ request: answer({ rate_limit: { allowed: true, primary_window: null, secondary_window: null } }) }).result, empty);
	assert.deepEqual(await fetchWith({ request: answer({ rate_limit: null, additional_rate_limits: null }) }).result, empty);
});

test("T301 200 でも、使用量と分かる枠も正規の枠なしの印も無い本文は error CODEX_UNPARSEABLE にする", async () => {
	const bodies = [
		{},
		{ error: { message: "no data" } },
		{ detail: "Unauthorized" },
		{ rate_limit: { new_primary: { percent: 35 } } },
		{ rate_limit: { primary_window: { percent_used: 35, limit_window_seconds: 18_000 }, secondary_window: { percent_used: 5, limit_window_seconds: 604_800 } } },
		{ rate_limit: "limited" },
		{ rate_limit: { primary_window: null } },
		{ additional_rate_limits: [{ limit_name: "x", rate_limit: { primary_window: { percent: 1 } } }] },
	];
	for (const body of bodies) assert.deepEqual(await fetchWith({ request: answer(body) }).result, { kind: "error", code: "CODEX_UNPARSEABLE" }, JSON.stringify(body));
});

test("T301 追加の枠だけが読めるときは、その枠で ok を返す", async () => {
	const body = { rate_limit: null, additional_rate_limits: [{ limit_name: "model", rate_limit: { primary_window: usageWindow(25, 18_000, 60) } }] };
	const result = await fetchWith({ request: answer(body) }).result;
	assert.deepEqual(result.kind === "ok" && result.windows.map((entry) => [entry.kind, entry.scope, entry.remainingPercent]), [["5h", "model", 75]]);
});

test("T302 collector で、正常な取得の後に読めない 200 が来たら、前の枠を残してエラーを伝える", async () => {
	let body: unknown = { rate_limit: { primary_window: usageWindow(34, 18_000, 3_600) } };
	let now = NOW_SEC * 1000;
	const { context } = fakeContext({ host: host(decoyToken()), request: async () => ({ status: 200, body: JSON.stringify(body) }) });
	let stored = emptySnapshot();
	const collector = createCollector({
		adapters: [openAiCodexAdapter],
		config: () => configWith({ providers: ["openai-codex"] }),
		now: () => now,
		store: { read: () => stored, write: (snapshot) => void (stored = snapshot) },
		context,
	});
	collector.setHost(host(decoyToken()));
	await collector.refresh();
	assert.equal(collector.snapshot().providers["openai-codex"]?.windows[0]?.remainingPercent, 66);
	body = { error: { message: "no data" } };
	now += 301_000;
	await collector.refresh();
	const state = collector.snapshot().providers["openai-codex"]!;
	assert.equal(state.status, "error");
	assert.equal(state.errorCode, "CODEX_UNPARSEABLE");
	assert.equal(state.failures, 1);
	assert.equal(state.fetchedAt, NOW_SEC * 1000);
	assert.deepEqual(state.windows.map((entry) => entry.remainingPercent), [66]);
});

test("T303 トークンは openai-codex のものだけを Pi に求める", async () => {
	const asked: string[] = [];
	const picky = { hasProvider: () => true, apiKey: async (id: string) => (asked.push(id), id === "openai-codex" ? "codex-token" : "other-token") };
	const { result, calls } = fetchWith({ host: picky, request: answer({ rate_limit: null }) });
	await result;
	assert.deepEqual(asked, ["openai-codex"]);
	assert.equal(calls.requests[0]!.headers.Authorization, "Bearer codex-token");
});

test("T291 401・403 は error CODEX_UNAUTHORIZED、そのほかの 2xx でない応答は CODEX_HTTP_<status> にする", async () => {
	for (const status of [401, 403]) assert.deepEqual(await fetchWith({ request: answer({ detail: "x" }, status) }).result, { kind: "error", code: "CODEX_UNAUTHORIZED" });
	assert.deepEqual(await fetchWith({ request: answer("busy", 429) }).result, { kind: "error", code: "CODEX_HTTP_429" });
	assert.deepEqual(await fetchWith({ request: answer("<html>", 502) }).result, { kind: "error", code: "CODEX_HTTP_502" });
});

test("T292 本文が JSON でないか、オブジェクトでなければ error CODEX_UNPARSEABLE を返す", async () => {
	for (const body of ["<html>", "[]", "null", "42", ""]) assert.deepEqual(await fetchWith({ request: answer(body) }).result, { kind: "error", code: "CODEX_UNPARSEABLE" }, body);
});

test("T293 通信の例外は、code が ETIMEDOUT なら CODEX_TIMEOUT、それ以外は CODEX_FETCH_FAILED にし、トークンを結果に出さない", async () => {
	const token = decoyToken();
	const failing = (code: unknown) => async () => {
		throw Object.assign(new Error(`failed with Bearer ${token}`), { code });
	};
	assert.deepEqual(await fetchWith({ host: host(token), request: failing("ETIMEDOUT") }).result, { kind: "error", code: "CODEX_TIMEOUT" });
	for (const code of ["EFAILED", "TOO_LARGE", `Bearer ${token}`, undefined]) {
		const result = await fetchWith({ host: host(token), request: failing(code) }).result;
		assert.deepEqual(result, { kind: "error", code: "CODEX_FETCH_FAILED" }, String(code));
		assert.ok(!JSON.stringify(result).includes("decoyTokenValue"));
	}
});
