import { test } from "node:test";
import assert from "node:assert/strict";
import { SETTINGS } from "../src/pi-web/bar.ts";

const rule = (selector: string): string => {
	const found = SETTINGS.css.find((line) => line.slice(0, line.indexOf("{")).trim() === selector);
	assert.ok(found, `規則が無い: ${selector}`);
	return found.slice(found.indexOf("{") + 1, found.lastIndexOf("}"));
};
const colorsOf = (text: string): string[] => [...text.matchAll(/var\((--[a-z-]+), (#[0-9a-f]{6})\)/g)].flatMap((match) => [match[1]!, match[2]!]);
const numbers = (match: RegExpExecArray | null): number[] => (match ? match.slice(1).map(Number) : []);

test("T263 claude-code のアイコンは、中心 (7,7) を通る 3 本以上の線分が放射状に並ぶ ✳ である", () => {
	const paths = SETTINGS.icons["claude-code"]!.paths;
	assert.ok(paths.length >= 3, `線分の数: ${paths.length}`);
	const angles = new Set<number>();
	for (const path of paths) {
		const [x1, y1, x2, y2] = numbers(/^M([\d.]+) ([\d.]+)L([\d.]+) ([\d.]+)$/.exec(path));
		assert.ok(x1 !== undefined, `線分の形でない: ${path}`);
		assert.equal(x1! + x2!, 14, `中心を通らない: ${path}`);
		assert.equal(y1! + y2!, 14, `中心を通らない: ${path}`);
		angles.add(Math.round((Math.atan2(y2! - y1!, x2! - x1!) * 180) / Math.PI + 360) % 180);
	}
	assert.equal(angles.size, paths.length, "同じ向きの線分がある");
});

test("T264 gemini-app のアイコンは、上下左右の 4 点に尖る、閉じた曲線 1 本の ✦ である", () => {
	const paths = SETTINGS.icons["gemini-app"]!.paths;
	assert.equal(paths.length, 1);
	const path = paths[0]!;
	assert.match(path, /^M[^MLHVA]*Z$/, "曲線だけで閉じていない");
	const start = numbers(/^M([\d.]+) ([\d.]+)/.exec(path));
	const ends = [...path.matchAll(/C(?:[\d.]+ [\d.]+ ){2}([\d.]+) ([\d.]+)/g)].map((match) => [Number(match[1]), Number(match[2])]);
	assert.equal(ends.length, 4, "曲線の数");
	const tips = [start, ...ends.slice(0, 3)].map(([x, y]) => `${Math.sign(x! - 7)},${Math.sign(y! - 7)}`);
	assert.deepEqual(tips, ["0,-1", "1,0", "0,1", "-1,0"], "上・右・下・左の順の尖り");
	assert.deepEqual(ends[3], start, "始点に戻らない");
	for (const [x, y] of ends) assert.ok(Math.hypot(x! - 7, y! - 7) >= 5, `尖りが中心に近い: ${x},${y}`);
});

test("T265 antigravity のアイコンは、頂点から左右対称に下りる 2 本の脚と、その間の横棒から成る A である", () => {
	const [legs, bar, ...rest] = SETTINGS.icons.antigravity!.paths;
	assert.equal(rest.length, 0);
	const [leftX, footY, apexY, rightX, rightFootY] = numbers(/^M([\d.]+) ([\d.]+)L7 ([\d.]+)L([\d.]+) ([\d.]+)$/.exec(legs!));
	assert.ok(leftX !== undefined, `脚の形でない: ${legs}`);
	assert.equal(leftX! + rightX!, 14, "左右対称でない");
	assert.equal(footY, rightFootY);
	assert.ok(apexY! < footY!, "頂点が上にない");
	const [barLeft, barY, barRight] = numbers(/^M([\d.]+) ([\d.]+)H([\d.]+)$/.exec(bar!));
	assert.ok(barLeft !== undefined, `横棒の形でない: ${bar}`);
	assert.ok(apexY! < barY! && barY! < footY!, "横棒が脚の途中にない");
	assert.ok(leftX! < barLeft! && barRight! < rightX!, "横棒が脚の外にはみ出す");
});

test("T266 プロバイダのアイコンの色は、リングと横棒の状態の色（ok・warn・crit）と、変数名も既定の色も重ならない", () => {
	const states = ["ok", "warn", "crit"].flatMap((level) => colorsOf(rule(`[data-qb-level=${level}] .qb-arc, .qb-row[data-qb-level=${level}] .qb-fill`)));
	assert.ok(states.length >= 6, "状態の色が読めない");
	for (const id of ["claude-code", "gemini-app", "antigravity"]) {
		for (const part of colorsOf(SETTINGS.icons[id]!.color)) assert.ok(!states.includes(part), `${id} の ${part} が状態の色と同じ`);
	}
});

test("T267 ポップオーバーの列は、全行で 1 つの格子を共有する（行ごとに別の格子を作らない）", () => {
	const rows = rule("#pi-quota-bar-popover .qb-pop-rows");
	assert.match(rows, /display: grid/);
	const columns = /grid-template-columns: ([^;]+)/.exec(rows);
	assert.ok(columns, "列の定義が行の入れ物に無い");
	assert.equal(columns[1]!.trim().split(/ (?![^(]*\))/).length, 4, "4 列でない");
	const row = rule("#pi-quota-bar-popover .qb-row");
	assert.match(row, /display: contents/);
	assert.doesNotMatch(row, /grid-template-columns/);
});

test("T268 ポップオーバーの文字は折り返さず、狭いときは横棒が縮み、それでも入らない名前は末尾を … にする", () => {
	assert.match(rule("#pi-quota-bar-popover .qb-row > span"), /white-space: nowrap/);
	const label = rule("#pi-quota-bar-popover .qb-label");
	assert.match(label, /overflow: hidden/);
	assert.match(label, /text-overflow: ellipsis/);
	const tracks = /grid-template-columns: ([^;]+)/.exec(rule("#pi-quota-bar-popover .qb-pop-rows"))![1]!.trim().split(/ (?![^(]*\))/);
	assert.match(tracks[0]!, /^minmax\(0, max-content\)$/, "名前の列が縮めない");
	assert.match(tracks[2]!, /^minmax\([0-9]+px, 1fr\)$/, "横棒の列が伸び縮みしない");
});

test("T269 リングの項目は左右に 6px 以上の余白を持ち、仕切り線や画面の端に接しない", () => {
	const padding = /padding: ([0-9]+)(?:px)? ([0-9]+)px/.exec(rule(".extension-status-item[data-pi-quota-bar]"));
	assert.ok(padding, "上下と左右を分けた padding が無い");
	assert.ok(Number(padding[2]) >= 6, `左右の余白: ${padding[2]}px`);
});

test("T270 ポップオーバーの文字は UI のフォントで描き、日本語と英数字で書体が混ざる等幅のフォントを使わない", () => {
	const popover = rule("#pi-quota-bar-popover");
	assert.match(popover, /font: 12px\/1\.5 var\(--font-ui, /);
	assert.doesNotMatch(popover, /--font-mono/);
	assert.match(popover, /font-variant-numeric: tabular-nums/, "数字の幅が揃わない");
});

test("T271 ok の弧と横棒は、文字の色（--text）で描き、軌道（--border）より目立たせる", () => {
	const ok = colorsOf(rule("[data-qb-level=ok] .qb-arc, .qb-row[data-qb-level=ok] .qb-fill"));
	assert.deepEqual(ok, ["--text", "#e8e8e8", "--text", "#e8e8e8"]);
	assert.deepEqual(colorsOf(rule(".pi-quota-bar .qb-track")), ["--border", "#454545"]);
});
