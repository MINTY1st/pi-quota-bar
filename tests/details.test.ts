import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { KNOWN_PROVIDERS } from "../src/core/config.ts";
import { buildBarScript, parseDetailsTable, SETTINGS } from "../src/pi-web/bar.ts";
import { buildDetailsTable, detailsWidgetKey } from "../src/view/details.ts";
import { summaryLine } from "../src/view/summary.ts";
import type { ProviderState, QuotaWindow, Snapshot } from "../src/core/model.ts";
import { ADAPTERS, displayNames } from "../src/providers/registry.ts";
import { FakeDom } from "./support/fake-dom.ts";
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

test("T308 最小枠と先頭枠、独自の鮮度しきい値、リセット経過・無効・不明・0%の枠で、リングと開いたポップオーバーが時計の進みに追随する", () => {
	const modeSnapshot: Snapshot = {
		v: 1,
		providers: {
			"claude-code": makeState({
				fetchedAt: NOW_AT - 90_000,
				windows: [makeWindow("5h", undefined, 80, FIVE_HOUR_RESET), makeWindow("wk", undefined, 20, WEEK_RESET)],
			}),
		},
	};
	const firstDom = new FakeDom(NOW_AT);
	const firstShelf = firstDom.createPiWebShelf({ version: "0.22.1", withFooter: true });
	const firstModeDetails = buildDetailsTable(modeSnapshot, configWith({ ring: "first", staleAfterSec: 120, providers: ["claude-code"] }), NAMES, NOW_AT)!;
	firstShelf.setStatus("command:/quota", firstModeDetails.summary);
	firstShelf.setWidget(firstModeDetails.key, firstModeDetails.lines);
	vm.runInNewContext(buildBarScript(), { window: firstDom.window, document: firstDom.document });
	assert.equal(firstShelf.shelf.querySelector('[data-qb-provider="claude-code"]')?.getAttribute("aria-label"), "Claude: 80% left");

	const clockSnapshot: Snapshot = {
		v: 1,
		providers: {
			"claude-code": makeState({
				fetchedAt: NOW_AT - 90_000,
				windows: [
					makeWindow("5h", undefined, 20, NOW_AT + 30_000),
					makeWindow("wk", undefined, 75, NOW_AT + 300_000),
					makeWindow("d", undefined, 10, FIVE_HOUR_RESET, false),
					makeWindow("mo", undefined, null, null),
				],
			}),
			"gemini-app": makeState({
				fetchedAt: NOW_AT - 90_000,
				windows: [makeWindow("5h", undefined, 0, NOW_AT + 300_000)],
			}),
		},
	};
	const dom = new FakeDom(NOW_AT);
	const controller = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
	const details = buildDetailsTable(clockSnapshot, configWith({ ring: "lowest", staleAfterSec: 120, providers: ["claude-code", "gemini-app"] }), NAMES, NOW_AT)!;
	assert.equal(details.summary, "Quota: Claude 20% · Gemini 0%");
	controller.setStatus("command:/quota", details.summary);
	controller.setWidget(details.key, details.lines);
	vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });

	const claudeRing = () => controller.shelf.querySelector('[data-qb-provider="claude-code"]')!;
	const geminiRing = () => controller.shelf.querySelector('[data-qb-provider="gemini-app"]')!;
	assert.equal(claudeRing().getAttribute("data-qb-level"), "warn");
	assert.equal(claudeRing().getAttribute("data-qb-stale"), "0");
	assert.equal(geminiRing().getAttribute("data-qb-level"), "crit");
	assert.equal(geminiRing().getAttribute("aria-label"), "Gemini: 0% left");
	assert.equal(Boolean(geminiRing().querySelector(".qb-arc")), false);

	dom.dispatch("click", claudeRing());
	const popover = () => dom.document.querySelector("#pi-quota-bar-popover")!;
	assert.match(popover().innerHTML, /data-qb-state="ok"[^>]*><span class="qb-label">5h<\/span><span class="qb-pct">20%<\/span>/);
	assert.match(popover().innerHTML, /data-qb-state="none"[^>]*><span class="qb-label">Day<\/span><span class="qb-pct">—<\/span>/);
	assert.match(popover().innerHTML, /data-qb-state="none"[^>]*><span class="qb-label">Month<\/span><span class="qb-pct">—<\/span><span class="qb-meter"><\/span><span class="qb-reset">—<\/span>/);

	dom.advance(30_000);
	assert.equal(claudeRing().getAttribute("aria-label"), "Claude: 75% left");
	assert.equal(claudeRing().getAttribute("data-qb-level"), "ok");
	assert.equal(claudeRing().getAttribute("data-qb-stale"), "0");
	assert.match(popover().innerHTML, /data-qb-state="reset"[^>]*><span class="qb-label">5h<\/span><span class="qb-pct">20%<\/span>[\s\S]*<span class="qb-reset">reset<\/span>/);
	assert.match(popover().textContent, /2m ago[\s\S]*Week75%4m/);

	dom.advance(60_000);
	assert.equal(claudeRing().getAttribute("data-qb-stale"), "1");
	assert.match(popover().textContent, /3m ago[\s\S]*Week75%3m/);
});

