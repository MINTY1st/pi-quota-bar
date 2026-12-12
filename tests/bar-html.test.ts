import { test } from "node:test";
import assert from "node:assert/strict";
import { barHtml, popoverHtml, ringOf, ringSvg, SETTINGS } from "../src/pi-web/bar.ts";
import type { BarModel, BarProvider, BarWindow } from "../src/pi-web/bar.ts";

const NOW_SEC = 1_765_430_000;
const NOW = NOW_SEC * 1000;
const win = (kind: string, percent: number | null, resetSec: number | null = NOW_SEC + 16_380, scope?: string): BarWindow => ({ kind, scope, percent, resetSec });
const provider = (overrides: Partial<BarProvider> = {}): BarProvider => ({
	id: "claude-code",
	name: "Claude",
	status: "ok",
	fetchedAtSec: NOW_SEC - 180,
	errorCode: null,
	windows: [win("5h", 95), win("wk", 46, NOW_SEC + 3 * 86400 + 7 * 3600 + 120), win("wk", 72, NOW_SEC + 3 * 86400 + 7 * 3600 + 120, "Fable")],
	...overrides,
});
const model = (overrides: Partial<BarModel> = {}): BarModel => ({ lang: "en", ring: "lowest", staleSec: 1800, providers: [provider()], ...overrides });

test("T131 ringOf の lowest は、有効な枠の最小の残量を採る", () => {
	assert.equal(ringOf(provider(), model(), NOW).percent, 46);
});

test("T132 ringOf の first は、最初の有効な枠を採る", () => {
	assert.equal(ringOf(provider(), model({ ring: "first" }), NOW).percent, 95);
	assert.equal(ringOf(provider({ windows: [win("5h", null), win("wk", 30)] }), model({ ring: "first" }), NOW).percent, 30);
});

test("T133 ringOf は、切り替わりの時刻を過ぎた枠と、残量が null の枠を候補から外す", () => {
	const windows = [win("5h", 3, NOW_SEC - 1), win("wk", null), win("wk", 40, null)];
	assert.equal(ringOf(provider({ windows }), model(), NOW).percent, 40);
	assert.equal(ringOf(provider({ windows: [win("5h", 3, NOW_SEC)] }), model(), NOW).percent, null, "ちょうどの時刻は過ぎたものとする");
});

test("T134 ringOf は、候補が無ければ percent: null・level: none を返す", () => {
	const ring = ringOf(provider({ windows: [] }), model(), NOW);
	assert.equal(ring.percent, null);
	assert.equal(ring.level, "none");
});

test("T135 ringOf の段階は 10 が crit、11 と 25 が warn、26 が ok である", () => {
	const levelOf = (percent: number) => ringOf(provider({ windows: [win("5h", percent)] }), model(), NOW).level;
	assert.deepEqual([0, 10, 11, 25, 26, 100].map(levelOf), ["crit", "crit", "warn", "warn", "ok", "ok"]);
});

test("T136 ringOf の stale は、古さの秒をちょうど過ぎるまで偽、過ぎたら真で、pending・error・時刻なしは真である", () => {
	const staleOf = (overrides: Partial<BarProvider>, now = NOW) => ringOf(provider(overrides), model(), now).stale;
	assert.equal(staleOf({ fetchedAtSec: NOW_SEC - 1800 }), false);
	assert.equal(staleOf({ fetchedAtSec: NOW_SEC - 1800 }, NOW + 1), true);
	assert.equal(staleOf({ status: "pending" }), true);
	assert.equal(staleOf({ status: "error" }), true);
	assert.equal(staleOf({ fetchedAtSec: null }), true);
});

test("T137 ringSvg の弧の stroke-dasharray は、残量 46 で 34.68 75.40、100 で 75.40 75.40 である", () => {
	assert.match(ringSvg(provider(), { percent: 46, level: "ok", stale: false }), /class="qb-arc"[^>]*stroke-dasharray="34\.68 75\.40"/);
	assert.match(ringSvg(provider(), { percent: 100, level: "ok", stale: false }), /stroke-dasharray="75\.40 75\.40"/);
});

