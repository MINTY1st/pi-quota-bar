import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { DEFAULT_CONFIG } from "../src/core/config.ts";

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const headings = [...README.matchAll(/^## (.+)$/gm)].map((match) => match[1]!.trim());

const section = (name: string): string => {
	const start = README.indexOf(`\n## ${name}\n`);
	assert.ok(start >= 0, name);
	const next = README.indexOf("\n## ", start + 4);
	return README.slice(start, next < 0 ? undefined : next);
};

test("T249 README は英語で、決めた見出しを持つ", () => {
	for (const name of ["Install", "Providers", "Pi Web", "Configuration", "Privacy and security", "Limitations", "Trademarks", "Development", "License"]) assert.ok(headings.includes(name), name);
	const japanese = README.match(/[\u3040-\u30ff\u4e00-\u9fff]/g) ?? [];
	assert.ok(japanese.length < 40, `日本語の文字が ${japanese.length} 文字ある（ja の表示例だけを許す）`);
});

test("T250 Trademarks の節は、提携・承認の関係が無いことと、アイコンがロゴでないことを述べる", () => {
	const text = section("Trademarks");
	assert.match(text, /not affiliated with/i);
	assert.match(text, /endorsed/i);
	assert.match(text, /icons? .*(are|is) (original|not .*logo)/i);
	assert.match(text, /not (the )?(logos|trademarks)/i);
});

function flatten(value: Record<string, unknown>, prefix = ""): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(value).flatMap(([key, inner]) => {
			const path = `${prefix}${key}`;
			const nested = typeof inner === "object" && inner !== null && !Array.isArray(inner);
			return nested ? Object.entries(flatten(inner as Record<string, unknown>, `${path}.`)) : [[path, inner]];
		}),
	);
}

test("T251 README の設定の表のキーと既定値は、core/config.ts の既定値と一致する", () => {
	const rows = [...section("Configuration").matchAll(/^\| `([A-Za-z.]+)` \| (?:[^|\\]|\\\|)+ \| `([^`]+)` \|/gm)].map((match) => [match[1]!, JSON.parse(match[2]!)] as const);
	assert.deepEqual(Object.fromEntries(rows), flatten(DEFAULT_CONFIG as unknown as Record<string, unknown>));
});

test("T272 README のスクリーンショットは docs/ にあり、npm でも表示されるよう main の raw の絶対 URL で参照する", () => {
	const sources = [...README.matchAll(/<img src="([^"]+)"/g)].map((match) => match[1]!);
	assert.ok(sources.length >= 2, "スクリーンショットが 2 枚以上ある");
	const prefix = "https://raw.githubusercontent.com/MINTY1st/pi-quota-bar/main/";
	for (const src of sources) {
		assert.ok(src.startsWith(prefix), src);
		assert.match(src, /^[^?#]+\/docs\/[a-z0-9-]+\.png$/, src);
		assert.ok(existsSync(new URL(`../${src.slice(prefix.length)}`, import.meta.url)), src);
	}
	const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
	assert.ok(sources.includes(manifest.pi.image), "pi.image は README の 1 枚を指す");
});