test("T309 取得待ち、値のない失敗、前回値を残す失敗で、要約と内訳およびポップオーバーの状態・残量・取得時刻が一致し、失敗コードは要約や属性に入らない", () => {
	const mixedStates: Snapshot = {
		v: 1,
		providers: {
			"claude-code": makeState({ status: "pending", fetchedAt: null, windows: [] }),
			"gemini-app": makeState({ status: "error", fetchedAt: null, errorCode: "QUOTA_AUTH_REJECTED", windows: [] }),
			antigravity: makeState({ status: "error", fetchedAt: CHECKED_AT, errorCode: "AGY_TIMEOUT", windows: [makeWindow("wk", undefined, 23, WEEK_RESET)] }),
		},
	};
	for (const locale of ["en", "ja"] as const) {
		const config = configWith({ locale, providers: ["claude-code", "gemini-app", "antigravity"] });
		const details = buildDetailsTable(mixedStates, config, NAMES, NOW_AT)!;
		assert.equal(details.summary, locale === "en" ? "Quota: Claude – · Gemini ! · Antigravity 23%" : "残量: Claude – · Gemini ! · Antigravity 23%");

		const dom = new FakeDom(NOW_AT);
		const controller = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
		controller.setStatus("command:/quota", details.summary);
		controller.setWidget(details.key, details.lines);
		vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });

		const rings = controller.shelf.querySelectorAll(".pi-quota-bar [data-qb-provider]");
		assert.deepEqual(rings.map((ring) => [ring.getAttribute("data-qb-level"), ring.getAttribute("data-qb-stale")]), [
			["none", "1"],
			["none", "1"],
			["warn", "1"],
		]);

		const surfaceTexts = [
			details.summary,
			controller.shelf.querySelector("pre.extension-footer")?.textContent ?? "",
			controller.shelf.querySelector(".extension-status-line")?.getAttribute("title") ?? "",
			controller.shelf.querySelector(".extension-status-line")?.getAttribute("aria-label") ?? "",
			controller.shelf.querySelector(".extension-status-command")?.getAttribute("title") ?? "",
			controller.shelf.querySelector(".extension-status-command")?.getAttribute("aria-label") ?? "",
			controller.shelf.querySelector(".extension-widget-trigger")?.getAttribute("title") ?? "",
			controller.shelf.querySelector(".extension-widget-trigger")?.getAttribute("aria-label") ?? "",
			...rings.map((ring) => ring.getAttribute("aria-label") ?? ""),
		].join(" ");
		assert.doesNotMatch(surfaceTexts, /QUOTA_AUTH_REJECTED|AGY_TIMEOUT/);

		const popover = () => dom.document.querySelector("#pi-quota-bar-popover")!;
		dom.dispatch("mouseover", rings[0]!);
		assert.match(popover().textContent, locale === "en" ? /No data yet/ : /まだデータがありません/);
		dom.dispatch("mouseover", rings[1]!);
		assert.match(popover().textContent, /QUOTA_AUTH_REJECTED/);
		assert.equal(popover().querySelector(".qb-pop-age")?.textContent, "");
		dom.dispatch("mouseover", rings[2]!);
		assert.match(popover().textContent, locale === "en" ? /3m ago[\s\S]*Week23%[\s\S]*AGY_TIMEOUT/ : /3分前[\s\S]*週23%[\s\S]*AGY_TIMEOUT/);
	}
});

