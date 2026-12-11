import { test } from "node:test";
import assert from "node:assert/strict";
import { buildWire } from "../src/view/wire.ts";
import { parseWire } from "../src/pi-web/bar.ts";
import { configWith } from "./support/fixtures.ts";
import type { ProviderState, QuotaWindow, Snapshot } from "../src/core/model.ts";

const NAMES = { "claude-code": "Claude", "gemini-app": "Gemini", antigravity: "Antigravity" };
const sec = (value: number) => value * 1000;
const win = (kind: QuotaWindow["kind"], scope: string | undefined, remainingPercent: number | null, resetsAt: number | null, active = true): QuotaWindow => ({ kind, scope, remainingPercent, resetsAt, active });
const ok = (fetchedAt: number, windows: QuotaWindow[]): ProviderState => ({ status: "ok", fetchedAt, attemptAt: null, failures: 0, errorCode: null, windows });

const SNAPSHOT: Snapshot = {
	v: 1,
	providers: {
		"claude-code": ok(sec(1765430000), [win("5h", undefined, 95, sec(1765446380)), win("wk", undefined, 46, sec(1765712000)), win("wk", "Fable", 72, sec(1765712000))]),
		"gemini-app": ok(sec(1765430100), [win("5h", undefined, 80, sec(1765440000)), win("wk", undefined, 60, sec(1765900000))]),
		antigravity: { status: "error", fetchedAt: sec(1765429000), attemptAt: sec(1765429500), failures: 1, errorCode: "AGY_TIMEOUT", windows: [win("5h", "Gemini", 100, null, false), win("wk", "Gemini", 0, sec(1765580399)), win("5h", "Claude/GPT", 100, null), win("wk", "Claude/GPT", 23.36, sec(1765590910))] },
	},
};
const CONFIG = configWith({ locale: "ja" });
const EXPECTED = "qb1 lang=ja ring=lowest stale=1800 | claude-code n=Claude s=ok t=1765430000 5h=95@1765446380 wk=46@1765712000 wk:Fable=72@1765712000 | gemini-app n=Gemini s=ok t=1765430100 5h=80@1765440000 wk=60@1765900000 | antigravity n=Antigravity s=error e=AGY_TIMEOUT t=1765429000 5h:Gemini=- wk:Gemini=0@1765580399 5h:Claude/GPT=100 wk:Claude/GPT=23@1765590910";

test("T106 3 プロバイダのスナップショットを、設計の例と同じ形の 1 行にする", () => {
	assert.equal(buildWire(SNAPSHOT, CONFIG, NAMES), EXPECTED);
});

test("T107 作った文字列を parseWire で読むと、元と一致する", () => {
	const model = parseWire(buildWire(SNAPSHOT, CONFIG, NAMES)!);
	assert.ok(model);
	assert.equal(model.lang, "ja");
	assert.equal(model.ring, "lowest");
	assert.equal(model.staleSec, 1800);
	assert.deepEqual(model.providers.map((provider) => [provider.id, provider.name, provider.status, provider.fetchedAtSec, provider.errorCode]), [
		["claude-code", "Claude", "ok", 1765430000, null],
		["gemini-app", "Gemini", "ok", 1765430100, null],
		["antigravity", "Antigravity", "error", 1765429000, "AGY_TIMEOUT"],
	]);
	assert.deepEqual(model.providers[0]!.windows, [
		{ kind: "5h", scope: undefined, percent: 95, resetSec: 1765446380 },
		{ kind: "wk", scope: undefined, percent: 46, resetSec: 1765712000 },
		{ kind: "wk", scope: "Fable", percent: 72, resetSec: 1765712000 },
	]);
	assert.deepEqual(model.providers[2]!.windows[0], { kind: "5h", scope: "Gemini", percent: null, resetSec: null });
});

const single = (remainingPercent: number | null, active = true, resetsAt: number | null = null) => buildWire({ v: 1, providers: { "claude-code": ok(sec(1), [win("5h", undefined, remainingPercent, resetsAt, active)]) } }, configWith(), NAMES)!;

test("T108 残量 0.4 を 1 に、99.6 を 100 に、0 を 0 にする", () => {
	assert.match(single(0.4), / 5h=1$/);
	assert.match(single(99.6), / 5h=100$/);
	assert.match(single(0), / 5h=0$/);
	assert.match(single(45.5), / 5h=46$/);
});

test("T109 残量が null の枠と active: false の枠を - にする", () => {
	assert.match(single(null), / 5h=-$/);
	assert.match(single(80, false), / 5h=-$/);
});

test("T110 resetsAt が null の枠に @ を付けない", () => {
	assert.doesNotMatch(single(50), /@/);
	assert.match(single(50, true, 1_765_446_380_500), / 5h=50@1765446380$/);
});

test("T111 error のプロバイダに s=error と e=<コード> を付け、残っている枠も出す", () => {
	const text = buildWire(SNAPSHOT, CONFIG, NAMES)!;
	assert.match(text, /\| antigravity n=Antigravity s=error e=AGY_TIMEOUT t=1765429000 5h:Gemini=- /);
});