test("T138 ringSvg は、残量が null か 0 のとき弧の要素を出さず、軌道だけを出す", () => {
	for (const percent of [null, 0]) {
		const svg = ringSvg(provider(), { percent, level: percent === null ? "none" : "crit", stale: false });
		assert.doesNotMatch(svg, /qb-arc/);
		assert.match(svg, /class="qb-track"/);
	}
});

test("T139 ringSvg は、知っている id にそのアイコンを、知らない id に generic のアイコンを使う", () => {
	const ring = { percent: 50, level: "ok" as const, stale: false };
	for (const id of ["claude-code", "gemini-app", "antigravity"]) assert.match(ringSvg(provider({ id }), ring), new RegExp(`data-qb-icon="${id}"`));
	assert.match(ringSvg(provider({ id: "codex" }), ring), /data-qb-icon="generic"/);
});

test("T140 T300 アイコンの表は 5 つで、どのパスも数字と SVG のパスの命令だけから成り、外部の参照を含まない", () => {
	assert.deepEqual(Object.keys(SETTINGS.icons).sort(), ["antigravity", "claude-code", "gemini-app", "generic", "openai-codex"]);
	for (const [key, icon] of Object.entries(SETTINGS.icons)) {
		assert.ok(icon.paths.length > 0, key);
		for (const path of icon.paths) assert.match(path, /^[MLHVACZmlhvacz0-9 .,-]+$/, `${key}: ${path}`);
		assert.match(icon.color, /^var\(--[a-z-]+, #[0-9a-f]{6}\)$/);
	}
	const svg = Object.keys(SETTINGS.icons).map((id) => ringSvg(provider({ id }), { percent: 50, level: "ok", stale: false })).join("");
	assert.doesNotMatch(svg, /<image|<use|href|url\(|https?:/i);
});

test("T141 T142 barHtml はプロバイダの順にボタンを並べ、状態の属性を付け、外側は title=\"\" を持つ", () => {
	const html = barHtml(model({ providers: [provider(), provider({ id: "gemini-app", name: "Gemini", status: "pending", windows: [] })] }), NOW);
	assert.match(html, /^<span class="qb-pill" title="">/);
	const buttons = [...html.matchAll(/<button ([^>]*)>/g)].map((match) => match[1]!);
	assert.equal(buttons.length, 2);
	assert.match(buttons[0]!, /type="button" class="qb-ring" data-qb-provider="claude-code" data-qb-level="ok" data-qb-stale="0" aria-label="Claude: 46% left" aria-expanded="false"/);
	assert.match(buttons[1]!, /data-qb-provider="gemini-app" data-qb-level="none" data-qb-stale="1" aria-label="Gemini: no data" aria-expanded="false"/);
});

test("T143 barHtml の aria-label は en・ja・値なしで決まった形になる", () => {
	assert.match(barHtml(model({ lang: "ja" }), NOW), /aria-label="Claude: 残り 46%"/);
	assert.match(barHtml(model({ lang: "ja", providers: [provider({ windows: [] })] }), NOW), /aria-label="Claude: データなし"/);
});

const rows = (html: string) => [...html.matchAll(/<div class="qb-row"[\s\S]*?<\/span><\/div>/g)].map((match) => match[0]);

test("T144 popoverHtml の見出しに、プロバイダ名と経過を出す", () => {
	const html = popoverHtml(provider(), model({ lang: "ja" }), NOW);
	assert.match(html, /<span class="qb-pop-title">[\s\S]*Claude<\/span>/);
	assert.match(html, /<span class="qb-pop-age">3分前<\/span>/);
});

test("T145 popoverHtml は枠ごとに名前・残量・横棒の幅・残り時間を出す", () => {
	const [first, second, third] = rows(popoverHtml(provider(), model({ lang: "ja" }), NOW));
	assert.match(first!, /data-qb-state="ok"/);
	assert.match(first!, /<span class="qb-label">5時間<\/span><span class="qb-pct">95%<\/span><span class="qb-meter"><span class="qb-fill" style="width:95%"><\/span><\/span><span class="qb-reset">4時間33分<\/span>/);
	assert.match(second!, /週[\s\S]*46%[\s\S]*width:46%[\s\S]*3日7時間/);
	assert.match(third!, /Fable 週/);
});

test("T146 popoverHtml は切り替わりの時刻を過ぎた枠を reset にする", () => {
	const past = provider({ windows: [win("5h", 30, NOW_SEC - 60)] });
	assert.match(rows(popoverHtml(past, model(), NOW))[0]!, /data-qb-state="reset"[\s\S]*<span class="qb-reset">reset<\/span>/);
	assert.match(rows(popoverHtml(past, model({ lang: "ja" }), NOW))[0]!, /リセット済み/);
});

test("T147 popoverHtml は残量が null の枠を none にし、残量を —、横棒を空にする", () => {
	const row = rows(popoverHtml(provider({ windows: [win("5h", null)] }), model(), NOW))[0]!;
	assert.match(row, /data-qb-state="none"/);
	assert.match(row, /<span class="qb-pct">—<\/span><span class="qb-meter"><\/span>/);
	assert.match(row, /<span class="qb-reset">4h 33m<\/span>/);
});

test("T148 popoverHtml は時刻の無い枠の右端を — にする", () => {
	assert.match(rows(popoverHtml(provider({ windows: [win("5h", 50, null)] }), model(), NOW))[0]!, /<span class="qb-reset">—<\/span>/);
	assert.match(rows(popoverHtml(provider({ windows: [win("5h", null, null)] }), model(), NOW))[0]!, /<span class="qb-reset">—<\/span>/);
});

test("T149 popoverHtml は pending・error・枠なしの ok で注記を出し、error の注記にコードを含める", () => {
	const note = (overrides: Partial<BarProvider>, lang: "en" | "ja" = "en") => /<div class="qb-pop-note">([^<]*)<\/div>/.exec(popoverHtml(provider(overrides), model({ lang }), NOW))?.[1];
	assert.equal(note({ status: "pending", windows: [] }), "No data yet. It appears after the next response.");
	assert.equal(note({ status: "pending", windows: [] }, "ja"), "まだデータがありません。次の応答の後に表示されます");
	assert.equal(note({ status: "error", errorCode: "AGY_TIMEOUT" }), "Could not refresh (AGY_TIMEOUT).");
	assert.equal(note({ status: "error", errorCode: "AGY_TIMEOUT" }, "ja"), "更新できませんでした（AGY_TIMEOUT）");
	assert.equal(note({ windows: [] }), "No limits reported.");
	assert.equal(note({ windows: [] }, "ja"), "上限の情報がありません");
	assert.equal(note({}), undefined);
});

test("T150 popoverHtml は時刻の無いプロバイダの経過を空にする", () => {
	assert.match(popoverHtml(provider({ fetchedAtSec: null }), model(), NOW), /<span class="qb-pop-age"><\/span>/);
});

test("T151 barHtml と popoverHtml は、parseWire を通さない危険な値も生の HTML にしない", () => {
	const evil = '<img src=x onerror=1>"';
	const hostile = provider({ id: evil, name: evil, errorCode: evil, status: "error", windows: [{ kind: evil, scope: evil, percent: 50, resetSec: null }] });
	for (const html of [barHtml(model({ providers: [hostile] }), NOW), popoverHtml(hostile, model(), NOW)]) {
		assert.doesNotMatch(html, /<img/);
		assert.ok(!html.includes('1>"'), "属性の外に出る引用符");
		for (const attribute of html.matchAll(/\s[a-z-]+="([^"]*)"/g)) assert.doesNotMatch(attribute[1]!, /[<>]/);
	}
});

test("T152 popoverHtml の style に入るのは width:<0〜100 の整数>% だけである", () => {
	const hostile = provider({ windows: [win("5h", 150), win("wk", "1;background:url(x)" as unknown as number), win("d", 33.7)] });
	const html = popoverHtml(hostile, model(), NOW);
	const styles = [...html.matchAll(/style="([^"]*)"/g)].map((match) => match[1]!);
	for (const style of styles) assert.match(style, /^width:(100|[1-9]?[0-9])%$/);
	assert.ok(!html.includes("url(x)"));
	assert.ok(!html.includes("150"));
});
