import { test } from "node:test";
import assert from "node:assert/strict";
import { openAiCodexAdapter } from "../src/providers/openai-codex.ts";
import { decoyToken, fakeContext } from "./support/fixtures.ts";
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

test("T288 reset_at が無ければ今から reset_after_seconds 後を、どちらも無ければ null を、used_percent が無ければ残量 null を入れる", async () => {
	const windows = await windowsOf({
		primary_window: { used_percent: 20, limit_window_seconds: 18_000, reset_after_seconds: 600 },
		secondary_window: { limit_window_seconds: 604_800 },
	});
	assert.deepEqual(windows, [
		{ kind: "5h", scope: undefined, remainingPercent: 80, resetsAt: 1_765_430_000_000 + 600_000, active: true },
		{ kind: "wk", scope: undefined, remainingPercent: null, resetsAt: null, active: true },
	]);
});
