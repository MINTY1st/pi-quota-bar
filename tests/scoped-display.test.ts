import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { FakeDom } from "./support/fake-dom.ts";
import { buildWire, toBarModel } from "../src/view/wire.ts";
import { renderReport, summaryLine } from "../src/view/summary.ts";
import { buildDetailsTable } from "../src/view/details.ts";
import { configWith } from "./support/fixtures.ts";
import { SETTINGS, barHtml, buildBarScript, parseDetailsTable, parseWire, popoverHtml, ringOf, visibleWindows, windowLabel } from "../src/pi-web/bar.ts";
import { estimate, names, now, snapshot, valid, weekly } from "./support/scoped.ts";

test("T344 表示名は両言語で推定を明記し、通常の週枠と範囲名はそのままにする", () => {
	assert.equal(windowLabel(estimate, "ja"), valid.display.labelJa);
	assert.equal(windowLabel({ ...estimate, scope: "ignored" }, "en"), valid.display.labelEn);
	assert.equal(windowLabel(weekly, "ja"), "週");
	assert.equal(windowLabel({ ...weekly, scope: "Fable" }, "en"), "Fable Week");
});

const low = { ...estimate, remainingPercent: 1 };
const config = configWith();
const state = snapshot([weekly, estimate]);
const model = toBarModel(state, config, names);
const claude = model.providers[0];

test("T345 推定が最小・先頭でもリングの値や色は変わらず、推定しかなければ値なしにする", () => {
	for (const ring of ["lowest", "first"] as const) {
		const options = configWith({ ring });
		const combined = toBarModel(snapshot([low, weekly]), options, names);
		assert.deepEqual(ringOf(combined.providers[0], combined, now), { percent: 46, level: "ok", stale: false });
		const only = toBarModel(snapshot([estimate]), options, names);
		assert.deepEqual(ringOf(only.providers[0], only, now), { percent: null, level: "none", stale: false });
	}
});

test("T346 欠測・リセット・取得失敗・未取得・期限切れで推定だけを隠す", () => {
	const { staleSec } = model;
	const [normal, scoped] = claude.windows;
	assert.deepEqual(visibleWindows(claude, staleSec, now + staleSec * 1000), claude.windows);
	assert.deepEqual(visibleWindows(claude, staleSec, now + staleSec * 1000 + 1), [normal]);
	for (const fields of [{ fetchedAtSec: null }, { status: "pending" }, { status: "error" }]) {
		assert.deepEqual(visibleWindows({ ...claude, ...fields }, staleSec, now), [normal]);
	}
	for (const fields of [{ percent: null }, { resetSec: now / 1000 }]) {
		const windows = [{ ...normal, ...fields }, { ...scoped, ...fields }];
		assert.deepEqual(visibleWindows({ ...claude, windows }, staleSec, now), [windows[0]]);
	}
});

test("T347 推定は 1 行の要約を変えない", () => {
	for (const ring of ["first", "lowest"] as const) {
		const options = configWith({ ring });
		assert.equal(summaryLine(snapshot([low, weekly]), options, names, now), summaryLine(snapshot([weekly]), options, names, now));
	}
});

function report(locale: "ja" | "en", data = state, at = now) {
	return renderReport({ snapshot: data, names, config: configWith({ locale }), unavailable: new Map(), notes: [], now: at });
}

test("T348 /quota は両言語で推定の残量と残り時間を示し、隠しても後続の無効表示を保つ", () => {
	assert.match(report("ja"), /Fable週（推定） +58% +リセットまで 4日23時間/);
	assert.match(report("en"), /Fable week \(estimate\) +58% +resets in 4d 23h/);
	const data = snapshot([weekly, { ...estimate, resetsAt: now }, { ...weekly, kind: "mo", active: false }]);
	const text = report("ja", data);
	assert.doesNotMatch(text, /Fable/);
	assert.match(text, /月 +— +無効/);
});

test("T349 /quota は取得時刻が古くなったら通常の枠だけを残す", () => {
	const text = report("en", state, now + config.staleAfterSec * 1000 + 1);
	assert.doesNotMatch(text, /Fable/);
	assert.match(text, /Week +46%/);
});

function details(locale: "ja" | "en", data = state, at = now) {
	const output = buildDetailsTable(data, configWith({ locale }), names, at);
	assert.ok(output);
	return output;
}

test("T350 内訳表は同じ要約のまま推定の残量とリセット UTC を正確に出す", () => {
	for (const locale of ["ja", "en"] as const) {
		const label = locale === "ja" ? valid.display.labelJa : valid.display.labelEn;
		const { lines } = details(locale);
		assert.equal(lines[0], details(locale, snapshot([weekly])).lines[0]);
		assert.equal(lines.at(-1), `  ${label} | 58% | ${valid.display.resetUtc}`);
	}
});

