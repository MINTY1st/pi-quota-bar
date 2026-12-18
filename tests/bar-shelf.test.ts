import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { SETTINGS, buildBarScript, installBar, renderItem, styleText } from "../src/pi-web/bar.ts";
import type { BarView } from "../src/pi-web/bar.ts";
import { buildDetailsTable } from "../src/view/details.ts";
import type { ProviderState, QuotaWindow, Snapshot } from "../src/core/model.ts";
import { displayNames } from "../src/providers/registry.ts";
import { FakeDom } from "./support/fake-dom.ts";
import type { FakeNode, PiWebVersion } from "./support/fake-dom.ts";
import { configWith, decoyToken } from "./support/fixtures.ts";

const NAMES = displayNames();
const NOW_AT = Date.UTC(2026, 11, 14, 9, 3, 0);
const FETCHED_AT = Date.UTC(2026, 11, 14, 9, 0, 0);
const FIVE_HOUR_RESET = Date.UTC(2026, 11, 14, 14, 0, 0);
const WEEK_RESET = Date.UTC(2026, 11, 18, 0, 0, 0);

const makeWindow = (kind: QuotaWindow["kind"], scope: string | undefined, remainingPercent: number | null, resetsAt: number | null, active = true): QuotaWindow => ({
	kind,
	scope,
	remainingPercent,
	resetsAt,
	active,
});

const makeState = (overrides: Partial<ProviderState>): ProviderState => ({
	status: "ok",
	fetchedAt: FETCHED_AT,
	attemptAt: null,
	failures: 0,
	errorCode: null,
	windows: [],
	...overrides,
});

const SAMPLE_SNAPSHOT: Snapshot = {
	v: 1,
	providers: {
		"claude-code": makeState({ windows: [makeWindow("5h", undefined, 95, FIVE_HOUR_RESET), makeWindow("wk", undefined, 46, WEEK_RESET), makeWindow("wk", "Fable", 72, WEEK_RESET)] }),
		"gemini-app": makeState({ windows: [makeWindow("wk", undefined, 60, WEEK_RESET)] }),
		antigravity: makeState({ windows: [makeWindow("wk", "Claude/GPT", 23, WEEK_RESET)] }),
		"openai-codex": makeState({ windows: [makeWindow("5h", undefined, 66, FIVE_HOUR_RESET), makeWindow("wk", undefined, 95, WEEK_RESET)] }),
	},
};

const HIDDEN = "data-pi-quota-bar-hidden";

function runVersionOrderCase(version: PiWebVersion, withFooter: boolean, order: "script-first" | "status-first" | "widget-first", locale: "en" | "ja" = "en") {
	const dom = new FakeDom(NOW_AT);
	const details = buildDetailsTable(SAMPLE_SNAPSHOT, configWith({ locale }), NAMES, NOW_AT)!;
	const controller = dom.createPiWebShelf({ version, withFooter });
	controller.setStatus("git", "git: main");
	controller.setStatus("command:/build", "Build");
	controller.setWidget("timeline", ["step 1", "step 2"]);

	if (order === "script-first") vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });
	if (order === "status-first") {
		controller.setStatus("command:/quota", details.summary);
		vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });
		assert.equal(controller.shelf.querySelector(".pi-quota-bar"), null);
		controller.setWidget(details.key, details.lines);
		dom.advance(60);
	} else if (order === "widget-first") {
		controller.setWidget(details.key, details.lines);
		vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });
		assert.equal(controller.shelf.querySelector(".pi-quota-bar"), null);
		controller.setStatus("command:/quota", details.summary);
		dom.advance(60);
	} else {
		controller.setStatus("command:/quota", details.summary);
		controller.setWidget(details.key, details.lines);
		dom.advance(60);
	}

	const bars = controller.shelf.querySelectorAll(".pi-quota-bar");
	assert.equal(bars.length, 1, `${version} footer=${withFooter} order=${order}`);
	const commands = controller.shelf.querySelectorAll(".extension-status-command");
	const quotaCommand = commands.find((button) => button.getAttribute("title")?.endsWith(" · /quota"))!;
	const buildCommand = commands.find((button) => button.textContent === "Build")!;
	assert.equal(quotaCommand.getAttribute("data-pi-quota-bar"), "1");
	assert.equal(quotaCommand.nextElementSibling, bars[0]);
	assert.equal(buildCommand.hasAttribute("data-pi-quota-bar"), false);
	assert.equal(bars[0]!.querySelectorAll("[data-qb-provider]").length, 4);
	assert.equal(controller.shelf.querySelector(".extension-widget-content")?.textContent, "step 1\nstep 2");

	const footer = controller.shelf.querySelector("pre.extension-footer");
	if (version === "0.20.0" || !withFooter) {
		assert.equal(footer, null);
		assert.ok(controller.shelf.querySelector(".extension-status-line")?.textContent.includes("git: main"));
	} else {
		assert.equal(footer?.textContent, `git: main · Build · ${details.summary}`);
		assert.ok(!controller.shelf.querySelector(".extension-status-line")!.textContent.includes("git: main"));
	}
	return controller.shelf;
}

test("T369 各版・フッター・到着順で4社のリングを描けたら、英日とも自分の内訳トリガーだけに印を付ける", () => {
	for (const version of ["0.20.0", "0.22.0", "0.22.1"] as const) {
		for (const withFooter of [true, false]) {
			for (const order of ["script-first", "status-first", "widget-first"] as const) {
				for (const locale of ["en", "ja"] as const) {
					const shelf = runVersionOrderCase(version, withFooter, order, locale);
					const trigger = shelf.querySelectorAll(".extension-widget-trigger")[1]!;
					assert.equal(trigger.textContent, locale === "en" ? "Quota details" : "残量の内訳");
					assert.equal(trigger.getAttribute(HIDDEN), "1", `${version} ${withFooter} ${order} ${locale}`);
					assert.equal(shelf.querySelectorAll(`[${HIDDEN}]`).length, 1);
				}
			}
		}
	}
});

