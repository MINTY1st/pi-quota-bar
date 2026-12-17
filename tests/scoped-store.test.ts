import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { run } from "../src/cli.ts";
import { createCollector } from "../src/core/collector.ts";
import { claudeCodeAdapter } from "../src/providers/claude-code.ts";
import type { Snapshot } from "../src/core/model.ts";
import { normalizeWindows } from "../src/core/model.ts";
import { readSnapshot, writeSnapshot } from "../src/core/store.ts";
import { estimate, now, saved, scopedPath, sink, sinkPath, snapshot, weekly } from "./support/scoped.ts";
import { fakeContext, memoryFiles, STATE } from "./support/fixtures.ts";

test("T342 推定は範囲名を捨て、範囲別の週枠の後、月枠の前に並ぶ", () => {
	const windows = normalizeWindows([{ kind: "mo" }, { kind: "wke", scope: "omitted" }, { kind: "wk", scope: "Opus" }, { kind: "wk" }, { kind: "unknown" }]);
	assert.deepEqual(windows.map(({ kind, scope }) => [kind, scope]), [["wk", undefined], ["wk", "Opus"], ["wke", undefined], ["mo", undefined], ["x", undefined]]);
});

const disk = join(STATE, "snapshot.json");

test("T343 保存時は推定を含めず、元の状態を変えずにほかの値を同じ文字列で書く", () => {
	const files = memoryFiles();
	const memory = snapshot([weekly, estimate]);
	writeSnapshot(files, STATE, memory);
	assert.equal(files.read(disk), JSON.stringify(snapshot([weekly])) + "\n");
	assert.deepEqual(memory, snapshot([weekly, estimate]));
});

test("T363 ディスク上の推定は読み込まず、同じプロバイダのほかの枠は残す", () => {
	const files = memoryFiles({ [disk]: JSON.stringify(snapshot([weekly, estimate])) });
	assert.deepEqual(readSnapshot(files, STATE), snapshot([weekly]));
});

test("T364 収集した推定はメモリと購読者には渡すが、保存先とほかの収集には渡さない", async () => {
	const files = memoryFiles({ [sinkPath]: sink, [scopedPath]: JSON.stringify(saved) });
	const { context } = fakeContext();
	const collector = () => createCollector({
		adapters: [claudeCodeAdapter],
		config: () => context.config,
		now: () => now,
		context: { ...context, readFile: files.read },
		store: { read: () => readSnapshot(files, STATE), write: (state) => writeSnapshot(files, STATE, state) },
	});
	const first = collector();
	const updates: Snapshot[] = [];
	first.subscribe((state) => updates.push(state));
	await first.refresh();
	assert.deepEqual(first.snapshot(), snapshot([weekly, estimate]));
	assert.deepEqual(updates, [snapshot([weekly, estimate])]);
	assert.doesNotMatch(files.read(disk)!, /wke/);
	assert.deepEqual(collector().snapshot(), snapshot([weekly]));
});

test("T365 CLI は show --refresh だけで推定を示し、読み直しの後もディスクに推定を残さない", async () => {
	const config = join(STATE, "config.json");
	const files = memoryFiles({ [sinkPath]: sink, [scopedPath]: JSON.stringify(saved), [config]: JSON.stringify({ providers: ["claude-code"] }) });
	writeSnapshot(files, STATE, snapshot([weekly]));
	const context = {
		...fakeContext().context,
		files,
		environment: { PI_QUOTA_BAR_STATE_DIR: STATE, PI_QUOTA_BAR_CONFIG: config },
		cwd: STATE,
		execPath: process.execPath,
		now: () => now,
	};
	const before = await run(["show"], context);
	assert.equal(before.exitCode, 0);
	assert.match(before.lines.join("\n"), /Week +46%/);
	assert.doesNotMatch(before.lines.join("\n"), /Fable/);
	const refreshed = await run(["show", "--refresh"], context);
	assert.equal(refreshed.exitCode, 0);
	assert.match(refreshed.lines.join("\n"), /Fable week \(estimate\) +58%/);
	assert.doesNotMatch(files.read(disk)!, /wke/);
	assert.deepEqual((await run(["show"], context)).lines, before.lines);
});