test("T351 内訳表は欠測・リセット・期限切れの推定を行ごと除く", () => {
	const expected = details("en", snapshot([weekly]));
	for (const change of [{ remainingPercent: null }, { resetsAt: now }]) {
		assert.deepEqual(details("en", snapshot([weekly, { ...estimate, ...change }])), expected);
	}
	assert.deepEqual(details("en", state, now + config.staleAfterSec * 1000 + 1), expected);
});

test("T352 埋め込みスクリプトが内訳表からリングと Claude の推定行を表示する", () => {
	const script = buildBarScript();
	assert.match(script, /var countsForRing = /);
	assert.match(script, /var visibleWindows = /);
	const dom = new FakeDom(now);
	const shelf = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
	const output = details("en");
	shelf.setStatus("command:/quota", output.summary);
	shelf.setWidget(output.key, output.lines);
	vm.runInNewContext(script, { window: dom.window, document: dom.document });
	dom.advance(60);
	const ring = shelf.shelf.querySelector('.pi-quota-bar [data-qb-provider="claude-code"]');
	assert.ok(ring);
	assert.equal(ring.getAttribute("aria-label"), "Claude: 46% left");
	dom.dispatch("mouseover", ring);
	assert.match(dom.document.querySelector("#pi-quota-bar-popover")?.textContent ?? "", /Fable week \(estimate\)58%/);
});

test("T353 推定が最小でも内訳表を受け入れ、推定を選んだ要約は拒否する", () => {
	for (const locale of ["ja", "en"] as const) {
		const data = snapshot([{ ...weekly, resetsAt: estimate.resetsAt }, low]);
		const { lines, key, summary } = details(locale, data);
		const parsed = parseDetailsTable(lines, summary, key);
		assert.deepEqual(parsed, toBarModel(data, configWith({ locale }), names));
		const wrong = summary.replace("46%", "1%");
		assert.equal(parseDetailsTable([wrong, ...lines.slice(1)], wrong, key), undefined);
	}
});

test("T354 推定の表示名は範囲名・部分一致・別言語・余白を拒否する", () => {
	for (const locale of ["ja", "en"] as const) {
		const { lines, summary, key } = details(locale);
		const label = locale === "ja" ? valid.display.labelJa : valid.display.labelEn;
		const other = locale === "ja" ? valid.display.labelEn : valid.display.labelJa;
		for (const changed of [label + " [Fable]", label.slice(0, -1), other, " " + label, label + " "]) {
			assert.equal(parseDetailsTable(lines.map((line) => line.replace(label, changed)), summary, key), undefined, changed);
		}
	}
});

test("T355 従来の表と qb1 は通常の週枠として同じモデルに戻る", () => {
	const plain = snapshot([weekly]);
	const { lines, key, summary } = details("en", plain);
	const legacy = "qb1 lang=en ring=lowest stale=1800 | claude-code n=Claude s=ok t=4070900030 wk=46@4071513600";
	const expected = toBarModel(plain, config, names);
	assert.deepEqual(parseDetailsTable(lines, summary, key), expected);
	assert.deepEqual(parseWire(legacy), expected);
});

test("T356 パネルは推定の名前をエスケープし、残量・棒・リセットまでの時間を示し、期限後は行を消す", () => {
	const html = popoverHtml(claude, model, now);
	assert.match(html, /Fable week \(estimate\)<\/span>.*58%.*width:58%.*4d 23h/);
	assert.doesNotMatch(popoverHtml(claude, model, now + model.staleSec * 1000 + 1), /Fable/);
	const expired = { ...claude, windows: [{ ...claude.windows[1], resetSec: now / 1000 }] };
	assert.doesNotMatch(popoverHtml(expired, model, now), /Fable/);
	const original = SETTINGS.messages.en.estimate;
	try {
		SETTINGS.messages.en.estimate = "<estimate&>";
		assert.match(popoverHtml(claude, model, now), /&lt;estimate&amp;&gt;/);
	} finally {
		SETTINGS.messages.en.estimate = original;
	}
});

test("T357 推定があっても 4 つのリングの弧・色・読み上げ文は変わらない", () => {
	const others = ["gemini-app", "antigravity", "openai-codex"].map((id) => ({ ...claude, id, name: id, windows: [claude.windows[0]] }));
	const before = { ...claude, windows: [claude.windows[0]] };
	const after = { ...claude, windows: [...before.windows, { ...claude.windows[1], percent: 0 }] };
	const html = barHtml({ ...model, providers: [before, ...others] }, now);
	assert.equal(html.match(/stroke-dasharray=/g)?.length, 4);
	assert.equal(barHtml({ ...model, providers: [after, ...others] }, now), html);
});

test("T358 旧形式の qb1 に推定を書かず、wke の語があっても読み飛ばす", () => {
	const plain = buildWire(snapshot([weekly]), config, names)!;
	assert.equal(buildWire(state, config, names), plain);
	assert.deepEqual(parseWire(plain + " wke=58@4071332000"), parseWire(plain));
});
