import { test } from "node:test";
import assert from "node:assert/strict";
import { redact, safeCode } from "../src/core/safety.ts";

test("T023 safeCode は AGY_TIMEOUT を通し、小文字・空白入り・41 文字以上・文字列でない値を fallback にする", () => {
	assert.equal(safeCode("AGY_TIMEOUT", "X"), "AGY_TIMEOUT");
	assert.equal(safeCode("A".repeat(40), "X"), "A".repeat(40));
	for (const value of ["agy_timeout", "AGY TIMEOUT", "A".repeat(41), "A", 42, undefined, null, {}]) assert.equal(safeCode(value, "FALLBACK"), "FALLBACK", String(value));
});

// ソースに秘密の値の形を書かないよう、実行時に組み立てる
const decoys = {
	oauth: ["ya", "29.", "a0AfB_byC", "Dq1x9ZtLm"].join(""),
	refresh: ["1", "//", "0gAbCdEfGhIjKlMnOp"].join(""),
	jwt: ["ey", "JhbGciOiJIUzI1NiJ9", ".", "eyJzdWIiOiIxIn0", ".", "c2lnbmF0dXJl"].join(""),
	apiKey: ["AI", "za", "SyA1234567890abcdefghij"].join(""),
	clientSecret: ["GOC", "SPX-", "abcdefghijklmnop"].join(""),
	skKey: ["sk", "-", "proj-abcdefghijklmnopqrstu"].join(""),
	bearer: "opaque-bearer-value-123",
	assigned: "s3cr3t-assigned-value",
};

test("T024 redact は秘密の値の形を伏せ字にし、残量の数字や時刻を変えない", () => {
	const text = [
		`token ${decoys.oauth} refresh ${decoys.refresh}`,
		`jwt ${decoys.jwt} key ${decoys.apiKey} ${decoys.clientSecret} ${decoys.skKey}`,
		`Authorization: Bearer ${decoys.bearer}`,
		`token=${decoys.assigned} password: ${decoys.assigned}x`,
	].join("\n");
	const result = redact(text);
	for (const [name, value] of Object.entries(decoys)) assert.ok(!result.includes(value), name);
	const plain = "Claude · 3m ago\n  5h   95%   resets in 4h 33m\n  Week 46% 2026-12-12T22:59:59Z AGY_TIMEOUT";
	assert.equal(redact(plain), plain);
});