test("T370 印・パネルの枠・単独のトリガー群を隠す規則を分け、埋め込みスクリプトにも同じ CSS を入れる", () => {
	const shelf = runVersionOrderCase("0.22.1", true, "script-first");
	const css = styleText();
	assert.equal(shelf.owner.document.querySelector("#pi-quota-bar-style")?.textContent, css);
	for (const selector of [
		`.extension-widget-trigger[${HIDDEN}], .extension-widget-panel[${HIDDEN}]`,
		`.extension-widget-panels:has(> .extension-widget-panel[${HIDDEN}])`,
		`.extension-widget-triggers:not(:has(> .extension-widget-trigger:not([${HIDDEN}])))`,
	]) {
		const rule = `${selector} { display: none !important }`;
		assert.ok(SETTINGS.css.includes(rule), rule);
		assert.ok(css.split("\n").includes(rule), rule);
	}
});

function checkOtherCommandsUntouchedByLegacyPrefix(): void {
	const legacyWire = "qb1 lang=en ring=lowest stale=1800 | claude-code n=Claude s=ok t=1765702800 wk=46@1766016000";
	for (const version of ["0.20.0", "0.22.0", "0.22.1"] as const) {
		const dom = new FakeDom(NOW_AT);
		const details = buildDetailsTable(SAMPLE_SNAPSHOT, configWith(), NAMES, NOW_AT)!;
		const controller = dom.createPiWebShelf({ version, withFooter: true });
		controller.setStatus("command:/build", "qb1 task");
		controller.setStatus("command:/deploy", legacyWire);
		controller.setStatus("command:/quota", details.summary);
		controller.setWidget(details.key, details.lines);
		vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });
		dom.advance(60);

		const bars = controller.shelf.querySelectorAll(".pi-quota-bar");
		assert.equal(bars.length, 1, version);
		const commands = controller.shelf.querySelectorAll(".extension-status-command");
		const buildButton = commands.find((button) => button.getAttribute("title")?.endsWith(" · /build"))!;
		const deployButton = commands.find((button) => button.getAttribute("title")?.endsWith(" · /deploy"))!;
		const quotaButton = commands.find((button) => button.getAttribute("title")?.endsWith(" · /quota"))!;
		assert.equal(buildButton.hasAttribute("data-pi-quota-bar"), false);
		assert.equal(deployButton.hasAttribute("data-pi-quota-bar"), false);
		assert.equal(quotaButton.getAttribute("data-pi-quota-bar"), "1");
		assert.equal(quotaButton.nextElementSibling, bars[0]);

		controller.setWidget(details.key, undefined);
		controller.setStatus("command:/quota", legacyWire);
		dom.advance(60);
		assert.equal(controller.shelf.querySelectorAll(".pi-quota-bar").length, 1, version);
		assert.equal(buildButton.hasAttribute("data-pi-quota-bar"), false);
		assert.equal(deployButton.hasAttribute("data-pi-quota-bar"), false);
		assert.equal(quotaButton.getAttribute("data-pi-quota-bar"), "1");
	}
}

test("T311 0.20.0 の単一の子と 0.22.0・0.22.1 の配列の子で、フッター指定の有無や表と要約の到着順を問わず対象の隣だけにリングが一組でき、フッター・他コマンド・timeline を変更しない", () => {
	const versions: readonly PiWebVersion[] = ["0.20.0", "0.22.0", "0.22.1"];
	const orders = ["script-first", "status-first", "widget-first"] as const;
	for (const version of versions) {
		for (const withFooter of [true, false]) {
			for (const order of orders) runVersionOrderCase(version, withFooter, order);
		}
	}
	checkOtherCommandsUntouchedByLegacyPrefix();
});

test("T312 要約不変で週枠や時刻だけが連続して変わると、内訳の更新表示の解除後の再走査で最後の値が固定中のポップオーバーにも反映され、同一内容では書き直さない", () => {
	const dom = new FakeDom(NOW_AT);
	const controller = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
	vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });
	const makeClaudeDetails = (fablePercent: number, fetchedAt: number) =>
		buildDetailsTable(
			{
				v: 1,
				providers: {
					"claude-code": makeState({
						fetchedAt,
						windows: [makeWindow("5h", undefined, 95, FIVE_HOUR_RESET), makeWindow("wk", undefined, 46, WEEK_RESET), makeWindow("wk", "Fable", fablePercent, WEEK_RESET)],
					}),
				},
			},
			configWith({ providers: ["claude-code"] }),
			NAMES,
			NOW_AT,
		)!;

	const initial = makeClaudeDetails(72, FETCHED_AT);
	controller.setStatus("command:/quota", initial.summary);
	controller.setWidget(initial.key, initial.lines);
	dom.advance(60);

	const claudeRing = () => controller.shelf.querySelector('.pi-quota-bar [data-qb-provider="claude-code"]')!;
	dom.dispatch("click", claudeRing());
	const popover = () => dom.document.querySelector("#pi-quota-bar-popover")!;
	assert.equal(claudeRing().getAttribute("aria-expanded"), "true");
	assert.match(popover().textContent, /3m ago[\s\S]*Fable Week72%/);

	const firstUpdate = makeClaudeDetails(73, FETCHED_AT + 60_000);
	assert.equal(firstUpdate.summary, initial.summary);
	controller.setWidget(firstUpdate.key, firstUpdate.lines);
	const trigger = controller.shelf.querySelector(".extension-widget-trigger")!;
	assert.equal(trigger.classList.contains("is-updating"), true);
	dom.advance(60);
	assert.match(popover().textContent, /Fable Week73%/);

	const secondUpdate = makeClaudeDetails(74, NOW_AT);
	assert.equal(secondUpdate.summary, initial.summary);
	controller.setWidget(secondUpdate.key, secondUpdate.lines);
	assert.equal(trigger.classList.contains("is-updating"), true);
	dom.advance(1100);
	assert.equal(trigger.classList.contains("is-updating"), false);
	dom.advance(60);
	assert.match(popover().textContent, /just now[\s\S]*Fable Week74%/);

	const bar = controller.shelf.querySelector(".pi-quota-bar")!;
	const barWritesBefore = bar.innerHTMLWrites;
	const popoverWritesBefore = popover().innerHTMLWrites;
	dom.mutateAttribute(trigger, "class");
	dom.advance(60);
	assert.equal(bar.innerHTMLWrites, barWritesBefore);
	assert.equal(popover().innerHTMLWrites, popoverWritesBefore);
});

