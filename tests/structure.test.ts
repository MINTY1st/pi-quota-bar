import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const SOURCE = resolve(import.meta.dirname, "..", "src");

/** フォルダごとに、読み込んでよい src の中のフォルダ（自分自身は常に許す） */
const ALLOWED: Record<string, string[]> = {
	core: [],
	providers: ["core"],
	"pi-web": ["core"],
	view: ["core", "pi-web/bar.ts"],
};

function importsOf(file: string): string[] {
	const text = readFileSync(join(SOURCE, file), "utf8");
	const specifiers = [...text.matchAll(/(?:from|import)\s*\(?\s*"(\.{1,2}\/[^"]+)"/g)].map((match) => match[1]!);
	return specifiers.map((specifier) => relative(SOURCE, resolve(SOURCE, dirname(file), specifier)).split("\\").join("/"));
}

const isAllowed = (folder: string, target: string): boolean =>
	dirname(target) === folder || (ALLOWED[folder] ?? []).some((allowed) => target === allowed || dirname(target) === allowed);

test("T245 src のフォルダは決めた向きにだけ読み込み、bar.ts は何も読まない", () => {
	const files = readdirSync(SOURCE, { recursive: true }).map(String).map((name) => name.split("\\").join("/")).filter((name) => /\.(ts|mjs)$/.test(name));
	const violations = files.flatMap((file) => {
		const folder = dirname(file);
		if (folder === ".") return [];
		return importsOf(file).filter((target) => !isAllowed(folder, target)).map((target) => `${file} → ${target}`);
	});
	assert.deepEqual(violations, []);
	const bar = join(SOURCE, "pi-web", "bar.ts");
	if (existsSync(bar)) assert.doesNotMatch(readFileSync(bar, "utf8"), /^\s*import\s/m);
});

test("T246 src の直下の .ts は cli.ts・extension.ts・index.ts だけである", () => {
	const top = readdirSync(SOURCE).filter((name) => name.endsWith(".ts")).sort();
	assert.deepEqual(top, ["cli.ts", "extension.ts", "index.ts"]);
});
