import { test } from "node:test";
import assert from "node:assert/strict";
import { escapeHtml, formatAgo, formatRemaining, windowLabel } from "../src/pi-web/bar.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

test("T123 formatAgo は秒・分・時間・日で切り捨てて表す", () => {
	assert.equal(formatAgo(59 * SECOND, "en"), "just now");
	assert.equal(formatAgo(60 * SECOND, "en"), "1m ago");
	assert.equal(formatAgo(HOUR - SECOND, "en"), "59m ago");
	assert.equal(formatAgo(HOUR, "en"), "1h ago");
	assert.equal(formatAgo(DAY - SECOND, "en"), "23h ago");
	assert.equal(formatAgo(DAY, "en"), "1d ago");
});

test("T124 formatAgo の ja は たった今・分前・時間前・日前 にする", () => {
	assert.equal(formatAgo(10 * SECOND, "ja"), "たった今");
	assert.equal(formatAgo(3 * MINUTE, "ja"), "3分前");
	assert.equal(formatAgo(2 * HOUR, "ja"), "2時間前");
	assert.equal(formatAgo(DAY, "ja"), "1日前");
});

test("T125 formatAgo は負の値（時計のずれ）を just now にする", () => {
	assert.equal(formatAgo(-5 * MINUTE, "en"), "just now");
	assert.equal(formatAgo(-1, "ja"), "たった今");
});

test("T126 formatRemaining は 2 つの単位で切り捨てて表し、2 つ目が 0 でも省かない", () => {
	assert.equal(formatRemaining(59 * SECOND, "en"), "<1m");
	assert.equal(formatRemaining(33 * MINUTE, "en"), "33m");
	assert.equal(formatRemaining(4 * HOUR + 33 * MINUTE + 59 * SECOND, "en"), "4h 33m");
	assert.equal(formatRemaining(4 * HOUR, "en"), "4h 0m");
	assert.equal(formatRemaining(3 * DAY + 7 * HOUR + 59 * MINUTE, "en"), "3d 7h");
	assert.equal(formatRemaining(-1, "en"), "<1m");
});

test("T127 formatRemaining の ja は 1分未満・分・時間分・日時間 にする", () => {
	assert.equal(formatRemaining(30 * SECOND, "ja"), "1分未満");
	assert.equal(formatRemaining(33 * MINUTE, "ja"), "33分");
	assert.equal(formatRemaining(4 * HOUR + 33 * MINUTE, "ja"), "4時間33分");
	assert.equal(formatRemaining(3 * DAY + 7 * HOUR, "ja"), "3日7時間");
});

const label = (kind: string, scope: string | undefined, lang: string) => windowLabel({ kind, scope }, lang);

test("T128 windowLabel は 5h・wk を en で 5h・Week、ja で 5時間・週 にする", () => {
	assert.deepEqual(["5h", "d", "wk", "mo"].map((kind) => label(kind, undefined, "en")), ["5h", "Day", "Week", "Month"]);
	assert.deepEqual(["5h", "d", "wk", "mo"].map((kind) => label(kind, undefined, "ja")), ["5時間", "日", "週", "月"]);
});

test("T129 windowLabel は scope つきを Fable Week・Fable 週 にし、x は scope だけ、無ければ Other・その他", () => {
	assert.equal(label("wk", "Fable", "en"), "Fable Week");
	assert.equal(label("wk", "Fable", "ja"), "Fable 週");
	assert.equal(label("x", "monthly-total", "en"), "monthly-total");
	assert.equal(label("x", undefined, "en"), "Other");
	assert.equal(label("x", undefined, "ja"), "その他");
});

test("T130 escapeHtml は & < > \" ' を実体参照にする", () => {
	assert.equal(escapeHtml(`<a href="x">Tom & 'Jerry'</a>`), "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;");
	assert.equal(escapeHtml("plain 46%"), "plain 46%");
});