test("T319 同じ会社が異なる棚にあっても起点の枠だけを表示し、セッション切替や棚の削除で古い固定パネルを別の棚へ移さず閉じる", () => {
	const dom = new FakeDom(NOW_AT);
	const firstShelf = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
	const secondShelf = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
	vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });

	const firstDetails = buildDetailsTable(
		{ v: 1, providers: { "claude-code": makeState({ windows: [makeWindow("5h", undefined, 80, FIVE_HOUR_RESET)] }) } },
		configWith({ providers: ["claude-code"] }),
		NAMES,
		NOW_AT,
	)!;
	const secondDetails = buildDetailsTable(
		{ v: 1, providers: { "claude-code": makeState({ windows: [makeWindow("5h", undefined, 20, FIVE_HOUR_RESET)] }) } },
		configWith({ providers: ["claude-code"] }),
		NAMES,
		NOW_AT,
	)!;

	firstShelf.setStatus("command:/quota", firstDetails.summary);
	firstShelf.setWidget(firstDetails.key, firstDetails.lines);
	secondShelf.setStatus("command:/quota", secondDetails.summary);
	secondShelf.setWidget(secondDetails.key, secondDetails.lines);
	dom.advance(60);

	const firstRing = firstShelf.shelf.querySelector('.pi-quota-bar [data-qb-provider="claude-code"]')!;
	const secondRing = secondShelf.shelf.querySelector('.pi-quota-bar [data-qb-provider="claude-code"]')!;
	firstRing.rect = { top: 700, bottom: 726, left: 900, right: 926, width: 26, height: 26 };
	secondRing.rect = { top: 400, bottom: 426, left: 500, right: 526, width: 26, height: 26 };
	assert.equal(firstRing.getAttribute("data-qb-level"), "ok");
	assert.equal(secondRing.getAttribute("data-qb-level"), "warn");

	const popover = () => dom.document.querySelector("#pi-quota-bar-popover");
	dom.dispatch("mouseover", firstRing);
	assert.match(popover()!.textContent, /5h80%/);
	assert.doesNotMatch(popover()!.textContent, /5h20%/);

	dom.dispatch("click", firstRing);
	assert.equal(firstRing.getAttribute("aria-expanded"), "true");
	assert.equal(secondRing.getAttribute("aria-expanded"), "false");
	assert.equal(popover()!.style.bottom, "108px");

	dom.dispatch("click", secondRing);
	assert.match(popover()!.textContent, /5h20%/);
	assert.equal(firstRing.getAttribute("aria-expanded"), "false");
	assert.equal(secondRing.getAttribute("aria-expanded"), "true");
	assert.equal(popover()!.style.bottom, "408px");

	secondShelf.remove();
	dom.advance(60);
	assert.equal(popover(), null);
	assert.equal(firstRing.getAttribute("aria-expanded"), "false");
});

test("T318 棚の props が欠落・複数・未知形・アクセサー・件数不一致・別キーの場合、別経路を探索せず、例外やおとり値を記録せずに要約へ戻る", () => {
	const decoy = decoyToken();
	const details = buildDetailsTable(SAMPLE_SNAPSHOT, configWith(), NAMES, NOW_AT)!;
	const brokenMutations: Array<(shelf: Record<string, unknown>, propsKey: string, validProps: unknown) => void> = [
		(shelf, propsKey) => {
			delete shelf[propsKey];
		},
		(shelf, propsKey, validProps) => {
			shelf[propsKey] = validProps;
			shelf.__reactProps$second = validProps;
		},
		(shelf, propsKey) => {
			shelf[propsKey] = { children: [] };
		},
		(shelf, propsKey, validProps) => {
			const children = (validProps as { children: unknown[] }).children;
			shelf[propsKey] = { children: [children[0], children[1], null] };
		},
		(shelf, propsKey) => {
			shelf[propsKey] = { children: { withoutProps: decoy } };
		},
		(shelf, propsKey) => {
			Object.defineProperty(shelf, propsKey, {
				get() {
					throw new Error(`accessor ${decoy}`);
				},
				configurable: true,
			});
		},
		(shelf, propsKey) => {
			const inherited = Object.create(Object.getPrototypeOf(shelf));
			inherited[propsKey] = shelf[propsKey];
			delete shelf[propsKey];
			Object.setPrototypeOf(shelf, inherited);
		},
		(shelf, propsKey) => {
			shelf[propsKey] = {
				children: [
					{
						props: {
							widgets: [
								{
									key: details.key,
									get lines(): string[] {
										throw new Error(`lines accessor ${decoy}`);
									},
								},
							],
						},
					},
					null,
				],
			};
		},
		(shelf, propsKey) => {
			shelf[propsKey] = {
				children: [{ props: { widgets: [{ key: details.key, lines: details.lines }, { key: "extra", lines: ["a"] }] } }, null],
			};
		},
		(shelf, propsKey) => {
			shelf[propsKey] = {
				children: [
					{
						props: {
							widgets: [
								{
									key: "Wrong key",
									get lines(): string[] {
										throw new Error(`wrong key lines read ${decoy}`);
									},
								},
							],
						},
					},
					null,
				],
			};
		},
		(shelf, propsKey) => {
			shelf[propsKey] = new Proxy(
				{},
				{
					getOwnPropertyDescriptor() {
						throw new Error(`proxy trap ${decoy}`);
					},
				},
			);
		},
	];

	for (const applyBroken of brokenMutations) {
		const dom = new FakeDom(NOW_AT);
		const controller = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
		vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });
		controller.setStatus("command:/quota", details.summary);
		controller.setWidget(details.key, details.lines);
		dom.advance(60);

		const ring = controller.shelf.querySelector('.pi-quota-bar [data-qb-provider="claude-code"]')!;
		dom.dispatch("click", ring);
		assert.ok(dom.document.querySelector("#pi-quota-bar-popover"));

		const shelfRecord = controller.shelf as unknown as Record<string, unknown>;
		Object.defineProperty(shelfRecord, "__reactFiber$trap", {
			get() {
				throw new Error(`fiber explored ${decoy}`);
			},
			configurable: true,
		});
		const validProps = shelfRecord[controller.propsKey];
		applyBroken(shelfRecord, controller.propsKey, validProps);
		dom.mutate();
		dom.advance(60);

		const quotaButton = controller.shelf.querySelector(".extension-status-command")!;
		assert.equal(quotaButton.hasAttribute("data-pi-quota-bar"), false);
		assert.equal(quotaButton.textContent, details.summary);
		assert.equal(controller.shelf.querySelector(".pi-quota-bar"), null);
		assert.equal(dom.document.querySelector("#pi-quota-bar-popover"), null);
		assert.deepEqual(dom.warnings, []);
		assert.ok(!JSON.stringify(dom.warnings).includes(decoy));
	}
	assertRenderFailureKeepsSummaryButton(details, decoy);
	assertDuplicateTriggerGroupsFallBack(details);
});

