import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Release tooling runs directly under Node.
import { validateRelease } from "../scripts/release-guard.mjs";

const valid = {
	ref: "refs/tags/v0.1.0", actor: "owner", owner: "owner",
	version: "0.1.0", lockVersion: "0.1.0", rootVersion: "0.1.0", onMain: true,
};

test("T244 validateRelease は、すべてが合う入力を通す", () => {
	assert.doesNotThrow(() => validateRelease(valid));
});

for (const [label, patch, pattern] of [
	["所有者でない実行", { actor: "someone-else" }, /owner/],
	["所有者が空", { owner: "", actor: "" }, /owner/],
	["安定版でない版", { version: "0.1.0-beta.1", ref: "refs/tags/v0.1.0-beta.1" }, /stable/],
	["タグと版の不一致", { ref: "refs/tags/v0.1.1" }, /tag/],
	["ブランチからの実行", { ref: "refs/heads/main" }, /tag/],
	["lock の版の不一致", { lockVersion: "0.0.9" }, /version/],
	["lock のルートの版の不一致", { rootVersion: "0.0.9" }, /version/],
	["main に無いコミット", { onMain: false }, /main/],
] as const) {
	test(`T243 validateRelease は${label}を拒む`, () => {
		assert.throws(() => validateRelease({ ...valid, ...patch }), pattern);
	});
}
