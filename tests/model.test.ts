import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeSnapshot, normalizeWindows } from "../src/core/model.ts";

const window = (overrides: Record<string, unknown> = {}) => ({ kind: "5h", scope: undefined, remainingPercent: 50, resetsAt: 1_700_000_000_000, active: true, ...overrides });
const provider = (overrides: Record<string, unknown> = {}) => ({ status: "ok", fetchedAt: 1, attemptAt: 1, failures: 0, errorCode: null, windows: [window()], ...overrides });

test("T016 normalizeWindows は残量を 0〜100 に丸め込み、NaN・Infinity・文字列を null にする", () => {
	const values = [150, -3, 42.5, Number.NaN, Number.POSITIVE_INFINITY, "50"].map((remainingPercent) => normalizeWindows([window({ remainingPercent })])[0]!.remainingPercent);
	assert.deepEqual(values, [100, 0, 42.5, null, null, null]);
});

test("T017 normalizeWindows は resetsAt が 0 以下・NaN・文字列なら null にする", () => {
	const values = [0, -1, Number.NaN, "1700000000000", 1_700_000_000_000].map((resetsAt) => normalizeWindows([window({ resetsAt })])[0]!.resetsAt);
	assert.deepEqual(values, [null, null, null, null, 1_700_000_000_000]);
});

test("T018 normalizeWindows は scope の規定外の文字を - に置き換え、24 文字で切り、空なら undefined にする", () => {
	const scopes = ['<b> "x"', "Claude/GPT", "週の枠", "a".repeat(30), "", 5].map((scope) => normalizeWindows([window({ scope })])[0]!.scope);
	assert.deepEqual(scopes, ["-b---x-", "Claude/GPT", "---", "a".repeat(24), undefined, undefined]);
});

test("T019 normalizeWindows は知らない kind を x にし、9 個目以降の枠を捨てる", () => {
	assert.equal(normalizeWindows([window({ kind: "year" })])[0]!.kind, "x");
	const many = Array.from({ length: 10 }, (_, index) => window({ remainingPercent: index }));
	const result = normalizeWindows(many);
	assert.equal(result.length, 8);
	assert.deepEqual(result.map((entry) => entry.remainingPercent), [0, 1, 2, 3, 4, 5, 6, 7]);
	assert.deepEqual(normalizeWindows("nope"), []);
	assert.deepEqual(normalizeWindows([null, 3]), []);
});

test("T020 normalizeWindows は 5h・d・wk・mo・x の順に並べ、同じ種別では scope の無い枠を先にする", () => {
	const input = [window({ kind: "x" }), window({ kind: "wk", scope: "Fable" }), window({ kind: "mo" }), window({ kind: "wk" }), window({ kind: "wk", scope: "Opus" }), window({ kind: "d" }), window({ kind: "5h" })];
	const order = normalizeWindows(input).map((entry) => `${entry.kind}:${entry.scope ?? ""}`);
	assert.deepEqual(order, ["5h:", "d:", "wk:", "wk:Fable", "wk:Opus", "mo:", "x:"]);
	assert.equal(normalizeWindows([window({ active: false })])[0]!.active, false);
	assert.equal(normalizeWindows([window({ active: "no" })])[0]!.active, true);
});

test("T021 normalizeSnapshot は id の形に合わないプロバイダと、9 個目以降のプロバイダを捨てる", () => {
	const providers: Record<string, unknown> = { "claude-code": provider(), "Bad Id": provider(), "<x>": provider(), a: provider() };
	assert.deepEqual(Object.keys(normalizeSnapshot({ v: 1, providers }).providers), ["claude-code"]);
	const many = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`p${index}`, provider()]));
	assert.deepEqual(Object.keys(normalizeSnapshot({ v: 1, providers: many }).providers), ["p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7"]);
});

test("T021 normalizeSnapshot は状態・時刻・回数・エラーコードを正規化する", () => {
	const result = normalizeSnapshot({ v: 1, providers: { "gemini-app": provider({ status: "weird", fetchedAt: -1, attemptAt: "x", failures: -2, errorCode: "bad code" }) } });
	assert.deepEqual(result.providers["gemini-app"], { status: "error", fetchedAt: null, attemptAt: null, failures: 0, errorCode: "UNKNOWN", windows: [window()] });
	const ok = normalizeSnapshot({ v: 1, providers: { "gemini-app": provider({ errorCode: "AGY_TIMEOUT", failures: 2 }) } });
	assert.equal(ok.providers["gemini-app"]!.errorCode, "AGY_TIMEOUT");
	assert.equal(ok.providers["gemini-app"]!.failures, 2);
});

test("T022 normalizeSnapshot は v が 1 でない入力・配列・null を、空のスナップショットにする", () => {
	for (const input of [{ v: 2, providers: { "claude-code": provider() } }, [], null, "x", { v: 1, providers: [] }]) {
		assert.deepEqual(normalizeSnapshot(input), { v: 1, providers: {} }, JSON.stringify(input));
	}
});