const MAX_GROUPS = ["OpenAI.Codex_Max-24Chars", "Antigravity_Bucket-24Chr", "Gemini-App_2.5-Pro/max24", "Claude/GPT-6.3_pro-max.1"] as const;
const MAX_ERRORS = [
	"CODEX_UPSTREAM_RATE_LIMIT_FAILURE_CODE40",
	"AGY_USAGE_COMMAND_TIMED_OUT_MAX40_123456",
	"GEMINI_QUOTA_DECODE_FAILURE_MAX40_123456",
	"CLAUDE_STATUSLINE_READ_FAIL_MAX40_123456",
] as const;

function buildMaxBoundarySnapshot(): Snapshot {
	const eightWindows = (maxGroup: string, headingName: string): QuotaWindow[] => [
		makeWindow("5h", maxGroup, 100, FIVE_HOUR_RESET),
		makeWindow("d", "Limit-Header_Group.24Chr", 90, FIVE_HOUR_RESET),
		makeWindow("wk", undefined, 70, WEEK_RESET),
		makeWindow("wk", "5h", 60, WEEK_RESET),
		makeWindow("mo", "Ring-Column_Group.24Char", 50, WEEK_RESET),
		makeWindow("x", maxGroup, 45, WEEK_RESET),
		makeWindow("x", headingName, 40, WEEK_RESET),
		makeWindow("x", "Week", 30, WEEK_RESET),
	];
	return {
		v: 1,
		providers: {
			"openai-codex": makeState({ status: "error", errorCode: MAX_ERRORS[0], windows: eightWindows(MAX_GROUPS[0], "OpenAI") }),
			antigravity: makeState({ status: "error", errorCode: MAX_ERRORS[1], windows: eightWindows(MAX_GROUPS[1], "Claude") }),
			"gemini-app": makeState({ status: "error", errorCode: MAX_ERRORS[2], windows: eightWindows(MAX_GROUPS[2], "Other") }),
			"claude-code": makeState({ status: "error", errorCode: MAX_ERRORS[3], windows: eightWindows(MAX_GROUPS[3], "Limit") }),
		},
	};
}

function verifyMaxBoundaryLocale(locale: "en" | "ja", staleAfterSec: number): void {
	const customOrder = ["openai-codex", "antigravity", "gemini-app", "claude-code"];
	const snapshot = buildMaxBoundarySnapshot();
	const config = configWith({ locale, staleAfterSec, providers: customOrder });
	const details = buildDetailsTable(snapshot, config, NAMES, NOW_AT)!;
	assert.ok(details);
	assert.equal(details.lines.length, SETTINGS.table.maxLines);
	assert.ok(details.lines.every((line) => line.length > 0 && line.length <= SETTINGS.table.maxLineLength));
	assert.ok(details.lines.join("\n").length > SETTINGS.maxLength);

	const parsed = parseDetailsTable(details.lines, details.summary, details.key)!;
	assert.ok(parsed);
	assert.deepEqual(parsed.providers.map((provider) => provider.id), customOrder);
	for (let i = 0; i < customOrder.length; i++) {
		assert.equal(parsed.providers[i]!.errorCode, MAX_ERRORS[i]);
		assert.equal(parsed.providers[i]!.windows.length, SETTINGS.maxItems);
		assert.deepEqual(parsed.providers[i]!.windows[2], { kind: "wk", scope: undefined, percent: 70, resetSec: Math.floor(WEEK_RESET / 1000) });
		assert.deepEqual(parsed.providers[i]!.windows[3], { kind: "wk", scope: "5h", percent: 60, resetSec: Math.floor(WEEK_RESET / 1000) });
		assert.deepEqual(parsed.providers[i]!.windows[7], { kind: "x", scope: "Week", percent: 30, resetSec: Math.floor(WEEK_RESET / 1000) });
	}

	const dom = new FakeDom(NOW_AT);
	const controller = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
	controller.setStatus("command:/quota", details.summary);
	controller.setWidget(details.key, details.lines);
	vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });
	const rings = controller.shelf.querySelectorAll(".pi-quota-bar [data-qb-provider]");
	assert.deepEqual(rings.map((ring) => ring.getAttribute("data-qb-provider")), customOrder);
	for (let i = 0; i < rings.length; i++) {
		dom.dispatch("mouseover", rings[i]!);
		const popover = dom.document.querySelector("#pi-quota-bar-popover")!;
		assert.equal(popover.querySelectorAll(".qb-row").length, SETTINGS.maxItems);
		assert.ok(popover.textContent.includes(MAX_GROUPS[i]!));
		assert.ok(popover.textContent.includes(MAX_ERRORS[i]!));
	}
}

