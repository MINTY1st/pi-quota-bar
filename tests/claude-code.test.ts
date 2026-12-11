import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { claudeCodeAdapter, prepareStatusLine } from "../src/providers/claude-code.ts";
import { configWith, fakeContext, STATE } from "./support/fixtures.ts";

const FILE = join(STATE, "claude-code.json");
const state = (limits: Record<string, unknown>, observedAt = 1_765_429_000_000) => JSON.stringify({ v: 1, observedAt, limits });
const fetchWith = (files: Record<string, string>, extra: Parameters<typeof fakeContext>[0] = {}) => claudeCodeAdapter.fetch(fakeContext({ files, ...extra }).context);
const hostWith = (providers: string[]) => ({ hasProvider: (id: string) => providers.includes(id), apiKey: async () => undefined });

test("T039 five_hour と seven_day を 5h と wk の残量にし、resetsAt を秒からミリ秒にする", async () => {
	const result = await fetchWith({ [FILE]: state({ five_hour: { used: 5, resetsAt: 1_765_446_380 }, seven_day: { used: 54, resetsAt: 1_765_712_000 } }) });
	assert.deepEqual(result, {
		kind: "ok",
		observedAt: 1_765_429_000_000,
		windows: [
			{ kind: "5h", scope: undefined, remainingPercent: 95, resetsAt: 1_765_446_380_000, active: true },
			{ kind: "wk", scope: undefined, remainingPercent: 46, resetsAt: 1_765_712_000_000, active: true },
		],
	});
});

test("T040 seven_day_fable を Fable の週枠に、five_hour_opus を Opus の 5 時間枠にする", async () => {
	const result = await fetchWith({ [FILE]: state({ seven_day_fable: { used: 28, resetsAt: null }, five_hour_opus: { used: 10, resetsAt: null } }) });
	assert.equal(result.kind, "ok");
	assert.deepEqual(result.kind === "ok" && result.windows, [
		{ kind: "wk", scope: "Fable", remainingPercent: 72, resetsAt: null, active: true },
		{ kind: "5h", scope: "Opus", remainingPercent: 90, resetsAt: null, active: true },
	]);
});

test("T041 対応の無いキーは kind x で、キーの _ を - にした scope にする", async () => {
	const result = await fetchWith({ [FILE]: state({ monthly_total: { used: 40, resetsAt: null } }) });
	assert.deepEqual(result.kind === "ok" && result.windows, [{ kind: "x", scope: "monthly-total", remainingPercent: 60, resetsAt: null, active: true }]);
});

test("T042 ok の observedAt は状態ファイルの observedAt である", async () => {
	const result = await fetchWith({ [FILE]: state({ five_hour: { used: 1, resetsAt: null } }, 1_700_000_123_456) });
	assert.equal(result.kind === "ok" && result.observedAt, 1_700_000_123_456);
});

test("T043 状態ファイルが無く、host が claude-code を持つなら pending を返す", async () => {
	assert.deepEqual(await fetchWith({}, { host: hostWith(["claude-code"]) }), { kind: "pending" });
	assert.deepEqual(await fetchWith({ [FILE]: state({}) }, { host: hostWith(["claude-code"]) }), { kind: "pending" });
});

test("T044 状態ファイルが無く、statusLine をこの拡張が用意済みなら、host が無くても pending を返す", async () => {
	const environment = { PI_CLAUDE_CODE_STATUS_LINE_COMMAND: '"/usr/bin/node" "/opt/pkg/src/providers/statusline-sink.mjs"' };
	assert.deepEqual(await fetchWith({}, { environment }), { kind: "pending" });
});

test("T045 状態ファイルが無く、どちらでもなければ unavailable NOT_INSTALLED を返す", async () => {
	assert.deepEqual(await fetchWith({}, { host: hostWith(["gemini-app"]) }), { kind: "unavailable", reason: "NOT_INSTALLED" });
	assert.deepEqual(await fetchWith({}, { environment: { PI_CLAUDE_CODE_STATUS_LINE_COMMAND: "my-status-line" } }), { kind: "unavailable", reason: "NOT_INSTALLED" });
});

test("T046 状態ファイルが壊れた JSON か v が 2 なら error CLAUDE_STATE_INVALID を返す", async () => {
	for (const content of ["{ broken", JSON.stringify({ v: 2, observedAt: 1, limits: {} }), "[]", JSON.stringify({ v: 1, observedAt: 1, limits: [] })]) {
		assert.deepEqual(await fetchWith({ [FILE]: content }), { kind: "error", code: "CLAUDE_STATE_INVALID" }, content);
	}
});

test("T047 状態ファイルが 64 KiB を超えるなら読まず、error CLAUDE_STATE_INVALID を返す", async () => {
	assert.deepEqual(await fetchWith({}, { tooLarge: [FILE] }), { kind: "error", code: "CLAUDE_STATE_INVALID" });
});

