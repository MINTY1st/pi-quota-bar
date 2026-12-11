import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { run } from "../src/cli.ts";
import type { CliContext } from "../src/cli.ts";
import { MARKER_START } from "../src/pi-web/patch.ts";
import { renderReport } from "../src/view/summary.ts";
import { configWith, decoyToken, memoryFiles, NOW } from "./support/fixtures.ts";
import type { Snapshot } from "../src/core/model.ts";

// CLI は --dir を resolve で絶対パスにする（Windows ではドライブが付く）ので、テストの場所も resolve した根から作る
const BASE = resolve("/");
const HOME = join(BASE, "home-dir");
const STATE = join(BASE, "state");
const PI_WEB = join(BASE, "work", "pi-web");
const LAYOUT = join(PI_WEB, ".next", "static", "chunks", "app", "layout-abc.js");
const CHUNK = "(self.webpackChunk_N_E=self.webpackChunk_N_E||[]).push([[7177],{}]);";
const PI_WEB_FILES = { [join(PI_WEB, "package.json")]: JSON.stringify({ name: "@agegr/pi-web" }), [LAYOUT]: CHUNK };
const SNAPSHOT: Snapshot = {
	v: 1,
	providers: {
		"gemini-app": { status: "ok", fetchedAt: NOW - 120_000, attemptAt: null, failures: 0, errorCode: null, windows: [{ kind: "5h", scope: undefined, remainingPercent: 64, resetsAt: NOW + 3_600_000, active: true }] },
	},
};

function context(initial: Record<string, string> = {}, overrides: Partial<CliContext> = {}) {
	const files = memoryFiles(initial);
	const value: CliContext = {
		files,
		environment: { PI_QUOTA_BAR_STATE_DIR: STATE, PI_QUOTA_BAR_CONFIG: join(BASE, "config.json") },
		cwd: join(BASE, "work"),
		execPath: join(BASE, "opt", "node", "bin", "node"),
		homeDirectory: HOME,
		now: () => NOW,
		run: async () => {
			throw Object.assign(new Error("missing"), { code: "ENOENT" });
		},
		importModule: async () => ({}),
		...overrides,
	};
	return { files, context: value };
}

test("T198 web apply --dir <場所> は、その場所の Pi Web に適用して終了コード 0 を返す", async () => {
	const { files, context: cli } = context(PI_WEB_FILES);
	const result = await run(["web", "apply", "--dir", PI_WEB], cli);
	assert.deepEqual(result, { exitCode: 0, lines: ["Added the quota bar script: layout-abc.js", "Reload the page without cache (Ctrl+Shift+R) to see it."] });
	assert.ok(files.stored.get(LAYOUT)!.includes(MARKER_START));
});

test("T199 --dir が無ければ PI_WEB_DIR を、どちらも無ければ npm の全体の置き場を探し、見つからなければ探した場所を並べる", async () => {
	const fromEnvironment = context(PI_WEB_FILES);
	fromEnvironment.context.environment.PI_WEB_DIR = PI_WEB;
	assert.equal((await run(["web", "apply"], fromEnvironment.context)).exitCode, 0);
	const global = join(BASE, "opt", "node", "lib", "node_modules", "@agegr", "pi-web");
	const installed = context({ [join(global, "package.json")]: JSON.stringify({ name: "@agegr/pi-web" }), [join(global, ".next", "static", "chunks", "app", "layout-x.js")]: CHUNK });
	assert.equal((await run(["web", "apply"], installed.context)).exitCode, 0);
	const missing = context({}, { environment: { APPDATA: join(BASE, "appdata") } });
	const result = await run(["web", "apply"], missing.context);
	assert.equal(result.exitCode, 1);
	assert.equal(result.lines[0], "Pi Web was not found. Searched:");
	assert.ok(result.lines.includes(`  ${global}`));
	assert.ok(result.lines.includes(`  ${join(BASE, "appdata", "npm", "node_modules", "@agegr", "pi-web")}`));
	assert.deepEqual(missing.files.writes, []);
});