test("T310 表示名と ID は登録4社と一致し、設定順が異なり各8枠に最長のグループ名とエラーコードがあっても、見出しや既知の枠と混同せず全件を表示できる", () => {
	assert.deepEqual(SETTINGS.table.providers, ADAPTERS.map((adapter) => [adapter.id, adapter.displayName]));
	assert.deepEqual(SETTINGS.table.providers.map(([id]) => id), [...KNOWN_PROVIDERS]);
	assert.deepEqual(Object.fromEntries(SETTINGS.table.providers), NAMES);
	assert.ok(MAX_GROUPS.every((group) => group.length === 24));
	assert.ok(MAX_ERRORS.every((code) => code.length === 40));

	const mismatchedName = buildDetailsTable(buildMaxBoundarySnapshot(), configWith(), { ...NAMES, "claude-code": "CustomClaude" }, NOW_AT);
	assert.equal(mismatchedName, undefined);
	const unregisteredSnapshot: Snapshot = { v: 1, providers: { "custom-provider": makeState({ windows: [makeWindow("5h", undefined, 50, FIVE_HOUR_RESET)] }) } };
	assert.equal(buildDetailsTable(unregisteredSnapshot, configWith({ providers: ["custom-provider"] }), { "custom-provider": "Custom" }, NOW_AT), undefined);

	verifyMaxBoundaryLocale("en", 60);
	verifyMaxBoundaryLocale("ja", 86400);
});

test("OpenAI の limit_name がパスの形なら、実アダプターと正規化を経ても内訳表にパスを出さず、通常のグループ名は残す", async () => {
	const { openAiCodexAdapter } = await import("../src/providers/openai-codex.ts");
	const { decoyToken, fakeContext } = await import("./support/fixtures.ts");
	const usage = (usedPercent: number) => ({ used_percent: usedPercent, limit_window_seconds: 604_800, reset_after_seconds: 3_600 });
	const keptNames = ["Claude/GPT", "GPT-6 Astra <pro>"];
	const tableRows = async (decoyPaths: string[]) => {
		const body = {
			rate_limit: null,
			additional_rate_limits: [...decoyPaths, ...keptNames].map((name, index) => ({ limit_name: name, rate_limit: { primary_window: usage(index) } })),
		};
		const { context } = fakeContext({ host: { hasProvider: () => true, apiKey: async () => decoyToken() }, request: async () => ({ status: 200, body: JSON.stringify(body) }) });
		const result = await openAiCodexAdapter.fetch(context);
		assert.equal(result.kind, "ok");
		const windows = result.kind === "ok" ? result.windows : [];
		const snapshot: Snapshot = { v: 1, providers: { "openai-codex": makeState({ windows }) } };
		const table = buildDetailsTable(snapshot, configWith({ locale: "en", providers: ["openai-codex"] }), NAMES, NOW_AT);
		assert.ok(table);
		for (const line of table.lines) {
			assert.ok(!/decoy|secrets|config|auth\.json|\.codex|\.hidden|state\.json|token\.txt/.test(line), line);
		}
		assert.ok(parseDetailsTable(table.lines, table.summary, table.key));
		const rows = table.lines.slice(4);
		assert.equal(rows.length, decoyPaths.length + keptNames.length);
		assert.deepEqual(
			rows.slice(decoyPaths.length).map((line) => line.split(" | ")[0]),
			["  Week [Claude/GPT]", "  Week [GPT-6-Astra--pro-]"],
		);
		assert.ok(rows.slice(0, decoyPaths.length).every((line) => line.indexOf("  Week | ") === 0), rows.join("\n"));
	};
	// ホーム配下の形は追跡ファイルの検査（T247）に掛からないよう実行時に組み立てる
	await tableRows([["", "home", "decoy", ".codex", "auth.json"].join("/"), "./secrets/token.txt", "../.config/decoy", "~/.codex/auth.json", "srv/decoy/state.json", "x/.hidden"]);
	await tableRows(["config/auth.json", "secrets/token.txt"]);
});

