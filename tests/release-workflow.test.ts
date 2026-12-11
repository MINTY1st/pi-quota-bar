import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(new URL("../.github/workflows/publish.yml", import.meta.url), "utf8");
const [verification, afterVerification] = workflow.split("\n  publish:\n");
const [publishing, releasing] = afterVerification!.split("\n  release:\n");

test("T242 公開は v* のタグだけを起点にし、所有者に限り、release-guard・テスト・型検査・検証 CLI の後に npm pack する", () => {
	assert.match(workflow, /push:\s+tags:\s+- 'v\*'/);
	assert.doesNotMatch(workflow, /pull_request|workflow_dispatch|branches:/);
	assert.equal(workflow.match(/if: github.actor == github.repository_owner/g)?.length, 3);
	const order = ["node scripts/release-guard.mjs", "npm ci --ignore-scripts", "npm test", "npm run check", "node scripts/verify.mjs run", "npm pack --ignore-scripts"].map((step) => verification!.indexOf(step));
	assert.ok(order.every((position) => position > 0), String(order));
	assert.deepEqual([...order].sort((left, right) => left - right), order);
	assert.match(publishing!, /needs: verify/);
});

test("T242 id-token: write は公開のジョブだけが持ち、検証済みの tarball だけを公開する", () => {
	assert.equal(workflow.match(/id-token: write/g)?.length, 1);
	assert.match(publishing!, /id-token: write/);
	assert.doesNotMatch(verification!, /id-token|NODE_AUTH_TOKEN|NPM_TOKEN/);
	assert.doesNotMatch(releasing!, /id-token/);
	assert.match(publishing!, /packages=\(\.\/release\/\*\.tgz\)/);
	assert.match(publishing!, /npm publish .*--access public --provenance --ignore-scripts/);
	assert.match(releasing!, /^    needs: publish$/m);
	assert.match(releasing!, /permissions:\n      contents: write\n/);
});
