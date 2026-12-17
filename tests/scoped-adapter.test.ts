import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeCodeAdapter } from "../src/providers/claude-code.ts";
import { buildDetailsTable } from "../src/view/details.ts";
import { configWith, fakeContext } from "./support/fixtures.ts";
import { estimate, limits, names, now, saved, scopedPath, sink, sinkPath, snapshot, weekly } from "./support/scoped.ts";

const base = { kind: "ok", observedAt: now, windows: [weekly] };
const withEstimate = { ...base, windows: [weekly, estimate] };
const host = { hasProvider: () => true, apiKey: async () => undefined };

function fetchState(files: Record<string, string>, overrides: Parameters<typeof fakeContext>[0] = {}) {
	const { context } = fakeContext({ files, ...overrides });
	return claudeCodeAdapter.fetch({ ...context, now: () => now });
}

function withScoped(state: unknown, overrides: Parameters<typeof fakeContext>[0] = {}) {
	return fetchState({ [sinkPath]: sink, [scopedPath]: JSON.stringify(state) }, overrides);
}

test("T331 新しい控えの残量とリセットだけを足し、statusLine の観測時刻は変えない", async () => {
	assert.notEqual(saved.observedAt, now);
	assert.deepEqual(await withScoped(saved), withEstimate);
});

const missing = { kind: "unavailable", reason: "NOT_INSTALLED" };
const pending = { kind: "pending" };
const invalid = { kind: "error", code: "CLAUDE_STATE_INVALID" };

test("T332 控えがなければ取得・待機・未導入・不正の結果は変わらない", async () => {
	assert.deepEqual(await fetchState({ [sinkPath]: sink }), base);
	assert.deepEqual(await fetchState({}, { host }), pending);
	assert.deepEqual(await fetchState({}), missing);
	assert.deepEqual(await fetchState({ [sinkPath]: "{" }), invalid);
});

test("T333 観測が staleAfterSec ちょうどなら採用し、1 ms でも古ければ除く", async () => {
	for (const staleAfterSec of [60, 1800]) {
		const config = configWith({ staleAfterSec });
		const observedAt = now - staleAfterSec * 1000;
		assert.deepEqual(await withScoped({ ...saved, observedAt }, { config }), withEstimate);
		assert.deepEqual(await withScoped({ ...saved, observedAt: observedAt - 1 }, { config }), base);
	}
});

test("T334 観測時刻が 60 秒先までは採用し、それを超えたら除く", async () => {
	assert.deepEqual(await withScoped({ ...saved, observedAt: now + 60_000 }), withEstimate);
	assert.deepEqual(await withScoped({ ...saved, observedAt: now + 60_001 }), base);
});

test("T335 現在ちょうどと過去のリセットは表示しない", async () => {
	for (const resetsAt of [now / 1000, now / 1000 - 1]) {
		assert.deepEqual(await withScoped({ ...saved, limit: { ...saved.limit, resetsAt } }), base);
	}
});

test("T336 控えが不正・過大・読めない場合は通常の週枠だけを返す", async () => {
	for (const changes of [{ window: "7d" }, { used: "42" }, { used: -1 }, { used: 101 }, { resetsAt: null }, { resetsAt: 0 }, { resetsAt: saved.limit.resetsAt + 0.5 }, { resetsAt: saved.observedAt / 1000 + 691201 }]) {
		assert.deepEqual(await withScoped({ ...saved, limit: { ...saved.limit, ...changes } }), base);
	}
	assert.deepEqual(await withScoped({ ...saved, limit: null }), base);
	assert.deepEqual(await withScoped({ ...saved, v: 2 }), base);
	assert.deepEqual(await fetchState({ [sinkPath]: sink, [scopedPath]: "{" }), base);
	assert.deepEqual(await withScoped(saved, { tooLarge: [scopedPath] }), base);
	const { context } = fakeContext({ files: { [sinkPath]: sink } });
	let limit: number | undefined;
	const readFile = (path: string, maxBytes: number) => {
		if (path !== scopedPath) return context.readFile(path, maxBytes);
		limit = maxBytes;
		throw new Error("read failed");
	};
	assert.deepEqual(await claudeCodeAdapter.fetch({ ...context, readFile, now: () => now }), base);
	assert.equal(limit, 64 * 1024);
});

test("T337 設定の場所のハッシュが違うか、控えに無ければ採用しない", async () => {
	assert.deepEqual(await withScoped(saved, { environment: { CLAUDE_CONFIG_DIR: "/synthetic/other" } }), base);
	assert.deepEqual(await withScoped({ ...saved, profile: undefined }), base);
});

test("T338 statusLine の枠が無い・不正なら、控えだけでは表示しない", async () => {
	const files = { [scopedPath]: JSON.stringify(saved) };
	for (const inputs of [files, { ...files, [sinkPath]: JSON.stringify({ v: 1, observedAt: now, limits: {} }) }]) {
		assert.deepEqual(await fetchState(inputs), missing);
		assert.deepEqual(await fetchState(inputs, { host }), pending);
	}
	assert.deepEqual(await fetchState({ ...files, [sinkPath]: "{" }), invalid);
});

test("T339 statusLine が Fable の週枠を渡したときはその値だけを使う", async () => {
	for (const [key, scope] of [["seven_day_fable", "Fable"], ["seven_day_fable_v2", "Fable_v2"]]) {
		const reported = { ...limits, [key]: { used: 28, resetsAt: null } };
		const files = { [scopedPath]: JSON.stringify(saved), [sinkPath]: JSON.stringify({ v: 1, observedAt: now, limits: reported }) };
		assert.deepEqual(await fetchState(files), { ...base, windows: [weekly, { ...weekly, scope, remainingPercent: 72, resetsAt: null }] });
	}
});

test("T340 使い切りと未使用の推定も残量 0% と 100% の行で出す", async () => {
	for (const [used, remainingPercent] of [[100, 0], [0, 100]]) {
		const result = await withScoped({ ...saved, limit: { ...saved.limit, used } });
		assert.equal(result.kind, "ok");
		assert.deepEqual(result.windows, [weekly, { ...estimate, remainingPercent }]);
		const table = buildDetailsTable(snapshot(result.windows), configWith(), names, now);
		assert.ok(table?.lines.some((line) => line.startsWith(`  Fable week (estimate) | ${remainingPercent}% | `)));
	}
});