test("T112 表示するプロバイダが 0 個なら undefined を返す", () => {
	assert.equal(buildWire({ v: 1, providers: {} }, configWith(), NAMES), undefined);
	assert.equal(buildWire(SNAPSHOT, configWith({ providers: [] }), NAMES), undefined);
});

test("T113 作った文字列は 2000 文字以内で、規定の文字だけから成り、空白が連続しない", () => {
	const many: Snapshot = { v: 1, providers: {} };
	for (let index = 0; index < 8; index += 1) many.providers[`provider-${index}`] = ok(sec(1765430000), Array.from({ length: 8 }, (_, slot) => win("x", `scope-name-${slot}-abcdefghijk`, 50, sec(1765446380))));
	const config = configWith({ providers: Object.keys(many.providers) });
	for (const text of [buildWire(SNAPSHOT, CONFIG, NAMES)!, buildWire(many, config, {})!]) {
		assert.ok(text.length <= 2000, String(text.length));
		assert.match(text, /^[A-Za-z0-9 ._:/@=|-]+$/);
		assert.doesNotMatch(text, / {2}/);
		assert.ok(parseWire(text));
	}
	assert.ok(buildWire(SNAPSHOT, CONFIG, { "claude-code": "Cl<au>de \"x\"" })!.includes("n=Cl-au-de--x-"));
});

test("T114 parseWire は qb1 で始まらない文字列・qb2・空文字に undefined を返す", () => {
	for (const text of ["", "qb2 lang=en ring=lowest stale=1800 | claude-code s=ok", "Quota: Claude 46%", "qb1", "xqb1 lang=en"]) assert.equal(parseWire(text), undefined, text);
});

test("T115 parseWire は規定外の文字を 1 つでも含む文字列に undefined を返す", () => {
	for (const extra of ["<", ">", '"', "'", "&", "\n", "週"]) assert.equal(parseWire(`${EXPECTED}${extra}`), undefined, extra);
});

test("T116 parseWire は 2001 文字の文字列に undefined を返す", () => {
	const head = "qb1 lang=en ring=lowest stale=1800 | claude-code n=Claude s=ok 5h=95";
	assert.ok(parseWire(head.padEnd(2000, "x")));
	assert.equal(parseWire(head.padEnd(2001, "x")), undefined);
});

test("T117 parseWire は head の知らないキーと、プロバイダの知らないトークンを読み飛ばす", () => {
	const model = parseWire("qb1 lang=en future=1 ring=first stale=60 | claude-code n=Claude zz=9 s=ok what 5h=50");
	assert.ok(model);
	assert.equal(model.ring, "first");
	assert.equal(model.staleSec, 60);
	assert.deepEqual(model.providers[0]!.windows, [{ kind: "5h", scope: undefined, percent: 50, resetSec: null }]);
});

test("T118 parseWire は id の形に合わないプロバイダを捨て、ほかを読む", () => {
	const model = parseWire("qb1 lang=en ring=lowest stale=1800 | Bad n=X s=ok 5h=1 | 9abc s=ok | gemini-app n=Gemini s=ok 5h=2");
	assert.deepEqual(model!.providers.map((provider) => provider.id), ["gemini-app"]);
});

test("T119 parseWire は残量が 101・-1・abc の枠を捨てる", () => {
	const model = parseWire("qb1 lang=en ring=lowest stale=1800 | claude-code s=ok 5h=101 wk=-1 d=abc mo=100 x:a=0");
	assert.deepEqual(model!.providers[0]!.windows.map((entry) => `${entry.kind}=${entry.percent}`), ["mo=100", "x=0"]);
});

test("T120 parseWire は 9 個目以降のプロバイダと 9 個目以降の枠を捨てる", () => {
	const segments = Array.from({ length: 10 }, (_, index) => `p${index}x s=ok ${Array.from({ length: 10 }, (_, slot) => `x:s${slot}=${slot}`).join(" ")}`);
	const model = parseWire(`qb1 lang=en ring=lowest stale=1800 | ${segments.join(" | ")}`);
	assert.equal(model!.providers.length, 8);
	assert.equal(model!.providers[0]!.windows.length, 8);
});

test("T121 parseWire は lang と ring の規定外の値を en・lowest として読む", () => {
	const model = parseWire("qb1 lang=fr ring=highest stale=1800 | claude-code s=ok");
	assert.equal(model!.lang, "en");
	assert.equal(model!.ring, "lowest");
});

test("T122 Pi Web と同じ空白の正規化を掛けた後も、同じ結果に読める", () => {
	const piWebNormalized = `  ${EXPECTED}  `.trim().replace(/[\t ]+/g, " ");
	assert.deepEqual(parseWire(piWebNormalized), parseWire(EXPECTED));
	assert.deepEqual(parseWire(EXPECTED.replaceAll(" ", "  ")), parseWire(EXPECTED));
});