function assertDuplicateTriggerGroupsFallBack(details: { key: string; summary: string; lines: string[] }): void {
	const dom = new FakeDom(NOW_AT);
	const controller = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
	vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });
	controller.setStatus("command:/quota", details.summary);
	controller.setWidget(details.key, details.lines);
	dom.advance(60);
	assert.equal(controller.shelf.querySelectorAll(".pi-quota-bar").length, 1);

	const original = controller.shelf.querySelector(".extension-widget-triggers")!;
	const duplicate = original.parentNode!.appendChild(dom.createElement("div"));
	duplicate.className = "extension-widget-triggers";
	duplicate.innerHTML = original.innerHTML;
	assert.equal(controller.shelf.querySelectorAll(".extension-widget-triggers").length, 2);
	dom.mutate();
	dom.advance(60);

	const quotaButton = controller.shelf.querySelector(".extension-status-command")!;
	assert.equal(quotaButton.hasAttribute("data-pi-quota-bar"), false);
	assert.equal(quotaButton.textContent, details.summary);
	assert.equal(controller.shelf.querySelector(".pi-quota-bar"), null);
}

function assertRenderFailureKeepsSummaryButton(details: { key: string; summary: string; lines: string[] }, decoy: string): void {
	const dom = new FakeDom(NOW_AT);
	const controller = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
	controller.setStatus("command:/quota", details.summary);
	controller.setWidget(details.key, details.lines);
	const quotaButton = controller.shelf.querySelector(".extension-status-command")!;
	quotaButton.after = () => {
		throw new Error(`dom insert failed ${decoy}`);
	};
	vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });
	assert.equal(quotaButton.hasAttribute("data-pi-quota-bar"), false);
	assert.equal(controller.shelf.querySelector(".pi-quota-bar"), null);
	assert.ok(!JSON.stringify(dom.warnings).includes(decoy));
}

function invalidTableCases(): Array<{ summary: string; key: string; lines: string[]; command?: string }> {
	const base = [
		"Quota: Claude 46%",
		"Ring: lowest remaining · Fade after 1800 seconds",
		"Limit [group] | Left | Reset (UTC)",
		"Claude · Checked 2026-12-14 09:00:00 UTC",
		"  Week | 46% | 2026-12-18 00:00:00",
	];
	const replaceLine = (index: number, line: string) => base.map((entry, position) => (position === index ? line : entry));
	return [
		{ summary: "Quota: Claude 99%", key: "Quota details", lines: base },
		{ summary: "Quota: Claude 99%", key: "Quota details", lines: replaceLine(0, "Quota: Claude 99%") },
		{ summary: "Quota: Claude !", key: "Quota details", lines: ["Quota: Claude !", base[1]!, base[2]!, "Claude · Not checked · Pending"] },
		{ summary: "Quota: Claude !", key: "Quota details", lines: ["Quota: Claude !", base[1]!, base[2]!, "Claude · Not checked · Could not refresh (AGY_TIMEOUT)", "  Week | 46% | —"] },
		{ summary: "Quota: Claude 46%", key: "Quota details", lines: ["Quota: Claude 46%", base[1]!, base[2]!, "Claude · Not checked · Pending"] },
		{ summary: "残量: Claude 46%", key: "Quota details", lines: replaceLine(0, "残量: Claude 46%") },
		{ summary: base[0]!, key: "Quota details", lines: replaceLine(3, "Claude · Checked 2026-02-29 09:00:00 UTC") },
		{ summary: base[0]!, key: "Quota details", lines: replaceLine(4, "  Week | 46% | 2026-04-31 00:00:00") },
		{ summary: base[0]!, key: "Quota details", lines: replaceLine(4, "  Week | 46% | 2026-12-18 24:00:00") },
		{ summary: base[0]!, key: "Quota details", lines: replaceLine(1, "Ring: lowest remaining · Fade after 59 seconds") },
		{ summary: base[0]!, key: "Quota details", lines: replaceLine(1, "Ring: lowest remaining · Fade after 86401 seconds") },
		{ summary: base[0]!, key: "Quota details", lines: replaceLine(2, "Limit | Left") },
		{ summary: base[0]!, key: "Quota details", lines: replaceLine(4, "  Week | 101% | 2026-12-18 00:00:00") },
		{ summary: base[0]!, key: "Quota details", lines: replaceLine(4, "  Year | 46% | 2026-12-18 00:00:00") },
		{ summary: base[0]!, key: "Quota details", lines: replaceLine(4, "  Week | 46%") },
		{ summary: base[0]!, key: "Quota details", lines: [base[0]!, base[1]!, base[2]!, "  Week | 46% | 2026-12-18 00:00:00"] },
		{ summary: "Quota: Unknown 46%", key: "Quota details", lines: ["Quota: Unknown 46%", base[1]!, base[2]!, "Unknown · Checked 2026-12-14 09:00:00 UTC", base[4]!] },
		{ summary: "Quota: Claude 46% · Claude 46%", key: "Quota details", lines: ["Quota: Claude 46% · Claude 46%", base[1]!, base[2]!, base[3]!, base[4]!, base[3]!, base[4]!] },
		{ summary: base[0]!, key: "Quota details", lines: [...base, ...Array.from({ length: 8 }, () => base[4]!)] },
		{ summary: base[0]!, key: "Quota details", lines: base.slice(0, 3) },
		{ summary: "Quota: Claude 95%", key: "Quota details", lines: ["Quota: Claude 95%", base[1]!, base[2]!, base[3]!, "  5h | 95% | —", "  Week | 46% | —"] },
		{ summary: base[0]!, key: "Quota details", lines: [base[0]!, "Ring: first limit · Fade after 1800 seconds", base[2]!, base[3]!, "  5h | 95% | —", "  Week | 46% | —"] },
		{ summary: base[0]!, key: "Quota details", lines: [...base, ...Array.from({ length: 35 }, () => base[4]!)] },
		{ summary: base[0]!, key: "Quota details", lines: [...base, "  " + "x".repeat(255)] },
		{ summary: base[0]!, key: "Quota details", lines: replaceLine(4, "  Week\t| 46% | 2026-12-18 00:00:00") },
		{ summary: base[0]!, key: "Quota details", lines: replaceLine(4, "  Week [<img src=x onerror=1>] | 46% | 2026-12-18 00:00:00") },
		{ summary: base[0]!, key: "Quota details", lines: base, command: "command:/other" },
		{ summary: "qb1 task", key: "Quota details", lines: base },
		{ summary: "qb1 task", key: "Quota details", lines: base, command: "command:/build" },
		{ summary: "qb1 lang=en ring=lowest stale=1800 | claude-code n=Claude s=ok t=1765702800 wk=46@1766016000", key: "Quota details", lines: base, command: "command:/build" },
	];
}

