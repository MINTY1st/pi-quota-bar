import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const publish = readFileSync(new URL("../.github/workflows/publish.yml", import.meta.url), "utf8");

test("T239 CI は pull_request と main への push だけを起点にし、contents: read だけを持ち、秘密の値を参照しない", () => {
	assert.match(workflow, /^on:\n  pull_request:\n  push:\n    branches:\n      - main\n\n/m);
	assert.doesNotMatch(workflow, /workflow_dispatch|schedule:|tags:/);
	assert.match(workflow, /^permissions:\n  contents: read\n/m);
	assert.equal(workflow.match(/permissions:/g)?.length, 1);
	assert.doesNotMatch(workflow, /secrets\.|id-token|contents: write/);
});

test("T240 CI は ubuntu と windows で npm ci・npm test・npm run check をこの順に動かし、ubuntu で検証 CLI を動かす", () => {
	assert.match(workflow, /os: \[ubuntu-latest, windows-latest\]/);
	const steps = ["- run: npm ci --ignore-scripts", "- run: npm test", "- run: npm run check", "- run: node scripts/verify.mjs run"].map((step) => workflow.indexOf(step));
	assert.ok(steps.every((position) => position > 0), String(steps));
	assert.deepEqual([...steps].sort((left, right) => left - right), steps);
	assert.match(workflow, /- run: node scripts\/verify\.mjs run\n        if: runner\.os == 'Linux'\n/);
});

test("T241 CI と公開のワークフローのアクションは、すべて 40 桁の SHA で固定されている", () => {
	const actions = [...`${workflow}\n${publish}`.matchAll(/uses: (\S+)/g)].map((match) => match[1]!);
	assert.equal(actions.length, 7);
	for (const action of actions) assert.match(action, /^actions\/[a-z-]+@[a-f0-9]{40}$/);
});