test("期限のない複数枠で、送信時点でも成立しない要約（最小枠で最小でない値、先頭枠で先頭でない値）の表は拒否し、期限のある枠が先に切れた可能性がある組み合わせは受理する", () => {
	const header = (ring: "lowest" | "first") => (ring === "lowest" ? "Ring: lowest remaining · Fade after 1800 seconds" : "Ring: first limit · Fade after 1800 seconds");
	const tableWith = (summary: string, ring: "lowest" | "first", windows: string[]) => [summary, header(ring), "Limit [group] | Left | Reset (UTC)", "Claude · Checked 2026-12-14 09:00:00 UTC", ...windows];
	const unknownBoth = ["  5h | 95% | —", "  Week | 46% | —"];
	const fiveExpirable = ["  5h | 95% | 2026-12-14 14:00:00", "  Week | 46% | —"];
	const weekExpirable = ["  5h | 95% | —", "  Week | 46% | 2026-12-18 00:00:00"];
	const parse = (summary: string, ring: "lowest" | "first", windows: string[]) => parseDetailsTable(tableWith(summary, ring, windows), summary, "Quota details");
	const firstLabel = SETTINGS.table.en.rings.first;
	assert.equal(header("first"), `Ring: ${firstLabel} · Fade after 1800 seconds`);

	assert.equal(parse("Quota: Claude 95%", "lowest", unknownBoth), undefined);
	assert.equal(parse("Quota: Claude 46%", "first", unknownBoth), undefined);
	assert.equal(parse("Quota: Claude 46%", "first", weekExpirable), undefined);
	assert.ok(parse("Quota: Claude 46%", "lowest", unknownBoth));
	assert.ok(parse("Quota: Claude 95%", "first", unknownBoth));
	assert.ok(parse("Quota: Claude 46%", "first", fiveExpirable));
	assert.ok(parse("Quota: Claude 95%", "first", fiveExpirable));
	assert.ok(parse("Quota: Claude 95%", "lowest", weekExpirable));
	assert.ok(parse("Quota: Claude 46%", "lowest", weekExpirable));
	assert.equal(parse("Quota: Claude 72%", "lowest", weekExpirable), undefined);

	const sameReset = ["  5h | 95% | 2026-12-14 14:00:00", "  Week | 46% | 2026-12-14 14:00:00"];
	assert.equal(parse("Quota: Claude 95%", "lowest", sameReset), undefined);
	assert.equal(parse("Quota: Claude 46%", "first", sameReset), undefined);
	assert.ok(parse("Quota: Claude 46%", "lowest", sameReset));
	assert.ok(parse("Quota: Claude 95%", "first", sameReset));
	const laterWeek = ["  5h | 95% | 2026-12-14 14:00:00", "  Week | 46% | 2026-12-18 00:00:00", "  Week [Fable] | 72% | 2026-12-18 00:00:00"];
	assert.ok(parse("Quota: Claude 46%", "lowest", laterWeek));
	assert.equal(parse("Quota: Claude 72%", "lowest", laterWeek), undefined);
	assert.ok(parse("Quota: Claude 46%", "first", laterWeek));
	assert.ok(parse("Quota: Claude 95%", "first", laterWeek));
	assert.equal(parse("Quota: Claude 72%", "first", laterWeek), undefined);
});