function checkEmptyProviderModelLeavesItemVisible(): void {
	const dom = new FakeDom(NOW_AT);
	const item = dom.addStatusItem("qb1 task");
	const state = installBar(dom.window as unknown as BarView);
	assert.equal(item.hasAttribute("data-pi-quota-bar"), false);
	assert.equal(dom.document.querySelector(".pi-quota-bar"), null);
	renderItem(dom.window as unknown as BarView, state, item as unknown as Element, { lang: "en", ring: "lowest", staleSec: 1800, providers: [] });
	assert.equal(item.hasAttribute("data-pi-quota-bar"), false);
	assert.equal(dom.document.querySelector(".pi-quota-bar"), null);
}

test("T313 要約と表の不一致、不正な日時・列・会社・文字、過長・欠損・HTML混入、別コマンドでは以前のリングとポップオーバーを除き、元の表示を保つ", () => {
	const valid = buildDetailsTable(
		{ v: 1, providers: { "claude-code": makeState({ windows: [makeWindow("wk", undefined, 46, WEEK_RESET)] }) } },
		configWith({ providers: ["claude-code"] }),
		NAMES,
		NOW_AT,
	)!;

	for (const testCase of invalidTableCases()) {
		const dom = new FakeDom(NOW_AT);
		const controller = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
		vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });
		controller.setStatus("command:/quota", valid.summary);
		controller.setWidget(valid.key, valid.lines);
		dom.advance(60);

		const ring = controller.shelf.querySelector('.pi-quota-bar [data-qb-provider="claude-code"]')!;
		dom.dispatch("click", ring);
		assert.ok(dom.document.querySelector("#pi-quota-bar-popover"));

		if (testCase.command !== undefined) {
			controller.setStatus("command:/quota", undefined);
			controller.setStatus(testCase.command, testCase.summary);
		} else {
			controller.setStatus("command:/quota", testCase.summary);
		}
		controller.setWidget(testCase.key, testCase.lines);
		dom.advance(1200);

		assert.equal(Boolean(controller.shelf.querySelector(".pi-quota-bar")), false, JSON.stringify(testCase));
		assert.equal(Boolean(dom.document.querySelector("#pi-quota-bar-popover")), false, JSON.stringify(testCase));
		const shownButton = controller.shelf.querySelector(".extension-status-command")!;
		assert.equal(shownButton.hasAttribute("data-pi-quota-bar"), false);
		assert.equal(shownButton.textContent, testCase.summary);
		assert.ok(!dom.htmlLog.some((html) => /<img|<script|onerror/i.test(html)));
	}
	checkEmptyProviderModelLeavesItemVisible();
});

function attachForbiddenBrowserApis(dom: FakeDom, tripped: string[]): void {
	const trap = (name: string) => ({
		get() {
			tripped.push(name);
			throw new Error(`forbidden access: ${name}`);
		},
		configurable: true,
	});
	for (const api of ["location", "localStorage", "sessionStorage", "fetch", "XMLHttpRequest"]) {
		Object.defineProperty(dom.window, api, trap(`window.${api}`));
	}
	Object.defineProperty(dom.document, "cookie", trap("document.cookie"));
}

function attachShelfSentinels(shelf: object, propsKey: string, ownSlot: number, tripped: string[]): void {
	const trap = (label: string) => ({
		get() {
			tripped.push(label);
			throw new Error(`sentinel tripped: ${label}`);
		},
		configurable: true,
	});
	Object.defineProperty(shelf, "__reactFiber$99aa", trap("shelf.__reactFiber$"));
	Object.defineProperty(shelf, "__reactContainer$99aa", trap("shelf.__reactContainer$"));
	Object.defineProperty(shelf, "unrelatedField", trap("shelf.unrelatedField"));
	const shelfProps = Reflect.get(shelf, propsKey) as { className?: unknown; children: unknown[] };
	Object.defineProperty(shelfProps, "className", trap("shelfProps.className"));
	const children = shelfProps.children;
	Object.defineProperty(children, "1", trap("children[1] (footer)"));
	const widgetChild = children[0] as { props: { widgets: Array<Record<string, unknown>>; children?: unknown } };
	Object.defineProperty(widgetChild.props, "children", trap("widgetChild.props.children"));
	const widgets = widgetChild.props.widgets;
	Object.defineProperty(widgets, "find", {
		value: () => {
			tripped.push("widgets.find");
			throw new Error("widgets.find is forbidden");
		},
	});
	for (let index = 0; index < widgets.length; index++) {
		if (index !== ownSlot) Object.defineProperty(widgets, String(index), trap(`widgets[${index}]`));
	}
	const ownRecord = widgets[ownSlot]!;
	Object.defineProperty(ownRecord, "placement", trap("ownRecord.placement"));
	Object.freeze(ownRecord.lines);
	Object.freeze(ownRecord);
	widgetChild.props.widgets = new Proxy(widgets, {
		getOwnPropertyDescriptor(target, key) {
			if (key !== String(ownSlot) && key !== "length") tripped.push(`descriptor of ${String(key)}`);
			return Reflect.getOwnPropertyDescriptor(target, key);
		},
		set() { tripped.push("widgets write"); return false; },
	});
	Object.freeze(widgets);
	Object.freeze(children);
	Object.freeze(widgetChild.props);
	Object.freeze(widgetChild);
	Object.freeze(shelfProps);
}

