// Pi Web 0.22 以降、拡張がカスタムフッター（ctx.ui.setFooter）を持つと、ステータスはキーが command:/… のボタンだけが
// 棚に残る（components/ExtensionStatusBar.tsx の buildExtensionStatusCells）。そのボタンのワイヤ文字列もリングにする
import { test } from "node:test";
import assert from "node:assert/strict";
import { installBar, scan, SETTINGS } from "../src/pi-web/bar.ts";
import type { BarView } from "../src/pi-web/bar.ts";
import { FakeDom } from "./support/fake-dom.ts";
import type { FakeNode } from "./support/fake-dom.ts";

const NOW_SEC = 1_765_430_000;
const WIRE = `qb1 lang=en ring=lowest stale=1800 | claude-code n=Claude s=ok t=${NOW_SEC - 180} 5h=95@${NOW_SEC + 16_380} wk=46@${NOW_SEC + 300_000} | gemini-app n=Gemini s=ok t=${NOW_SEC - 60} 5h=80@${NOW_SEC + 9000}`;
const SUMMARY = "Quota: Claude 46% · Gemini 80%";

function setQuotaCommandLabel(item: FakeNode, label: string): void {
	const collapsed = label.trim().replace(/[\t\r\n ]+/g, " ");
	item.setAttribute("title", `${collapsed} · /quota`);
	item.setAttribute("aria-label", `${collapsed} (/quota)`);
	item.textContent = collapsed;
}

function setup(label = WIRE) {
	const dom = new FakeDom(NOW_SEC * 1000);
	const other = dom.addStatusItem("git: main");
	const item = dom.addCommandItem(label);
	const after = dom.addCommandItem("Build", "/build");
	const state = installBar(dom.window as unknown as BarView);
	const body = dom.document.body as FakeNode;
	const ring = (id: string) => body.querySelector(`.pi-quota-bar [data-qb-provider="${id}"]`)!;
	const popover = () => dom.document.querySelector("#pi-quota-bar-popover");
	const rescan = () => scan(dom.window as unknown as BarView, state);
	return { dom, item, other, after, state, body, ring, popover, rescan };
}

test("T273 ワイヤ文字列のコマンドのボタンは、属性を付け、すぐ後ろの兄弟に span.pi-quota-bar を置き、ボタンの中には足さない", () => {
	const { item, after } = setup();
	assert.equal(item.getAttribute("data-pi-quota-bar"), "1");
	assert.equal(item.children.length, 0, "ボタンの中（React の文字のノード）には手を付けない");
	assert.equal(item.textContent, WIRE);
	const bar = item.nextElementSibling!;
	assert.equal(bar.className, "pi-quota-bar");
	assert.equal(bar.getAttribute("data-qb-beside"), "1");
	assert.equal(bar.querySelectorAll("[data-qb-provider]").length, 2);
	assert.equal(bar.nextElementSibling, after);
});

test("T274 ワイヤ文字列でないコマンドのボタンと、その後ろには手を付けない", () => {
	const { after } = setup();
	assert.equal(after.hasAttribute("data-pi-quota-bar"), false);
	assert.equal(after.nextElementSibling, null);
});

test("T275 同じ内容で scan を 2 回呼んでも、兄弟の span は 1 つのままで、innerHTML を書き直さない", () => {
	const { item, rescan, body } = setup();
	const bar = item.nextElementSibling!;
	const before = bar.innerHTMLWrites;
	rescan();
	assert.equal(body.querySelectorAll(".pi-quota-bar").length, 1);
	assert.equal(bar.innerHTMLWrites, before);
});

test("T276 ボタンの文字列が変わるとリングを描き直し、ワイヤ文字列でなくなると属性と兄弟の span を除く", () => {
	const { item, rescan, ring, body } = setup();
	setQuotaCommandLabel(item, WIRE.replace("wk=46", "wk=5"));
	rescan();
	assert.equal(ring("claude-code").getAttribute("data-qb-level"), "crit");
	setQuotaCommandLabel(item, SUMMARY);
	rescan();
	assert.equal(item.hasAttribute("data-pi-quota-bar"), false);
	assert.equal(body.querySelector(".pi-quota-bar"), null);
});

test("T277 React がボタンを外した後の scan は、取り残された兄弟の span を除く", () => {
	const { item, rescan, body } = setup();
	item.remove();
	rescan();
	assert.equal(body.querySelector(".pi-quota-bar"), null);
});

test("T278 兄弟の span のリングも、mouseover で開き、クリックで固定し、外のクリックで閉じる（伝播は止めない）", () => {
	const { dom, ring, popover, body } = setup();
	dom.dispatch("mouseover", ring("claude-code"));
	assert.equal(popover()!.getAttribute("aria-label"), "Claude");
	dom.dispatch("click", ring("gemini-app"));
	dom.dispatch("mouseout", ring("gemini-app"), body);
	dom.advance(500);
	assert.equal(popover()!.getAttribute("aria-label"), "Gemini");
	dom.dispatch("click", body);
	assert.equal(popover(), null);
	assert.ok(dom.events.every((event) => !event.defaultPrevented && !event.propagationStopped));
});

test("T279 印の付いたコマンドのボタンを隠し、兄弟の span を項目と同じ並びで見せる規則がある", () => {
	const hide = SETTINGS.css.find((line) => line.startsWith(".extension-status-item.extension-status-command[data-pi-quota-bar] "));
	assert.ok(hide, "ボタンを隠す規則が無い");
	assert.match(hide, /display: none !important/);
	const beside = SETTINGS.css.find((line) => line.startsWith(".pi-quota-bar[data-qb-beside] "));
	assert.ok(beside, "兄弟の span の規則が無い");
	assert.match(beside, /display: inline-flex/);
});

test("T280 危ない文字列のボタンには手を付けず、HTML として書かない", () => {
	for (const hostile of ['<img src=x onerror=alert(1)>', "qb1 <script>alert(1)</script>"]) {
		const { item, dom } = setup(hostile);
		assert.equal(item.hasAttribute("data-pi-quota-bar"), false);
		assert.equal(item.nextElementSibling?.className, "extension-status-item extension-status-command");
		assert.ok(!dom.htmlLog.some((html) => /<img|<script|onerror/i.test(html)));
	}
});
