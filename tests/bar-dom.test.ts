import { test } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import vm from "node:vm";
import { buildBarScript, ensureStyle, installBar, scan } from "../src/pi-web/bar.ts";
import type { BarView } from "../src/pi-web/bar.ts";
import { FakeDom } from "./support/fake-dom.ts";
import type { FakeNode } from "./support/fake-dom.ts";

const NOW_SEC = 1_765_430_000;
const WIRE = `qb1 lang=en ring=lowest stale=1800 | claude-code n=Claude s=ok t=${NOW_SEC - 180} 5h=95@${NOW_SEC + 16_380} wk=46@${NOW_SEC + 300_000} | gemini-app n=Gemini s=ok t=${NOW_SEC - 60} 5h=80@${NOW_SEC + 9000}`;
const SUMMARY = "Quota: Claude 46% · Gemini 80%";

function setup(text = WIRE) {
	const dom = new FakeDom(NOW_SEC * 1000);
	const item = dom.addStatusItem(text);
	const other = dom.addStatusItem("git: main");
	const state = installBar(dom.window as unknown as BarView);
	const body = dom.document.body as FakeNode;
	const ring = (id: string) => body.querySelector(`.pi-quota-bar [data-qb-provider="${id}"]`)!;
	const popover = () => dom.document.querySelector("#pi-quota-bar-popover");
	const source = item.children[0]!;
	return { dom, item, other, state, body, ring, popover, source };
}

test("T153 scan はワイヤ文字列の項目に属性を付け、末尾に span.pi-quota-bar を足してリングを入れる", () => {
	const { item } = setup();
	assert.equal(item.getAttribute("data-pi-quota-bar"), "1");
	const bar = item.children[item.children.length - 1]!;
	assert.equal(bar.className, "pi-quota-bar");
	assert.equal(bar.querySelectorAll("[data-qb-provider]").length, 2);
	assert.match(bar.innerHTML, /class="qb-pill"/);
});

test("T154 scan はワイヤ文字列でない項目に手を付けない", () => {
	const { other } = setup();
	assert.equal(other.hasAttribute("data-pi-quota-bar"), false);
	assert.equal(other.children.length, 1);
	assert.equal(other.innerHTMLWrites, 0);
});

test("T155 同じ内容で scan を 2 回呼んでも、2 回目は innerHTML を書かない", () => {
	const { dom, item, state } = setup();
	const bar = item.querySelector(".pi-quota-bar")!;
	const before = bar.innerHTMLWrites;
	scan(dom.window as unknown as BarView, state);
	assert.equal(bar.innerHTMLWrites, before);
});

test("T156 項目の文字列が変わった後の scan は、リングを新しい内容にする", () => {
	const { dom, source, state, ring } = setup();
	source.textContent = WIRE.replace("wk=46", "wk=5");
	scan(dom.window as unknown as BarView, state);
	assert.equal(ring("claude-code").getAttribute("data-qb-level"), "crit");
});

test("T157 項目がワイヤ文字列でなくなった後の scan は、属性と span.pi-quota-bar を除く", () => {
	const { dom, item, source, state } = setup();
	source.textContent = SUMMARY;
	scan(dom.window as unknown as BarView, state);
	assert.equal(item.hasAttribute("data-pi-quota-bar"), false);
	assert.equal(item.querySelector(".pi-quota-bar"), null);
	assert.equal(item.textContent, SUMMARY);
});

test("T158 項目が描き直されて span.pi-quota-bar が無くなった後の scan は付け直す（監視の通知から）", () => {
	const { dom, item } = setup();
	item.querySelector(".pi-quota-bar")!.remove();
	dom.mutate();
	dom.advance(60);
	assert.ok(item.querySelector(".pi-quota-bar [data-qb-provider]"));
});