test("T317 同じ棚の自分の位置だけを参照し、前後に空のウィジェットがあっても他者のデータ、フッター、Fiber、URL、ブラウザストレージに触れず、通信も自動クリックも行わない", () => {
	const dom = new FakeDom(NOW_AT);
	const tripped: string[] = [];
	attachForbiddenBrowserApis(dom, tripped);

	const otherShelf = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
	otherShelf.setStatus("command:/quota", "Quota: Claude 46%");
	Object.defineProperty(otherShelf.shelf, otherShelf.propsKey, {
		get() {
			tripped.push("otherShelf.__reactProps$");
			throw new Error("other shelf without matching trigger must not be read");
		},
		configurable: true,
	});

	const targetShelf = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
	const details = buildDetailsTable(SAMPLE_SNAPSHOT, configWith(), NAMES, NOW_AT)!;
	targetShelf.setStatus("git", "git: main");
	targetShelf.setStatus("command:/quota", details.summary);
	targetShelf.setWidget("EmptyBefore", []);
	targetShelf.setWidget("timeline", ["step 1", "step 2"]);
	targetShelf.setWidget(details.key, details.lines);
	targetShelf.setWidget("EmptyAfter", []);
	targetShelf.setWidget("reports", ["report 1", "report 2", "report 3", "report 4"]);

	for (const trigger of targetShelf.shelf.querySelectorAll(".extension-widget-trigger")) {
		(trigger as unknown as { click?: () => void }).click = () => {
			tripped.push("trigger.click");
			throw new Error("automatic trigger click is forbidden");
		};
	}
	attachShelfSentinels(targetShelf.shelf, targetShelf.propsKey, 2, tripped);

	vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });
	dom.advance(60);

	assert.deepEqual(tripped, []);
	assert.deepEqual(dom.warnings, []);
	assert.equal(otherShelf.shelf.querySelectorAll(".pi-quota-bar").length, 0);
	assert.equal(targetShelf.shelf.querySelectorAll(".pi-quota-bar [data-qb-provider]").length, 4);
	assert.equal(targetShelf.shelf.querySelector(".extension-widget-content")?.textContent, "step 1\nstep 2");
});

function detailsShelf(dom = new FakeDom(NOW_AT)) {
	const controller = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
	const { shelf } = controller;
	const details = buildDetailsTable(SAMPLE_SNAPSHOT, configWith(), NAMES, NOW_AT)!;
	const install = () => vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });
	controller.setStatus("command:/quota", details.summary);
	controller.setWidget(details.key, details.lines);
	const trigger = shelf.querySelector(".extension-widget-trigger")!;
	const command = shelf.querySelector(".extension-status-command")!;
	return { dom, controller, shelf, details, install, trigger, command };
}

test("T371 スクリプト読込前や表示失敗中に開いた内訳は枠ごと隠し、その後の timeline は開閉できる", () => {
	for (const timing of ["before", "fallback"]) {
		const { dom, controller, shelf, details, install, trigger } = detailsShelf();
		controller.setWidget("timeline", ["entry"]);
		if (timing === "fallback") {
			controller.setWidget(details.key, ["broken"]);
			install();
			assert.equal(trigger.hasAttribute(HIDDEN), false);
			assert.equal(shelf.querySelector(".pi-quota-bar"), null);
		}
		controller.toggleWidget(details.key);
		if (timing === "before") install();
		else controller.setWidget(details.key, details.lines);
		dom.advance(60);
		const panel = shelf.querySelector(".extension-widget-panels section.extension-widget-panel")!;
		assert.equal(panel.id, trigger.getAttribute("aria-controls"));
		assert.equal(panel.getAttribute("aria-labelledby"), trigger.id);
		assert.equal(shelf.querySelectorAll(".qb-ring").length, 4);
		assert.equal(panel.getAttribute(HIDDEN), "1", timing);
		assert.equal(trigger.getAttribute(HIDDEN), "1", timing);
		controller.toggleWidget("timeline");
		dom.advance(60);
		assert.equal(shelf.querySelector(".extension-widget-panel")?.textContent, "entry");
		assert.equal(shelf.querySelectorAll(`[${HIDDEN}]`).length, 1);
		assert.equal(trigger.getAttribute(HIDDEN), "1");
		controller.toggleWidget("timeline");
		dom.advance(60);
		assert.equal(shelf.querySelector(".extension-widget-panel"), null);
		assert.deepEqual(dom.warnings, []);
	}
});

test("T372 開いた内訳のパネルを同じ棚で一意に確定できなければ、リングを描いても両方を残す", () => {
	const cases: Record<string, (panel: FakeNode, trigger: FakeNode) => void> = {
		missing: (panel) => panel.remove(),
		duplicate: (panel) => {
			panel.parentNode!.appendChild(panel.owner.createElement("section")).className = "extension-widget-panel";
		},
		nested: (panel) => {
			const nested = panel.parentNode!.appendChild(panel.owner.createElement("div"));
			nested.className = "extension-status-shelf";
			nested.appendChild(panel);
		},
		wrongTag: (panel) => { panel.parentNode!.innerHTML = panel.outerHTML.replaceAll("section", "div"); },
		wrongId: (panel) => { panel.id = "unrelated"; },
		wrongLabel: (panel) => panel.setAttribute("aria-labelledby", "unrelated"),
		emptyPanelId: (panel, trigger) => { panel.id = ""; trigger.setAttribute("aria-controls", ""); },
		emptyTriggerId: (panel, trigger) => { trigger.id = ""; panel.setAttribute("aria-labelledby", ""); },
		classOnly: (panel, trigger) => { panel.remove(); trigger.setAttribute("aria-expanded", "false"); },
		ariaOnly: (panel, trigger) => { panel.remove(); trigger.className = "extension-widget-trigger"; },
	};
	for (const [label, change] of Object.entries(cases)) {
		const { controller, shelf, details, install, trigger, dom } = detailsShelf();
		controller.toggleWidget(details.key);
		change(shelf.querySelector(".extension-widget-panel")!, trigger);
		install();
		assert.equal(shelf.querySelectorAll(".qb-ring").length, 4, label);
		assert.equal(shelf.querySelectorAll(`[${HIDDEN}]`).length, 0, label);
		assert.deepEqual(dom.warnings, [], label);
	}
});

