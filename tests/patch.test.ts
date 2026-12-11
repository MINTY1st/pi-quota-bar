import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { applyPatch, isTargetContent, MARKER_END, MARKER_START, patchText, withoutBlock } from "../src/pi-web/patch.ts";
import { memoryFiles } from "./support/fixtures.ts";
import { TIMELINE_END, TIMELINE_START, timelinePatchText, timelineWithoutBlock } from "./support/timeline-patch.ts";

const CHUNK = "(self.webpackChunk_N_E=self.webpackChunk_N_E||[]).push([[7177],{}]);";
const BLOCK = "\n;(function(){/*quota v1*/})();\n";
const BLOCK2 = "\n;(function(){/*quota v2*/})();\n";
const TIMELINE = "\n;(function(){/*timeline*/})();\n";
const ours = (block = BLOCK) => `\n${MARKER_START}${block}${MARKER_END}\n`;
const theirs = `\n${TIMELINE_START}${TIMELINE}${TIMELINE_END}\n`;
const apply = (current: string, block: string | undefined) => patchText(current, block) ?? current;
const timeline = (current: string) => timelinePatchText(current, TIMELINE) ?? current;

test("T173 ブロックの無い中身に適用すると、末尾に改行・目印・ブロック・目印・改行が足される", () => {
	assert.equal(patchText(CHUNK, BLOCK), `${CHUNK}${ours()}`);
});

test("T174 同じブロックをもう一度適用すると null を返す", () => {
	assert.equal(patchText(`${CHUNK}${ours()}`, BLOCK), null);
});

test("T175 内容が変わった適用は、その場で置き換え、前後の中身を 1 バイトも変えない", () => {
	const current = `${CHUNK}${ours()}${theirs}`;
	assert.equal(patchText(current, BLOCK2), `${CHUNK}${ours(BLOCK2)}${theirs}`);
});

test("T176 外すと、適用の前の中身と一致する", () => {
	assert.equal(patchText(`${CHUNK}${ours()}`, undefined), CHUNK);
	assert.equal(withoutBlock(`${CHUNK}${ours()}`), CHUNK);
	assert.equal(patchText(`${CHUNK}${ours()}${theirs}`, undefined), `${CHUNK}${theirs}`);
});

test("T177 ブロックの無い中身から外すと null を返す", () => {
	assert.equal(patchText(CHUNK, undefined), null);
	assert.equal(patchText(`${CHUNK}${theirs}`, undefined), null);
});

test("T178 終わりの目印が無いとき、始まりの目印から末尾までを除いて足し直す", () => {
	assert.equal(patchText(`${CHUNK}\n${MARKER_START}broken tail`, BLOCK), `${CHUNK}${ours()}`);
	assert.equal(patchText(`${CHUNK}\n${MARKER_START}broken tail`, undefined), CHUNK);
});

test("T179 終わりの目印が無く、後ろに他者の始まりの目印があるとき、その手前までを除き、他者のブロックを残す", () => {
	const current = `${CHUNK}\n${MARKER_START}broken\n${TIMELINE_START}${TIMELINE}${TIMELINE_END}\n`;
	assert.equal(patchText(current, undefined), `${CHUNK}${theirs}`);
	assert.equal(patchText(current, BLOCK), `${CHUNK}${theirs}${ours()}`);
	assert.ok(patchText(current, BLOCK)!.includes(`${TIMELINE_START}${TIMELINE}${TIMELINE_END}`));
});

test("T180 始まりの目印が 2 つあるとき、ブロックを 1 つにする", () => {
	const current = `${CHUNK}${ours()}${theirs}${ours(BLOCK2)}`;
	const next = patchText(current, BLOCK)!;
	assert.equal(next.split(MARKER_START).length, 2);
	assert.equal(next, `${CHUNK}${ours()}${theirs}`);
});

test("T181 timeline の後ろにこちらを足した中身で、交互の再適用を 3 往復させると、2 往復目からどちらも null を返す", () => {
	let current = apply(timeline(CHUNK), BLOCK);
	const changes: Array<[boolean, boolean]> = [];
	for (let round = 0; round < 3; round += 1) {
		const afterTimeline = timelinePatchText(current, TIMELINE);
		current = afterTimeline ?? current;
		const afterOurs = patchText(current, BLOCK);
		current = afterOurs ?? current;
		changes.push([afterTimeline !== null, afterOurs !== null]);
	}
	assert.deepEqual(changes, [[true, false], [false, false], [false, false]]);
	assert.equal(current, `${CHUNK}${ours()}${theirs}`);
});

