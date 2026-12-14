import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { buildBarScript } from "../src/pi-web/bar.ts";
import { buildDetailsTable } from "../src/view/details.ts";
import type { ProviderState, QuotaWindow, Snapshot } from "../src/core/model.ts";
import { displayNames } from "../src/providers/registry.ts";
import { FakeDom } from "./support/fake-dom.ts";
import type { PiWebVersion } from "./support/fake-dom.ts";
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

function runVersionOrderCase(version: PiWebVersion, withFooter: boolean, order: "script-first" | "status-first" | "widget-first"): void {
	const dom = new FakeDom(NOW_AT);
	const details = buildDetailsTable(SAMPLE_SNAPSHOT, configWith(), NAMES, NOW_AT)!;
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
}

test("T311 0.20.0 の単一の子と 0.22.0・0.22.1 の配列の子で、フッター指定の有無や表と要約の到着順を問わず対象の隣だけにリングが一組でき、フッター・他コマンド・timeline を変更しない", () => {
	const versions: readonly PiWebVersion[] = ["0.20.0", "0.22.0", "0.22.1"];
	const orders = ["script-first", "status-first", "widget-first"] as const;
	for (const version of versions) {
		for (const withFooter of [true, false]) {
			for (const order of orders) runVersionOrderCase(version, withFooter, order);
		}
	}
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
});