test("T373 破損・不一致・未知の props・重複・描画失敗で印を外し、復旧時だけ戻す。旧形式は対象外", () => {
	for (const failure of ["table", "summary", "props", "duplicate", "render"]) {
		const { dom, controller, shelf, details, install, trigger, command } = detailsShelf();
		controller.toggleWidget(details.key);
		install();
		assert.equal(shelf.querySelectorAll(`[${HIDDEN}]`).length, 2);
		const duplicate = dom.createElement("div");
		duplicate.className = "extension-widget-triggers";
		const label = failure === "summary" ? "Quota: Claude 90%" : details.summary;
		if (failure === "table") controller.setWidget(details.key, ["broken"]);
		if (failure === "summary") controller.setStatus("command:/quota", label);
		if (failure === "props") Object.defineProperty(shelf, controller.propsKey, { value: {} });
		if (failure === "duplicate") shelf.appendChild(duplicate);
		if (failure === "render") {
			const bar = shelf.querySelector(".pi-quota-bar")!;
			Object.defineProperty(bar, "innerHTML", { get() { throw new Error("render failed"); } });
		}
		dom.mutate();
		dom.advance(60);
		assert.equal(command.textContent, label, failure);
		assert.equal(command.hasAttribute("data-pi-quota-bar"), false, failure);
		assert.equal(shelf.querySelector(".pi-quota-bar"), null, failure);
		assert.equal(shelf.querySelector(".extension-widget-trigger"), trigger);
		assert.equal(shelf.querySelectorAll(`[${HIDDEN}]`).length, 0, failure);
		duplicate.remove();
		controller.setStatus("command:/quota", details.summary);
		controller.setWidget(details.key, details.lines);
		dom.advance(60);
		assert.equal(shelf.querySelectorAll(`[${HIDDEN}]`).length, 2, failure);
		controller.setStatus("command:/quota", "qb1 lang=en ring=lowest stale=1800 | claude-code n=Claude s=ok t=1765702800 wk=46@1766016000");
		dom.advance(60);
		assert.equal(shelf.querySelectorAll(".qb-ring").length, 1);
		assert.equal(shelf.querySelectorAll(`[${HIDDEN}]`).length, 0);
		assert.deepEqual(dom.warnings, []);
	}
});

function checkMarkWrites(): void {
	const { dom, controller, trigger, details, shelf, install } = detailsShelf();
	controller.toggleWidget(details.key);
	const writes: string[] = [];
	for (const node of [trigger, shelf.querySelector(".extension-widget-panel")!]) {
		const set = node.setAttribute.bind(node);
		const remove = node.removeAttribute.bind(node);
		node.setAttribute = (name, value) => {
			writes.push(`set ${name} ${value}`);
			set(name, value);
			dom.mutateAttribute(node, name);
		};
		node.removeAttribute = (name) => {
			writes.push(`remove ${name}`);
			remove(name);
			dom.mutateAttribute(node, name);
		};
	}
	let scans = 0;
	const query = dom.document.querySelectorAll.bind(dom.document);
	dom.document.querySelectorAll = (selector) => {
		if (selector === ".extension-status-item") scans++;
		return query(selector);
	};
	install();
	dom.advance(200);
	assert.equal(scans, 1);
	dom.mutate();
	dom.advance(200);
	assert.equal(scans, 2);
	assert.deepEqual(writes, [`set ${HIDDEN} 1`, `set ${HIDDEN} 1`]);
	controller.setStatus("command:/quota", undefined);
	dom.advance(200);
	assert.equal(scans, 3);
	assert.deepEqual(writes.slice(2), [`remove ${HIDDEN}`, `remove ${HIDDEN}`]);
	assert.equal(shelf.querySelectorAll(`[${HIDDEN}]`).length, 0);
}

function checkMarkFailure(): void {
	const first = detailsShelf();
	const second = detailsShelf(first.dom);
	const set = second.trigger.setAttribute.bind(second.trigger);
	second.trigger.setAttribute = (name, value) => {
		if (name === HIDDEN) throw new Error("cannot mark trigger");
		set(name, value);
	};
	first.install();
	assert.equal(first.dom.document.querySelectorAll(`[${HIDDEN}]`).length, 0);
	assert.equal(first.command.hasAttribute("data-pi-quota-bar"), false);
	assert.equal(second.command.hasAttribute("data-pi-quota-bar"), false);
	second.trigger.setAttribute = set;
	first.dom.mutate();
	first.dom.advance(60);
	assert.equal(first.dom.document.querySelectorAll(`[${HIDDEN}]`).length, 2);
}

test("T374 消去・作り直し・棚やセッションの交代・例外で印を残さず、同じ状態では書かず再走査しない", () => {
	checkMarkWrites();
	checkMarkFailure();
	const { dom, controller, details, shelf, install, trigger } = detailsShelf();
	install();
	assert.equal(trigger.getAttribute(HIDDEN), "1");
	controller.setWidget(details.key, undefined);
	// React が別の位置に使い回したノードも、文書内にある限り掃除する。
	shelf.appendChild(trigger);
	dom.advance(60);
	assert.equal(trigger.hasAttribute(HIDDEN), false);
	controller.setWidget(details.key, details.lines);
	dom.advance(60);
	const replacement = shelf.querySelector(".extension-widget-triggers .extension-widget-trigger")!;
	assert.notEqual(replacement, trigger);
	assert.equal(replacement.getAttribute(HIDDEN), "1");
	controller.remove();
	dom.advance(60);
	assert.equal(dom.document.querySelectorAll(`[${HIDDEN}]`).length, 0);
	const next = detailsShelf(dom);
	next.shelf.appendChild(replacement);
	dom.advance(60);
	assert.equal(next.trigger.getAttribute(HIDDEN), "1");
	assert.equal(replacement.hasAttribute(HIDDEN), false);
	assert.deepEqual(dom.warnings, []);
});

