import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDetailsTable, detailsWidgetKey } from "../src/view/details.ts";
import { summaryLine } from "../src/view/summary.ts";
import type { ProviderState, QuotaWindow, Snapshot } from "../src/core/model.ts";
import { displayNames } from "../src/providers/registry.ts";
import { configWith } from "./support/fixtures.ts";

const NAMES = displayNames();
const CHECKED_AT = Date.UTC(2026, 11, 14, 9, 0, 0);
const FIVE_HOUR_RESET = Date.UTC(2026, 11, 14, 14, 0, 0);
const WEEK_RESET = Date.UTC(2026, 11, 18, 0, 0, 0);
const NOW_AT = Date.UTC(2026, 11, 14, 9, 3, 0);

const makeWindow = (kind: QuotaWindow["kind"], scope: string | undefined, remainingPercent: number | null, resetsAt: number | null, active = true): QuotaWindow => ({
	kind,
	scope,
	remainingPercent,
	resetsAt,
	active,
});

const makeState = (overrides: Partial<ProviderState>): ProviderState => ({
	status: "ok",
	fetchedAt: CHECKED_AT,
	attemptAt: null,
	failures: 0,
	errorCode: null,
	windows: [],
	...overrides,
});

/** Pi Web 0.20.0〜0.22.1 の初期選択規則: 行数が 2 または 3 の最初のウィジェットだけを自動展開する */
function initialOpenWidget(widgets: ReadonlyArray<{ key: string; lines: readonly string[] }>): string | null {
	return widgets.find((widget) => widget.lines.length === 2 || widget.lines.length === 3)?.key ?? null;
}

test("T307 英語と日本語の内訳ボタンは1社で枠がなくても初期展開せず、利用者が開いた表では各社の状態・各枠の残量・グループ・取得とリセットの UTC 時刻を読める", () => {
	const singlePending: Snapshot = {
		v: 1,
		providers: { "claude-code": makeState({ status: "pending", fetchedAt: null, windows: [] }) },
	};
	const enMinimum = buildDetailsTable(singlePending, configWith({ locale: "en", providers: ["claude-code"] }), NAMES, NOW_AT);
	assert.ok(enMinimum);
	assert.equal(enMinimum.key, "Quota details");
	assert.equal(detailsWidgetKey("en"), "Quota details");
	assert.equal(enMinimum.lines.length, 4);
	assert.equal(initialOpenWidget([{ key: enMinimum.key, lines: enMinimum.lines }]), null);
	assert.deepEqual(enMinimum.lines, [
		"Quota: Claude –",
		"Ring: lowest remaining · Fade after 1800 seconds",
		"Limit [group] | Left | Reset (UTC)",
		"Claude · Not checked · Pending",
	]);

	const jaMinimum = buildDetailsTable(singlePending, configWith({ locale: "ja", ring: "first", staleAfterSec: 600, providers: ["claude-code"] }), NAMES, NOW_AT);
	assert.ok(jaMinimum);
	assert.equal(jaMinimum.key, "残量の内訳");
	assert.equal(detailsWidgetKey("ja"), "残量の内訳");
	assert.equal(jaMinimum.lines.length, 4);
	assert.equal(initialOpenWidget([{ key: jaMinimum.key, lines: jaMinimum.lines }]), null);
	assert.deepEqual(jaMinimum.lines, [
		"残量: Claude –",
		"リング: 先頭の枠 · 薄くなるまで 600秒",
		"枠 [グループ] | 残量 | リセット (UTC)",
		"Claude · 未取得 · 取得待ち",
	]);

	const fullSnapshot: Snapshot = {
		v: 1,
		providers: {
			"claude-code": makeState({
				windows: [
					makeWindow("5h", undefined, 95, FIVE_HOUR_RESET),
					makeWindow("wk", undefined, 46, WEEK_RESET),
					makeWindow("wk", "Fable", 72, WEEK_RESET),
				],
			}),
			"gemini-app": makeState({ status: "error", fetchedAt: null, errorCode: "QUOTA_AUTH_REJECTED", windows: [] }),
			antigravity: makeState({
				windows: [makeWindow("d", "Gemini", null, null, false), makeWindow("mo", "Claude/GPT", 0, WEEK_RESET)],
			}),
		},
	};
	const enConfig = configWith({ locale: "en", providers: ["claude-code", "gemini-app", "antigravity"] });
	const enFull = buildDetailsTable(fullSnapshot, enConfig, NAMES, NOW_AT);
	assert.ok(enFull);
	assert.equal(enFull.lines[0], summaryLine(fullSnapshot, enConfig, NAMES, NOW_AT));
	assert.equal(initialOpenWidget([{ key: enFull.key, lines: enFull.lines }, { key: "timeline", lines: ["step 1", "step 2"] }]), "timeline");
	assert.deepEqual(enFull.lines, [
		"Quota: Claude 46% · Gemini ! · Antigravity 0%",
		"Ring: lowest remaining · Fade after 1800 seconds",
		"Limit [group] | Left | Reset (UTC)",
		"Claude · Checked 2026-12-14 09:00:00 UTC",
		"  5h | 95% | 2026-12-14 14:00:00",
		"  Week | 46% | 2026-12-18 00:00:00",
		"  Week [Fable] | 72% | 2026-12-18 00:00:00",
		"Gemini · Not checked · Could not refresh (QUOTA_AUTH_REJECTED)",
		"Antigravity · Checked 2026-12-14 09:00:00 UTC",
		"  Day [Gemini] | — | —",
		"  Month [Claude/GPT] | 0% | 2026-12-18 00:00:00",
	]);

	const jaConfig = configWith({ locale: "ja", providers: ["claude-code", "gemini-app", "antigravity"] });
	const jaFull = buildDetailsTable(fullSnapshot, jaConfig, NAMES, NOW_AT);
	assert.ok(jaFull);
	assert.equal(jaFull.lines[0], summaryLine(fullSnapshot, jaConfig, NAMES, NOW_AT));
	assert.deepEqual(jaFull.lines, [
		"残量: Claude 46% · Gemini ! · Antigravity 0%",
		"リング: 最小残量 · 薄くなるまで 1800秒",
		"枠 [グループ] | 残量 | リセット (UTC)",
		"Claude · 取得 2026-12-14 09:00:00 UTC",
		"  5時間 | 95% | 2026-12-14 14:00:00",
		"  週 | 46% | 2026-12-18 00:00:00",
		"  週 [Fable] | 72% | 2026-12-18 00:00:00",
		"Gemini · 未取得 · 更新失敗 (QUOTA_AUTH_REJECTED)",
		"Antigravity · 取得 2026-12-14 09:00:00 UTC",
		"  日 [Gemini] | — | —",
		"  月 [Claude/GPT] | 0% | 2026-12-18 00:00:00",
	]);
});
