import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const readJson = (name: string) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));
const manifest = readJson("package.json");

test("T235 package.json は公開する拡張の名前・ライセンス・形式・入口・公開範囲を持つ", () => {
	assert.equal(manifest.name, "@minty1st/pi-quota-bar");
	assert.equal(manifest.license, "MIT");
	assert.equal(manifest.type, "module");
	assert.deepEqual(manifest.pi.extensions, ["./src/index.ts"]);
	assert.equal(manifest.publishConfig.access, "public");
	assert.equal(manifest.engines.node, ">=24.21.0");
});

test("T236 実行時の依存を持たず、配布物は src・README.md・LICENSE だけである", () => {
	assert.equal(manifest.dependencies, undefined);
	assert.equal(manifest.peerDependencies, undefined);
	assert.deepEqual(manifest.files, ["src", "README.md", "LICENSE"]);
	assert.deepEqual(Object.keys(manifest.devDependencies).sort(), ["@types/node", "typescript"]);
});

test("T237 package.json と package-lock.json の版が一致する", () => {
	const lock = readJson("package-lock.json");
	assert.equal(lock.version, manifest.version);
	assert.equal(lock.packages[""].version, manifest.version);
});

test("T238 .devflow.json の verifyScripts は検証 CLI の run だけである", () => {
	assert.deepEqual(readJson(".devflow.json").verifyScripts, ["timeout 300 node scripts/verify.mjs run"]);
});