test("T375 複数の棚と入れ子でも、描画できた棚のトリガーと対応するパネルだけに印を付ける", () => {
	const outer = detailsShelf();
	const nested = detailsShelf(outer.dom);
	const sibling = detailsShelf(outer.dom);
	outer.shelf.appendChild(nested.shelf);
	for (const tab of [outer, nested, sibling]) tab.controller.toggleWidget(tab.details.key);
	nested.controller.setWidget(nested.details.key, ["broken"]);
	sibling.controller.setStatus("command:/quota", undefined);
	outer.install();
	const marked = () => outer.dom.document.querySelectorAll(`[${HIDDEN}]`);
	assert.equal(marked().length, 2);
	assert.equal(outer.trigger.getAttribute(HIDDEN), "1");
	assert.equal(outer.shelf.querySelector(".extension-widget-panel")?.getAttribute(HIDDEN), "1");
	for (const tab of [nested, sibling]) assert.equal(tab.shelf.querySelectorAll(`[${HIDDEN}]`).length, 0);
	outer.controller.setStatus("command:/quota", undefined);
	nested.controller.setWidget(nested.details.key, nested.details.lines);
	outer.dom.advance(60);
	assert.equal(marked().length, 2);
	assert.ok(marked().every((node) => nested.shelf.contains(node)));
	assert.equal(nested.trigger.getAttribute(HIDDEN), "1");
	assert.equal(nested.shelf.querySelector(".extension-widget-panel")?.getAttribute(HIDDEN), "1");
	assert.deepEqual(outer.dom.warnings, []);
});

test("T376 印以外のウィジェット変更、イベントの発火や横取り、他の props や Fiber の参照を番兵で検知する", () => {
	const { dom, shelf, controller, trigger, details, command } = detailsShelf();
	controller.setWidget("timeline", ["entry"]);
	controller.toggleWidget(details.key);
	const panel = shelf.querySelector(".extension-widget-panel")!;
	const timeline = shelf.querySelectorAll(".extension-widget-trigger")[1]!;
	const tripped: string[] = [];
	attachShelfSentinels(shelf, controller.propsKey, 0, tripped);
	for (const target of [trigger, timeline, panel, dom.document, dom.window]) {
		for (const method of ["click", "dispatchEvent", "remove", "after", "appendChild"]) {
			Object.defineProperty(target, method, { value: () => tripped.push(method) });
		}
	}
	const containers = [shelf.querySelector(".extension-widget-panels")!, shelf.querySelector(".extension-widget-triggers")!];
	const original = containers.map((node) => node.outerHTML);
	vm.runInNewContext(`"use strict";${buildBarScript()}`, { window: dom.window, document: dom.document });
	assert.equal(trigger.getAttribute(HIDDEN), "1");
	assert.equal(panel.getAttribute(HIDDEN), "1");
	assert.equal(timeline.hasAttribute(HIDDEN), false);
	assert.equal(dom.events.length, 0);
	const click = dom.dispatch("click", timeline);
	assert.equal(click.defaultPrevented, false);
	assert.equal(click.propagationStopped, false);
	command.textContent = "unrelated";
	dom.mutate();
	dom.advance(60);
	assert.equal(dom.events.length, 1);
	assert.deepEqual(containers.map((node) => node.outerHTML), original);
	assert.equal(shelf.querySelector(".extension-widget-panel"), panel);
	assert.equal(shelf.querySelector(".extension-widget-trigger"), trigger);
	assert.deepEqual(dom.warnings, []);
	assert.deepEqual(tripped, []);
});

test("T377 内訳を隠しても小窓のホバー・フォーカス・固定・切替・解除・30秒更新を保ち、Esc は見ない", () => {
	const { dom, controller, shelf, trigger, install } = detailsShelf(new FakeDom(NOW_AT + 30_000));
	controller.setWidget("timeline", ["entry"]);
	install();
	const body = dom.document.querySelector("body")!;
	const popover = () => dom.document.querySelector("#pi-quota-bar-popover");
	const claude = shelf.querySelector('[data-qb-provider="claude-code"]')!;
	const gemini = shelf.querySelector('[data-qb-provider="gemini-app"]')!;
	assert.equal(trigger.getAttribute(HIDDEN), "1");
	for (const [enter, leave] of [["mouseover", "mouseout"], ["focusin", "focusout"]]) {
		dom.dispatch(enter, claude);
		assert.equal(popover()?.getAttribute("aria-label"), "Claude");
		dom.dispatch(leave, claude, body);
		dom.advance(150);
		assert.equal(popover(), null);
	}
	dom.dispatch("click", claude);
	dom.dispatch("mouseout", claude, body);
	dom.dispatch("click", shelf.querySelectorAll(".extension-widget-trigger")[1]!);
	dom.advance(29_699);
	assert.equal(claude.getAttribute("aria-expanded"), "true");
	assert.match(popover()!.textContent, /3m ago.*Fable Week72%/);
	dom.advance(1);
	assert.match(popover()!.textContent, /4m ago.*Fable Week72%/);
	dom.dispatch("click", gemini);
	assert.equal(popover()?.getAttribute("aria-label"), "Gemini");
	assert.equal(claude.getAttribute("aria-expanded"), "false");
	dom.dispatch("click", gemini);
	assert.equal(popover(), null);
	dom.dispatch("click", claude);
	assert.ok(popover());
	dom.dispatch("click", body);
	assert.equal(popover(), null);
	assert.equal(trigger.getAttribute(HIDDEN), "1");
	assert.deepEqual(dom.listenerTypes(), ["click", "focusin", "focusout", "mouseout", "mouseover"]);
});