test("T200 web status は入っている・入っていないを 1 行で返し、ファイルを書かない", async () => {
	const { files, context: cli } = context(PI_WEB_FILES);
	assert.deepEqual(await run(["web", "status", "--dir", PI_WEB], cli), { exitCode: 0, lines: ["The quota bar script is not installed."] });
	await run(["web", "apply", "--dir", PI_WEB], cli);
	const writes = files.writes.length;
	assert.deepEqual(await run(["web", "status", "--dir", PI_WEB], cli), { exitCode: 0, lines: ["The quota bar script is installed: layout-abc.js"] });
	assert.equal(files.writes.length, writes);
});

test("T201 引数なし・知らないコマンド・--dir の値なし・余分な引数に、使い方と終了コード 2 を返す", async () => {
	const { context: cli } = context(PI_WEB_FILES);
	for (const argv of [[], ["bogus"], ["web"], ["web", "patch"], ["web", "apply", "--dir"], ["web", "apply", "--dir", PI_WEB, "extra"], ["show", "--yaml"], ["show", "--json", "--json"]]) {
		const result = await run(argv, cli);
		assert.equal(result.exitCode, 2, argv.join(" "));
		assert.match(result.lines[0]!, /^Usage: /);
	}
	const help = await run(["help"], cli);
	assert.equal(help.exitCode, 0);
	assert.match(help.lines[0]!, /^Usage: /);
});

test("T202 --dir の ../ を含む相対パスは、絶対パスにした場所の package.json を確かめ、Pi Web でなければ書かない", async () => {
	const elsewhere = join(BASE, "work", "other");
	const { files, context: cli } = context({ [join(elsewhere, "package.json")]: JSON.stringify({ name: "other" }), [join(elsewhere, ".next", "static", "chunks", "app", "layout-abc.js")]: CHUNK, ...PI_WEB_FILES });
	const result = await run(["web", "apply", "--dir", "../other"], { ...cli, cwd: join(BASE, "work", "pi-web") });
	assert.deepEqual(result, { exitCode: 1, lines: [`${elsewhere} is not a Pi Web package.`] });
	assert.deepEqual(files.writes, []);
	const relative = await run(["web", "apply", "--dir", "pi-web"], cli);
	assert.equal(relative.exitCode, 0);
});

test("T203 show は snapshot.json の内容を /quota と同じ本文で出し、--json は正規化したスナップショットを出す", async () => {
	const hostile = structuredClone(SNAPSHOT) as unknown as { providers: Record<string, { windows: Array<{ scope: string }> }> };
	hostile.providers["gemini-app"]!.windows[0]!.scope = "<b>";
	const { context: cli } = context({ [join(STATE, "snapshot.json")]: JSON.stringify(hostile) });
	const shown = await run(["show"], cli);
	assert.equal(shown.exitCode, 0);
	const normalized = structuredClone(SNAPSHOT);
	normalized.providers["gemini-app"]!.windows[0]!.scope = "-b-";
	assert.equal(shown.lines.join("\n"), renderReport({ snapshot: normalized, config: configWith(), names: { "claude-code": "Claude", "gemini-app": "Gemini", antigravity: "Antigravity" }, unavailable: new Map(), notes: [], now: NOW }));
	const json = await run(["show", "--json"], cli);
	assert.deepEqual(JSON.parse(json.lines.join("\n")), JSON.parse(JSON.stringify(normalized)));
});

test("T204 show --refresh は host なしで取得し、gemini-app は snapshot.json に残っている値を出す", async () => {
	const calls: string[] = [];
	const agy = JSON.stringify({ command: { data: { groups: [{ name: "Gemini Models", buckets: [{ window: "weekly", remaining_fraction: 0.5 }] }] } } });
	const { context: cli } = context({ [join(STATE, "snapshot.json")]: JSON.stringify(SNAPSHOT) }, { run: async (command) => (calls.push(command), { stdout: agy }) });
	cli.environment.PI_GEMINI_APP_DIR = join(BASE, "gemini");
	const result = await run(["show", "--refresh", "--json"], cli);
	const snapshot = JSON.parse(result.lines.join("\n"));
	assert.equal(snapshot.providers["gemini-app"].windows[0].remainingPercent, 64);
	assert.equal(snapshot.providers.antigravity.windows[0].remainingPercent, 50);
	assert.deepEqual(calls, ["agy"]);
	assert.ok(!JSON.stringify(result).includes(decoyToken()));
});