const STABLE = `${CHUNK}\n${MARKER_START}${BLOCK}${MARKER_END}\n\n${TIMELINE_START}${TIMELINE}${TIMELINE_END}\n`;

test("T182 こちらの後ろに timeline がある中身で、こちらの再適用も timeline の再適用も null を返す", () => {
	assert.equal(patchText(STABLE, BLOCK), null);
	assert.equal(timelinePatchText(STABLE, TIMELINE), null);
});

test("T183 両方が入った中身からこちらを外すと、timeline だけを適用した中身と一致する", () => {
	const removed = apply(STABLE, undefined);
	assert.equal(removed, timeline(CHUNK));
	assert.equal(timelinePatchText(removed, TIMELINE), null);
});

test("T184 両方が入った中身から timeline を外しても、こちらのブロックが残り、再適用は null を返す", () => {
	const removed = timelinePatchText(STABLE, undefined)!;
	assert.equal(removed, `${CHUNK}${ours()}`);
	assert.equal(patchText(removed, BLOCK), null);
	assert.equal(apply(apply(CHUNK, BLOCK), undefined), CHUNK);
	assert.equal(timelineWithoutBlock(STABLE).includes(MARKER_START), true);
});

test("T185 自分のブロックを除いた中身が (self.webpackChunk_N_E で始まるかで対象を判定する", () => {
	assert.equal(isTargetContent(`${CHUNK}${theirs}${ours()}`), true);
	assert.equal(isTargetContent(STABLE), true);
	assert.equal(isTargetContent(`${ours()}${CHUNK}`), true);
	assert.equal(isTargetContent("console.log(1);"), false);
});

const DIRECTORY = join("/", "pi-web", ".next", "static", "chunks", "app");
const at = (name: string) => join(DIRECTORY, name);

test("T186 applyPatch は layout-<ハッシュ>.js だけを対象にする", () => {
	const files = memoryFiles({ [at("layout-abc123.js")]: CHUNK, [at("page-abc.js")]: CHUNK, [at("layout-x.js.map")]: CHUNK, [at("layout-a.css")]: CHUNK, [at("layout-link.js")]: CHUNK });
	files.directories.add(at("layout-dir.js"));
	files.symlinks.add(at("layout-link.js"));
	const outcome = applyPatch(files, DIRECTORY, BLOCK);
	assert.deepEqual(outcome, { ok: true, changed: ["layout-abc123.js"], unchanged: [], message: "" });
	assert.deepEqual(files.writes, [at("layout-abc123.js")]);
});

test("T187 applyPatch は名前が合っても中身が (self.webpackChunk_N_E で始まらないファイルを書き換えない", () => {
	const files = memoryFiles({ [at("layout-abc.js")]: "console.log(1);", [at("layout-def.js")]: CHUNK });
	assert.deepEqual(applyPatch(files, DIRECTORY, BLOCK).changed, ["layout-def.js"]);
	assert.equal(files.stored.get(at("layout-abc.js")), "console.log(1);");
});

test("T188 applyPatch は対象が無いとき・ディレクトリが無いときに失敗を返し、何も書かない", () => {
	const files = memoryFiles({ [at("page-abc.js")]: CHUNK });
	assert.equal(applyPatch(files, DIRECTORY, BLOCK).ok, false);
	assert.equal(applyPatch(files, join("/", "missing"), BLOCK).ok, false);
	assert.deepEqual(files.writes, []);
});

test("T189 applyPatch は対象が 2 つあれば両方に適用し、変わったものと変わらないものを分けて返す", () => {
	const files = memoryFiles({ [at("layout-aaa.js")]: CHUNK, [at("layout-bbb.js")]: `${CHUNK}${ours()}` });
	const outcome = applyPatch(files, DIRECTORY, BLOCK);
	assert.deepEqual([outcome.changed, outcome.unchanged], [["layout-aaa.js"], ["layout-bbb.js"]]);
});
