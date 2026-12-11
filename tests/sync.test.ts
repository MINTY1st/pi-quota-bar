import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { isPiWeb, patchPiWeb, RELOAD_HINT } from "../src/pi-web/sync.ts";
import { syncPiWeb } from "../src/pi-web/auto.ts";
import { MARKER_START } from "../src/pi-web/patch.ts";
import { configWith, memoryFiles } from "./support/fixtures.ts";

const PI_WEB = join("/", "lib", "node_modules", "@agegr", "pi-web");
const CHUNKS = join(PI_WEB, ".next", "static", "chunks", "app");
const CHUNK = "(self.webpackChunk_N_E=self.webpackChunk_N_E||[]).push([[7177],{}]);";
const LAYOUT = join(CHUNKS, "layout-abc123.js");
const piWebFiles = (extra: Record<string, string> = {}) => memoryFiles({ [join(PI_WEB, "package.json")]: JSON.stringify({ name: "@agegr/pi-web", version: "0.22.0" }), [LAYOUT]: CHUNK, ...extra });

test("T190 isPiWeb は package.json の name が @agegr/pi-web のときだけ真を返す", () => {
	assert.equal(isPiWeb(PI_WEB, piWebFiles()), true);
	assert.equal(isPiWeb(PI_WEB, memoryFiles({ [join(PI_WEB, "package.json")]: JSON.stringify({ name: "other" }) })), false);
	assert.equal(isPiWeb(PI_WEB, memoryFiles({})), false);
	assert.equal(isPiWeb(PI_WEB, memoryFiles({ [join(PI_WEB, "package.json")]: "{ broken" })), false);
});

test("T191 patchPiWeb の適用は、足したときに名前と再読み込みの案内を、変わらないときに既にある旨だけを返す", () => {
	const files = piWebFiles();
	const first = patchPiWeb(PI_WEB, "apply", { files });
	assert.deepEqual([first.exitCode, first.changed, first.lines], [0, true, ["Added the quota bar script: layout-abc123.js", RELOAD_HINT]]);
	assert.equal(RELOAD_HINT, "Reload the page without cache (Ctrl+Shift+R) to see it.");
	assert.ok(files.stored.get(LAYOUT)!.includes(MARKER_START));
	const second = patchPiWeb(PI_WEB, "apply", { files });
	assert.deepEqual([second.exitCode, second.changed, second.lines], [0, false, ["The quota bar script is already in place: layout-abc123.js"]]);
});

test("T192 patchPiWeb の remove は、外したとき・入っていないときで行を分け、どちらも終了コード 0 を返す", () => {
	const files = piWebFiles();
	patchPiWeb(PI_WEB, "apply", { files });
	const removed = patchPiWeb(PI_WEB, "remove", { files });
	assert.deepEqual([removed.exitCode, removed.lines], [0, ["Removed the quota bar script: layout-abc123.js"]]);
	assert.equal(files.stored.get(LAYOUT), CHUNK);
	const again = patchPiWeb(PI_WEB, "remove", { files });
	assert.deepEqual([again.exitCode, again.lines], [0, ["The quota bar script is not installed."]]);
});

test("T193 patchPiWeb は Pi Web でないディレクトリに失敗を返し、その下のファイルを 1 つも書かない", () => {
	const files = memoryFiles({ [join(PI_WEB, "package.json")]: JSON.stringify({ name: "not-pi-web" }), [LAYOUT]: CHUNK });
	const result = patchPiWeb(PI_WEB, "apply", { files });
	assert.deepEqual([result.exitCode, result.lines, result.failure], [1, [`${PI_WEB} is not a Pi Web package.`], `${PI_WEB} is not a Pi Web package.`]);
	assert.deepEqual(files.writes, []);
	const missing = patchPiWeb(PI_WEB, "apply", { files: piWebFiles({ [LAYOUT]: "console.log(1)" }) });
	assert.deepEqual([missing.exitCode, missing.lines], [1, [`No layout chunk found in ${CHUNKS}.`]]);
});

function autoContext(files: ReturnType<typeof memoryFiles>, overrides: { webPatch?: boolean; directory?: string } = {}) {
	const notices: Array<[string, string]> = [];
	return {
		notices,
		context: {
			files,
			piWebDirectory: overrides.directory ?? PI_WEB,
			config: configWith({ webPatch: overrides.webPatch ?? true }),
			notify: (message: string, type: "info" | "warning") => void notices.push([message, type]),
			warned: new Set<string>(),
		},
	};
}

test("T194 syncPiWeb は作業ディレクトリが Pi Web でなければ not-pi-web を返し、チャンクを読み書きしない", () => {
	const files = piWebFiles();
	const reads: string[] = [];
	const spy = { ...files, read: (path: string) => (reads.push(path), files.read(path)) };
	const { context, notices } = autoContext(spy as typeof files, { directory: join("/", "project") });
	assert.equal(syncPiWeb(context), "not-pi-web");
	assert.deepEqual(files.writes, []);
	assert.ok(reads.every((path) => path.endsWith("package.json")));
	assert.deepEqual(notices, []);
});

test("T195 syncPiWeb は webPatch が偽なら disabled を返し、入っているブロックを外さない", () => {
	const files = piWebFiles();
	patchPiWeb(PI_WEB, "apply", { files });
	const before = files.stored.get(LAYOUT);
	const { context } = autoContext(files, { webPatch: false });
	assert.equal(syncPiWeb(context), "disabled");
	assert.equal(files.stored.get(LAYOUT), before);
});

test("T196 syncPiWeb は適用して変わったとき info で再読み込みを案内し、変わらないとき通知しない", () => {
	const files = piWebFiles();
	const { context, notices } = autoContext(files);
	assert.equal(syncPiWeb(context), "ready");
	assert.equal(notices.length, 1);
	assert.equal(notices[0]![1], "info");
	assert.match(notices[0]![0], /Ctrl\+Shift\+R/);
	assert.equal(syncPiWeb(context), "ready");
	assert.equal(notices.length, 1);
});

test("T197 syncPiWeb は対象が無いとき・書き込みが例外のとき failed を返し、同じ理由の warning を 2 回目から出さない", () => {
	const missing = autoContext(piWebFiles({ [LAYOUT]: "console.log(1)" }));
	assert.equal(syncPiWeb(missing.context), "failed");
	assert.equal(syncPiWeb(missing.context), "failed");
	assert.deepEqual(missing.notices.map(([, type]) => type), ["warning"]);
	const files = piWebFiles();
	files.state.failure = Object.assign(new Error("EACCES: permission denied, open '/secret/path'"), { code: "EACCES" });
	const denied = autoContext(files);
	assert.equal(syncPiWeb(denied.context), "failed");
	assert.equal(syncPiWeb(denied.context), "failed");
	assert.equal(denied.notices.length, 1);
	assert.match(denied.notices[0]![0], /EACCES/);
	assert.doesNotMatch(denied.notices[0]![0], /secret/);
});
