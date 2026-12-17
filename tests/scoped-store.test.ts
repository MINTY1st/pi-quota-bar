import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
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
