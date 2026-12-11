import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFileAccess } from "../src/core/files.ts";
import { readSnapshot, writeSnapshot } from "../src/core/store.ts";
import type { Snapshot } from "../src/core/model.ts";

function sandbox(t: { after(callback: () => void): void }): string {
	const root = mkdtempSync(join(tmpdir(), "qb-store-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	return join(root, "state");
}

const SNAPSHOT: Snapshot = {
	v: 1,
	providers: {
		"claude-code": { status: "ok", fetchedAt: 1_765_430_000_000, attemptAt: 1_765_430_000_000, failures: 0, errorCode: null, windows: [{ kind: "5h", scope: undefined, remainingPercent: 95, resetsAt: 1_765_446_380_000, active: true }] },
		antigravity: { status: "error", fetchedAt: null, attemptAt: 1_765_429_000_000, failures: 2, errorCode: "AGY_TIMEOUT", windows: [{ kind: "wk", scope: "Gemini", remainingPercent: 0, resetsAt: null, active: false }] },
	},
};

test("T086 snapshot.json を書いて読むと、同じスナップショットが返る", (t) => {
	const directory = sandbox(t);
	const files = createFileAccess();
	writeSnapshot(files, directory, SNAPSHOT);
	assert.deepEqual(readSnapshot(files, directory), SNAPSHOT);
});

test("T087 snapshot.json が無い・壊れているとき、空のスナップショットを返す", (t) => {
	const directory = sandbox(t);
	const files = createFileAccess();
	assert.deepEqual(readSnapshot(files, directory), { v: 1, providers: {} });
	writeSnapshot(files, directory, SNAPSHOT);
	writeFileSync(join(directory, "snapshot.json"), "{ broken");
	assert.deepEqual(readSnapshot(files, directory), { v: 1, providers: {} });
});

test("T088 規定外の値がある snapshot.json も、読んだ結果は正規化されている", (t) => {
	const directory = sandbox(t);
	const files = createFileAccess();
	writeSnapshot(files, directory, SNAPSHOT);
	const raw = { v: 1, providers: { "gemini-app": { status: "error", fetchedAt: 1, attemptAt: 1, failures: 1, errorCode: "<img src=x>", windows: [{ kind: "5h", scope: "<script>", remainingPercent: 500, resetsAt: 1, active: true }] } } };
	writeFileSync(join(directory, "snapshot.json"), JSON.stringify(raw));
	const read = readSnapshot(files, directory);
	const state = read.providers["gemini-app"]!;
	assert.equal(state.errorCode, "UNKNOWN");
	assert.equal(state.windows[0]!.scope, "-script-");
	assert.equal(state.windows[0]!.remainingPercent, 100);
});

test("T089 snapshot.json を 0600 で、別名に書いてから置き換える", (t) => {
	const directory = sandbox(t);
	const files = createFileAccess();
	writeSnapshot(files, directory, SNAPSHOT);
	writeSnapshot(files, directory, SNAPSHOT);
	assert.deepEqual(readdirSync(directory), ["snapshot.json"]);
	assert.equal(JSON.parse(readFileSync(join(directory, "snapshot.json"), "utf8")).v, 1);
	if (process.platform !== "win32") {
		assert.equal(statSync(join(directory, "snapshot.json")).mode & 0o777, 0o600);
		assert.equal(statSync(directory).mode & 0o777, 0o700);
	}
});

test("T089 読み込みは上限を超えるファイルを読まない", (t) => {
	const directory = sandbox(t);
	const files = createFileAccess();
	writeSnapshot(files, directory, SNAPSHOT);
	writeFileSync(join(directory, "snapshot.json"), JSON.stringify({ ...SNAPSHOT, padding: "x".repeat(300 * 1024) }));
	assert.deepEqual(readSnapshot(files, directory), { v: 1, providers: {} });
	assert.throws(() => files.read(join(directory, "snapshot.json"), 1024), { code: "TOO_LARGE" });
});

test("T089 置き換えるファイルが今あれば、その権限を保つ（Pi Web のチャンクを 0600 にしない）", { skip: process.platform === "win32" }, (t) => {
	const directory = sandbox(t);
	const files = createFileAccess();
	files.write(join(directory, "chunk.js"), "a");
	chmodSync(join(directory, "chunk.js"), 0o644);
	files.write(join(directory, "chunk.js"), "b");
	assert.equal(statSync(join(directory, "chunk.js")).mode & 0o777, 0o644);
	assert.equal(readFileSync(join(directory, "chunk.js"), "utf8"), "b");
});