test("T159 ensureStyle は style#pi-quota-bar-style を 1 つだけ足す", () => {
	const { dom } = setup();
	ensureStyle(dom.window as unknown as BarView);
	ensureStyle(dom.window as unknown as BarView);
	const styles = dom.document.querySelectorAll("style");
	assert.equal(styles.length, 1);
	assert.equal(styles[0]!.id, "pi-quota-bar-style");
	assert.match(styles[0]!.textContent, /\.extension-status-item\[data-pi-quota-bar\] > :not\(\.pi-quota-bar\)\s*\{\s*display: none/);
});

test("T160 リングへの mouseover で、ポップオーバーを body に足してそのプロバイダの内容を入れる", () => {
	const { dom, ring, popover, body } = setup();
	dom.dispatch("mouseover", ring("claude-code").querySelector("svg"));
	const shown = popover()!;
	assert.equal(shown.parentNode, body);
	assert.equal(shown.getAttribute("role"), "dialog");
	assert.equal(shown.getAttribute("aria-label"), "Claude");
	assert.match(shown.textContent, /Claude3m ago5h95%4h 33m/);
});

test("T161 mouseout の 150ms 後に閉じ、その前にポップオーバーに乗れば閉じない", () => {
	const { dom, ring, popover } = setup();
	dom.dispatch("mouseover", ring("claude-code"));
	dom.dispatch("mouseout", ring("claude-code"), dom.document.body as FakeNode);
	dom.advance(149);
	assert.ok(popover());
	dom.advance(1);
	assert.equal(popover(), null);
	dom.dispatch("mouseover", ring("claude-code"));
	dom.dispatch("mouseout", ring("claude-code"), popover());
	dom.dispatch("mouseover", popover()!.querySelector(".qb-row"));
	dom.advance(500);
	assert.ok(popover());
	dom.dispatch("mouseout", popover(), dom.document.body as FakeNode);
	dom.advance(150);
	assert.equal(popover(), null);
});

test("T162 リングのクリックで固定し、aria-expanded を true にする。固定中は mouseout で閉じない", () => {
	const { dom, ring, popover } = setup();
	dom.dispatch("click", ring("gemini-app"));
	assert.equal(ring("gemini-app").getAttribute("aria-expanded"), "true");
	assert.equal(popover()!.getAttribute("aria-label"), "Gemini");
	dom.dispatch("mouseout", ring("gemini-app"), dom.document.body as FakeNode);
	dom.advance(1000);
	assert.ok(popover());
});

test("T163 固定中のリングをもう一度クリックすると閉じ、別のリングをクリックするとそちらに切り替える", () => {
	const { dom, ring, popover } = setup();
	dom.dispatch("click", ring("gemini-app"));
	dom.dispatch("click", ring("claude-code"));
	assert.equal(popover()!.getAttribute("aria-label"), "Claude");
	assert.equal(ring("gemini-app").getAttribute("aria-expanded"), "false");
	assert.equal(ring("claude-code").getAttribute("aria-expanded"), "true");
	dom.dispatch("click", ring("claude-code"));
	assert.equal(popover(), null);
	assert.equal(ring("claude-code").getAttribute("aria-expanded"), "false");
});

test("T164 リングとポップオーバーの外のクリックで閉じ、aria-expanded を false に戻す", () => {
	const { dom, ring, popover, body } = setup();
	dom.dispatch("click", ring("claude-code"));
	dom.dispatch("click", popover()!.querySelector(".qb-pop-head"));
	assert.ok(popover());
	dom.dispatch("click", body);
	assert.equal(popover(), null);
	assert.equal(ring("claude-code").getAttribute("aria-expanded"), "false");
});

test("T165 focusin で表示し、focusout で閉じる", () => {
	const { dom, ring, popover } = setup();
	dom.dispatch("focusin", ring("gemini-app"));
	assert.equal(popover()!.getAttribute("aria-label"), "Gemini");
	dom.dispatch("focusout", ring("gemini-app"), null);
	dom.advance(150);
	assert.equal(popover(), null);
});

test("T166 ポップオーバーはリングの上 8px で右端を合わせ、画面の左右 8px の内に収める", () => {
	const { dom, ring, popover } = setup();
	ring("claude-code").rect = { top: 760, bottom: 786, left: 1000, right: 1026, width: 26, height: 26 };
	dom.dispatch("mouseover", ring("claude-code"));
	assert.deepEqual([popover()!.style.left, popover()!.style.bottom, popover()!.style.width], ["706px", "48px", "320px"]);
	dom.dispatch("click", ring("gemini-app"));
	ring("gemini-app").rect = { top: 760, bottom: 786, left: 2, right: 28, width: 26, height: 26 };
	dom.dispatch("click", ring("gemini-app"));
	dom.dispatch("click", ring("gemini-app"));
	assert.equal(popover()!.style.left, "8px");
	dom.window.innerWidth = 300;
	dom.dispatch("click", ring("claude-code"));
	assert.equal(popover()!.style.width, "284px");
	assert.equal(popover()!.style.left, "8px");
});

test("T167 どのイベントでも preventDefault と stopPropagation を呼ばず、.extension-widget-trigger のクリックに反応しない", () => {
	const { dom, ring, popover, body } = setup();
	dom.dispatch("mouseover", ring("claude-code"));
	dom.dispatch("click", ring("claude-code"));
	dom.dispatch("click", body.querySelector(".extension-widget-trigger"));
	assert.ok(popover(), "timeline のボタンのクリックでは閉じない");
	dom.dispatch("focusout", ring("claude-code"), null);
	dom.dispatch("click", body);
	assert.ok(dom.events.length >= 5);
	assert.ok(dom.events.every((event) => !event.defaultPrevented && !event.propagationStopped));
	assert.deepEqual(dom.listenerTypes(), ["click", "focusin", "focusout", "mouseout", "mouseover"]);
});

test("T168 30 秒ごとの更新で、開いているポップオーバーの経過と残り時間が進む", () => {
	const { dom, ring, popover } = setup();
	dom.dispatch("click", ring("claude-code"));
	assert.match(popover()!.textContent, /3m ago.*4h 33m/);
	dom.advance(120_000);
	assert.match(popover()!.textContent, /5m ago.*4h 31m/);
});

test("T169 ワイヤ文字列の項目が無い画面では、リングもポップオーバーも足さない", () => {
	const { dom, body } = setup(SUMMARY);
	dom.advance(60_000);
	assert.equal(body.querySelector(".pi-quota-bar"), null);
	assert.equal(dom.document.querySelector("#pi-quota-bar-popover"), null);
	assert.equal(dom.document.querySelector("#pi-quota-bar-style"), null);
});

test("T170 buildBarScript の文字列を、window・document だけを与えた node:vm で実行できる", () => {
	const dom = new FakeDom(NOW_SEC * 1000);
	const item = dom.addStatusItem(WIRE);
	vm.runInNewContext(buildBarScript(), { window: dom.window, document: dom.document });
	assert.equal(dom.warnings.length, 0, String(dom.warnings));
	assert.equal(item.querySelectorAll(".pi-quota-bar [data-qb-provider]").length, 2);
	assert.doesNotMatch(buildBarScript(), /\bimport\b|\brequire\(|process\.|globalThis/);
});

test("T171 buildBarScript の文字列は、取り付けの途中の例外を外へ投げず、console.warn を 1 回呼ぶ", () => {
	const warnings: unknown[][] = [];
	const window = { console: { warn: (...values: unknown[]) => warnings.push(values) } };
	assert.doesNotThrow(() => vm.runInNewContext(buildBarScript(), { window }));
	assert.equal(warnings.length, 1);
	assert.equal(warnings[0]![0], "[pi-quota-bar]");
});

test("T172 buildBarScript の文字列は呼ぶたびに同じで、ホームのパス・設定の値・目印の文字列を含まない", () => {
	const script = buildBarScript();
	assert.equal(buildBarScript(), script);
	assert.ok(!script.includes(homedir()));
	assert.doesNotMatch(script, /pi-quota-bar:(start|end)|refreshIntervalSec|staleAfterSec|antigravity\.command/);
});
