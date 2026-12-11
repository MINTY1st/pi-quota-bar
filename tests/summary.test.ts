import { test } from "node:test";
import assert from "node:assert/strict";
import { renderReport, summaryLine } from "../src/view/summary.ts";
import { configWith, NOW } from "./support/fixtures.ts";
import type { ProviderState, QuotaWindow, Snapshot } from "../src/core/model.ts";

const NAMES = { "claude-code": "Claude", "gemini-app": "Gemini", antigravity: "Antigravity" };
const MINUTE = 60_000;
const win = (kind: QuotaWindow["kind"], scope: string | undefined, remainingPercent: number | null, resetsAt: number | null, active = true): QuotaWindow => ({ kind, scope, remainingPercent, resetsAt, active });
const state = (overrides: Partial<ProviderState>): ProviderState => ({ status: "ok", fetchedAt: NOW - 3 * MINUTE, attemptAt: null, failures: 0, errorCode: null, windows: [], ...overrides });

const SNAPSHOT: Snapshot = {
	v: 1,
	providers: {
		"claude-code": state({ windows: [win("5h", undefined, 95, NOW + 273 * MINUTE), win("wk", undefined, 46, NOW + (3 * 1440 + 7 * 60) * MINUTE), win("wk", "Fable", 72, NOW + (3 * 1440 + 7 * 60) * MINUTE)] }),
		"gemini-app": state({ windows: [win("5h", undefined, 80, NOW + 60 * MINUTE), win("wk", undefined, 60, null)] }),
		antigravity: state({ status: "error", errorCode: "AGY_TIMEOUT", fetchedAt: NOW - 12 * MINUTE, windows: [win("5h", "Gemini", 100, null, false), win("wk", "Gemini", 0, NOW + (1440 + 22 * 60) * MINUTE), win("wk", "Claude/GPT", 23.36, NOW + 600 * MINUTE)] }),
	},
};

const report = (overrides: Partial<Parameters<typeof renderReport>[0]> = {}) =>
	renderReport({ snapshot: SNAPSHOT, config: configWith(), names: NAMES, unavailable: new Map(), notes: [], now: NOW, ...overrides });

test("T219 要約の 1 行は Quota: 名前 残量 · … の形で、ja は 残量: で始まる", () => {
	assert.equal(summaryLine(SNAPSHOT, configWith(), NAMES, NOW), "Quota: Claude 46% · Gemini 60% · Antigravity 0%");
	assert.equal(summaryLine(SNAPSHOT, configWith({ locale: "ja", ring: "first" }), NAMES, NOW), "残量: Claude 95% · Gemini 80% · Antigravity 0%");
	assert.equal(summaryLine({ v: 1, providers: {} }, configWith(), NAMES, NOW), undefined);
});

test("T220 要約の 1 行は、値の無いプロバイダを –、error で値も無いものを ! にする", () => {
	const snapshot: Snapshot = { v: 1, providers: { "claude-code": state({ status: "pending", fetchedAt: null }), antigravity: state({ status: "error", errorCode: "AGY_FAILED", fetchedAt: null }) } };
	assert.equal(summaryLine(snapshot, configWith(), NAMES, NOW), "Quota: Claude – · Antigravity !");
});

test("T221 /quota の本文は、プロバイダごとに名前・経過・枠の名前・残量・切り替わりまでの時間を出す", () => {
	const lines = report().split("\n");
	assert.equal(lines[0], "Quota (remaining)");
	assert.equal(lines[1], "Claude · 3m ago");
	assert.match(lines[2]!, /^ {2}5h +95% +resets in 4h 33m$/);
	assert.match(lines[3]!, /^ {2}Week +46% +resets in 3d 7h$/);
	assert.match(lines[4]!, /^ {2}Fable Week +72% +resets in 3d 7h$/);
	assert.ok(lines.includes("Gemini · 3m ago"));
});

test("T222 /quota は error のプロバイダにコードを、効いていない枠に not active を出す", () => {
	const text = report();
	assert.match(text, /^Antigravity · 12m ago · could not refresh \(AGY_TIMEOUT\)$/m);
	assert.match(text, /^ {2}Gemini 5h +— +not active$/m);
	assert.match(text, /^ {2}Gemini Week +0% +resets in 1d 22h$/m);
});

test("T223 /quota は表示していないプロバイダと理由を Not shown: に出す", () => {
	const snapshot: Snapshot = { v: 1, providers: { "claude-code": SNAPSHOT.providers["claude-code"]! } };
	const text = report({ snapshot, unavailable: new Map([["gemini-app", "NOT_SIGNED_IN"], ["antigravity", "NOT_INSTALLED"]]) });
	assert.match(text, /^Not shown: gemini-app \(not signed in\), antigravity \(not installed\)$/m);
});

test("T224 /quota は notes を Notes: に並べる", () => {
	const text = report({ notes: ["config: refreshIntervalSec must be 60-3600; using 300", "Claude Code: PI_CLAUDE_CODE_STATUS_LINE_COMMAND already has another command"] });
	assert.match(text, /\nNotes:\n {2}- config: refreshIntervalSec must be 60-3600; using 300\n {2}- Claude Code: /);
	assert.doesNotMatch(report(), /Notes:/);
});

test("T228 locale が ja のとき、本文の枠の名前と時間が日本語になる", () => {
	const text = report({ config: configWith({ locale: "ja" }) });
	assert.match(text, /^残量$/m);
	assert.match(text, /^Claude · 3分前$/m);
	assert.match(text, /^ {2}5時間 +95% +リセットまで 4時間33分$/m);
	assert.match(text, /^ {2}Fable 週 +72% +リセットまで 3日7時間$/m);
	assert.match(text, /更新できませんでした（AGY_TIMEOUT）/);
});
