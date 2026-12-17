import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { decideScopedUpdate, profileTag } from "../src/providers/claude-scoped.ts";
import { contract, fable, now, valid } from "./support/scoped.ts";

const fixture = new URL("./fixtures/scoped-weekly-limit.contract.json", import.meta.url);

test("T324 両拡張で同じ合成の受け渡し例を使う", () => {
	assert.ok(existsSync(fixture));
	const content = readFileSync(fixture);
	assert.equal(createHash("sha256").update(content).digest("hex"), "0274574e2e9192dfe1e181357d54801d977642db153b35fbaa3c0a32a0c73a19");
	assert.equal(JSON.parse(content.toString()).synthetic, true);
});

test("T320 受け手の全ケースで判定と保存する値が契約に一致する", () => {
	for (const { name, message, expect } of contract.consumerCases) {
		assert.deepEqual(decideScopedUpdate(message, now), expect, name);
	}
});

test("T321 メッセージや診断の型が違っても、無関係なら保持し Fable の欠測なら消す", () => {
	for (const message of [undefined, null, "text", [], Object.assign([], fable)]) {
		assert.deepEqual(decideScopedUpdate(message, now), { action: "keep" });
	}
	for (const diagnostics of [null, {}, [null, false, "text", [], 0]]) {
		assert.deepEqual(decideScopedUpdate({ ...fable, diagnostics }, now), { action: "clear" });
		assert.deepEqual(decideScopedUpdate({ ...fable, model: null, diagnostics }, now), { action: "keep" });
	}
});

test("T322 使用率を 0.1 ポイント刻みの百分率にする。0 と 1 も値として扱う", () => {
	for (const [usedFraction, used] of [[0.287, 28.7], [1, 100], [0, 0]]) {
		const diagnostic = { ...valid.diagnostic, details: { ...valid.diagnostic.details, usedFraction } };
		const state = { ...valid.state, limit: { ...valid.state.limit, used } };
		assert.deepEqual(decideScopedUpdate({ ...fable, diagnostics: [diagnostic] }, now), { action: "record", state });
	}
});

test("T323 設定の場所は Pi の指定を優先し、パスではなくハッシュの先頭 16 桁を残す", () => {
	const profile = "/synthetic/pi";
	const other = "/synthetic/other";
	const tag = profileTag({ PI_CLAUDE_CODE_CONFIG_DIR: profile, CLAUDE_CONFIG_DIR: other });
	assert.match(tag, /^[a-f0-9]{16}$/);
	assert.equal(tag, createHash("sha256").update(profile).digest("hex").slice(0, 16));
	assert.equal(tag, profileTag({ CLAUDE_CONFIG_DIR: profile }));
	assert.notEqual(tag, profileTag({ CLAUDE_CONFIG_DIR: other }));
	assert.equal(profileTag({}), "e3b0c44298fc1c14");
	assert.ok(!tag.includes(profile));
});