const NODE = "/usr/local/bin/node";
const SINK = "/opt/pi-quota-bar/src/providers/statusline-sink.mjs";
const COMMAND = `"${NODE}" "${SINK}"`;
const prepare = (environment: Record<string, string | undefined>, overrides: { execPath?: string; sinkPath?: string; config?: ReturnType<typeof configWith> } = {}) =>
	prepareStatusLine(environment, { config: overrides.config ?? configWith(), execPath: overrides.execPath ?? NODE, sinkPath: overrides.sinkPath ?? SINK });

test("T048 prepareStatusLine は、変数が未設定なら node と sink を書いて ready を返す", () => {
	const environment: Record<string, string | undefined> = {};
	assert.equal(prepare(environment), "ready");
	assert.equal(environment.PI_CLAUDE_CODE_STATUS_LINE_COMMAND, COMMAND);
	const empty: Record<string, string | undefined> = { PI_CLAUDE_CODE_STATUS_LINE_COMMAND: "" };
	assert.equal(prepare(empty), "ready");
	assert.equal(empty.PI_CLAUDE_CODE_STATUS_LINE_COMMAND, COMMAND);
});

test("T049 prepareStatusLine は、同じ値がすでに入っていれば ready を返す", () => {
	const environment = { PI_CLAUDE_CODE_STATUS_LINE_COMMAND: COMMAND };
	assert.equal(prepare(environment), "ready");
	assert.equal(environment.PI_CLAUDE_CODE_STATUS_LINE_COMMAND, COMMAND);
});

test("T050 prepareStatusLine は、別の値が入っていれば変えずに foreign を返す", () => {
	const environment = { PI_CLAUDE_CODE_STATUS_LINE_COMMAND: "my-own-status-line" };
	assert.equal(prepare(environment), "foreign");
	assert.equal(environment.PI_CLAUDE_CODE_STATUS_LINE_COMMAND, "my-own-status-line");
});

test("T051 prepareStatusLine は、INHERIT が有効なら書かずに inherit を返し、0・off・空なら書く", () => {
	for (const flag of ["1", "true", " YES ", "on"]) {
		const environment: Record<string, string | undefined> = { PI_CLAUDE_CODE_STATUS_LINE_INHERIT: flag };
		assert.equal(prepare(environment), "inherit", flag);
		assert.equal(environment.PI_CLAUDE_CODE_STATUS_LINE_COMMAND, undefined);
	}
	for (const flag of ["0", "off", "", "  ", "FALSE", "no"]) {
		const environment: Record<string, string | undefined> = { PI_CLAUDE_CODE_STATUS_LINE_INHERIT: flag };
		assert.equal(prepare(environment), "ready", JSON.stringify(flag));
		assert.equal(environment.PI_CLAUDE_CODE_STATUS_LINE_COMMAND, COMMAND);
	}
});

test("T052 prepareStatusLine は、パスにシェルが解釈する文字があれば書かずに unsafe-path を返す", () => {
	for (const bad of ['/opt/a"b/sink.mjs', "/opt/$HOME/sink.mjs", "/opt/`id`/sink.mjs", "/opt/a;b/sink.mjs", "/opt/a\nb/sink.mjs"]) {
		const environment: Record<string, string | undefined> = {};
		assert.equal(prepare(environment, { sinkPath: bad }), "unsafe-path", bad);
		assert.equal(environment.PI_CLAUDE_CODE_STATUS_LINE_COMMAND, undefined);
	}
	const environment: Record<string, string | undefined> = {};
	assert.equal(prepare(environment, { execPath: "/usr/bin/no$de" }), "unsafe-path");
});

test("T053 prepareStatusLine は、空白を含むパスと Windows の形のパスを通す", () => {
	const environment: Record<string, string | undefined> = {};
	const execPath = "C:\\Program Files\\nodejs\\node.exe";
	const sinkPath = "D:\\pi tools\\npm\\node_modules\\@minty1st\\pi-quota-bar\\src\\providers\\statusline-sink.mjs";
	assert.equal(prepare(environment, { execPath, sinkPath }), "ready");
	assert.equal(environment.PI_CLAUDE_CODE_STATUS_LINE_COMMAND, `"${execPath}" "${sinkPath}"`);
});

test("T054 prepareStatusLine は、autoStatusLine が偽・claude-code を表示しない・enabled が偽のとき disabled を返す", () => {
	for (const config of [configWith({ claudeCode: { autoStatusLine: false } }), configWith({ providers: ["gemini-app"] }), configWith({ enabled: false })]) {
		const environment: Record<string, string | undefined> = {};
		assert.equal(prepare(environment, { config }), "disabled");
		assert.deepEqual(environment, {});
	}
});
