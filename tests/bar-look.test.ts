import { test } from "node:test";
import assert from "node:assert/strict";
import { SETTINGS } from "../src/pi-web/bar.ts";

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
