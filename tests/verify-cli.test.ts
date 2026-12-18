import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
// @ts-expect-error Verify CLI runs directly under Node.
import { createShelfTab, Failure, verifyBrowserSessions } from "../scripts/verify.mjs";
import type { Snapshot } from "../src/core/model.ts";
import { buildBarScript } from "../src/pi-web/bar.ts";
import { displayNames } from "../src/providers/registry.ts";
import { buildDetailsTable } from "../src/view/details.ts";
import { FakeDom } from "./support/fake-dom.ts";
import { configWith } from "./support/fixtures.ts";

const ROOT = resolve(import.meta.dirname, "..");
const VERIFY = join(ROOT, "scripts", "verify.mjs");
const posixOnly = { skip: process.platform === "win32" };

/** HOME と一時ディレクトリの置き場を空のディレクトリに向けて、検証 CLI を起動する */
function verify(t: { after(callback: () => void): void }, cliArguments: string[], extra: Record<string, string> = {}) {
	const base = mkdtempSync(join(tmpdir(), "qb-verify-test-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const home = join(base, "home");
	const temporary = join(base, "tmp");
	for (const directory of [home, temporary]) rmSync(directory, { recursive: true, force: true });
	spawnSync("mkdir", ["-p", home, temporary]);
	const environment = { PATH: process.env.PATH ?? "", HOME: home, TMPDIR: temporary, ...extra };
	const result = spawnSync(process.execPath, [VERIFY, ...cliArguments], { cwd: ROOT, env: environment, encoding: "utf8", timeout: 280_000 });
	const lines = (result.stdout ?? "").trimEnd().split("\n");
	return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", lines, home, temporary };
}

test("T253 doctor はファイルを書かずに終了コード 0 で終わる", posixOnly, (t) => {
	const result = verify(t, ["doctor"]);
	assert.equal(result.status, 0, result.stdout + result.stderr);
	assert.ok(result.lines.every((line) => line.startsWith("ok ")), result.stdout);
	assert.deepEqual(readdirSync(result.home), []);
	assert.deepEqual(readdirSync(result.temporary), []);
});

test("T254 T257 T258 T260 run は全機能を動かして 0 で終わり、ホームにも一時の置き場にも何も残さず、おとりの値とほかの絶対パスを出さない", posixOnly, (t) => {
	const result = verify(t, ["run"]);
	assert.equal(result.status, 0, result.stdout + result.stderr);
	assert.deepEqual(result.lines.slice(0, 6), ["ok sink", "ok extension", "ok cli", "ok patch", "ok browser", "ok secrets"]);
	assert.equal(result.lines[result.lines.length - 1], "verify: 6 passed, 0 failed");
	assert.deepEqual(readdirSync(result.home), []);
	assert.deepEqual(readdirSync(result.temporary), []);
	const output = result.stdout + result.stderr;
	for (const decoy of ["verifyDecoyToken", "verifyDecoyRefresh", "verifyDecoyCookie", "verify-decoy-session", "verify-decoy-user"]) assert.ok(!output.includes(decoy), decoy);
	assert.doesNotMatch(output, /(^|[\s"'(])\/(home|Users|root|opt|usr|var)\//m);
});

test("T255 run sink は sink だけを動かす", posixOnly, (t) => {
	const result = verify(t, ["run", "sink"]);
	assert.equal(result.status, 0, result.stdout);
	assert.deepEqual(result.lines, ["ok sink", "verify: 1 passed, 0 failed"]);
});

test("T256 知らない機能の名前は、終了コード 2 と機能の一覧を返す", posixOnly, (t) => {
	const result = verify(t, ["run", "nope"]);
	assert.equal(result.status, 2);
	assert.match(result.stdout, /sink, extension, cli, patch, browser, secrets/);
	assert.equal(verify(t, ["bogus"]).status, 2);
});

test("T258 T259 機能が失敗すると FAIL と最後の行の失敗の数と名前を出して 1 で終わり、一時ディレクトリを残さない", posixOnly, (t) => {
	const result = verify(t, ["run", "patch"], { PI_QUOTA_BAR_VERIFY_BREAK: "patch" });
	assert.equal(result.status, 1);
	assert.match(result.lines[0]!, /^FAIL patch: .+/);
	assert.equal(result.lines[result.lines.length - 1], "verify: 0 passed, 1 failed (patch)");
	assert.deepEqual(readdirSync(result.temporary), []);
});

test("T261 run patch は timeline のブロックと共存する適用・再適用・交互の再適用・remove を通す", posixOnly, (t) => {
	const result = verify(t, ["run", "patch"]);
	assert.deepEqual(result.lines, ["ok patch", "verify: 1 passed, 0 failed"]);
});

test("T262 run browser は当てたチャンクのスクリプトをリング・ポップオーバー・固定と解除・復元・不正な文字列で確かめる", posixOnly, (t) => {
	const result = verify(t, ["run", "browser"]);
	assert.deepEqual(result.lines, ["ok browser", "verify: 1 passed, 0 failed"]);
	const broken = verify(t, ["run", "browser"], { PI_QUOTA_BAR_VERIFY_BREAK: "browser" });
	assert.equal(broken.status, 1);
});

function buildReplayFixtures() {
	const now = Date.now();
	const futureReset = 4_071_513_600_000;
	const state = (windows: Array<{ kind: "5h" | "wk"; scope?: string; remainingPercent: number }>) => ({
		status: "ok" as const,
		fetchedAt: now,
		attemptAt: null,
		failures: 0,
		errorCode: null,
		windows: windows.map((entry) => ({ kind: entry.kind, scope: entry.scope, remainingPercent: entry.remainingPercent, resetsAt: futureReset, active: true })),
	});
	const fourSnapshot: Snapshot = {
		v: 1,
		providers: {
			"claude-code": state([{ kind: "5h", remainingPercent: 95 }, { kind: "wk", remainingPercent: 46 }, { kind: "wk", scope: "Fable", remainingPercent: 72 }]),
			"gemini-app": state([{ kind: "5h", remainingPercent: 80 }, { kind: "wk", remainingPercent: 60 }]),
			antigravity: state([{ kind: "wk", scope: "Claude/GPT", remainingPercent: 23 }]),
			"openai-codex": state([{ kind: "5h", remainingPercent: 66 }, { kind: "wk", remainingPercent: 95 }]),
		},
	};
	const names = displayNames();
	const fourDetails = buildDetailsTable(fourSnapshot, configWith(), names, now)!;
	const claudeOnlyDetails = buildDetailsTable({ v: 1, providers: { "claude-code": fourSnapshot.providers["claude-code"]! } }, configWith({ providers: ["claude-code"] }), names, now)!;
	const validEvents = [
		{ kind: "status", key: "command:/quota", text: fourDetails.summary },
		{ kind: "widget", key: "Quota details", lines: fourDetails.lines },
		{ kind: "status", key: "command:/quota", text: null },
		{ kind: "widget", key: "Quota details", lines: null },
	];
	const regressedEvents = [
		{ kind: "status", key: "command:/quota", text: fourDetails.summary },
		{ kind: "widget", key: "Quota details", lines: fourDetails.lines },
		{ kind: "status", key: "command:/quota", text: claudeOnlyDetails.summary },
		{ kind: "widget", key: "Quota details", lines: claudeOnlyDetails.lines },
		{ kind: "status", key: "command:/quota", text: null },
		{ kind: "widget", key: "Quota details", lines: null },
	];
	const makeTabs = () => {
		const cachedChunk = "(self.webpackChunk_N_E=self.webpackChunk_N_E||[]).push([[7177],{}]);";
		const diskChunk = `${cachedChunk}\n/* pi-quota-bar:start */${buildBarScript()}/* pi-quota-bar:end */\n`;
		return {
			cachedTab: createShelfTab(FakeDom, cachedChunk),
			reloadedTab: createShelfTab(FakeDom, cachedChunk),
			currentTab: createShelfTab(FakeDom, diskChunk),
		};
	};
	return { validEvents, regressedEvents, makeTabs };
}

test("T305 検証 CLI の browser は未適用キャッシュでの再読込と同時に現行タブへ同じ実拡張の出力を渡し、旧タブでは要約、現行タブでは4社のリングと全枠のポップオーバーを表示する", posixOnly, (testContext) => {
	const { validEvents, regressedEvents, makeTabs } = buildReplayFixtures();
	const withoutStatusClear = validEvents.filter((event) => !(event.kind === "status" && event.text === null));
	const withoutWidgetClear = validEvents.filter((event) => !(event.kind === "widget" && event.lines === null));
	assert.doesNotThrow(() => verifyBrowserSessions({ breakPending: false }, makeTabs(), validEvents, validEvents));
	for (const badEvents of [regressedEvents, withoutStatusClear, withoutWidgetClear]) {
		assert.throws(() => verifyBrowserSessions({ breakPending: false }, makeTabs(), badEvents, validEvents), Failure);
		assert.throws(() => verifyBrowserSessions({ breakPending: false }, makeTabs(), validEvents, badEvents), Failure);
	}
	const tabsWithLeftoverRing = makeTabs();
	const strayBar = tabsWithLeftoverRing.currentTab.dom.createElement("span");
	strayBar.className = "pi-quota-bar";
	tabsWithLeftoverRing.currentTab.shelf.appendChild(strayBar);
	assert.throws(() => verifyBrowserSessions({ breakPending: false }, tabsWithLeftoverRing, validEvents, validEvents), Failure);

	const browserOnly = verify(testContext, ["run", "browser"]);
	assert.equal(browserOnly.status, 0, browserOnly.stdout + browserOnly.stderr);
	assert.deepEqual(browserOnly.lines, ["ok browser", "verify: 1 passed, 0 failed"]);
	const fullRun = verify(testContext, ["run"]);
	assert.equal(fullRun.status, 0, fullRun.stdout + fullRun.stderr);
	assert.equal(fullRun.lines[fullRun.lines.length - 1], "verify: 6 passed, 0 failed");
});

test("T362 検証 CLI は推定の表示・重複防止・パネル・控えを一巡し、推定の検査失敗も報告する", posixOnly, (testContext) => {
	const broken = verify(testContext, ["run", "extension"], { PI_QUOTA_BAR_VERIFY_BREAK: "extension" });
	assert.equal(broken.status, 1);
	assert.match(broken.stdout, /FAIL extension: .*Fable week \(estimate\).*broken on purpose/);
	const result = verify(testContext, ["run"]);
	assert.equal(result.status, 0, result.stdout + result.stderr);
	assert.deepEqual(result.lines, ["ok sink", "ok extension", "ok cli", "ok patch", "ok browser", "ok secrets", "verify: 6 passed, 0 failed"]);
});

test("T380 browser は新旧タブの印、開いた表と他ウィジェット、破損・消去後の復帰を検証し、異常なら失敗する", posixOnly, (testContext) => {
	const { validEvents, makeTabs } = buildReplayFixtures();
	const stale = makeTabs();
	stale.cachedTab.shelf.setAttribute("data-pi-quota-bar-hidden", "1");
	assert.throws(() => verifyBrowserSessions({ breakPending: false }, stale, validEvents, validEvents), /cached.*mark/i);
	const unmarked = makeTabs();
	const { dom, shelf } = unmarked.currentTab;
	const advance = dom.advance.bind(dom);
	dom.advance = (milliseconds: number) => {
		advance(milliseconds);
		shelf.querySelector(".extension-widget-trigger")?.removeAttribute("data-pi-quota-bar-hidden");
	};
	assert.throws(() => verifyBrowserSessions({ breakPending: false }, unmarked, validEvents, validEvents), /Quota details trigger/);
	const normal = verify(testContext, ["run", "browser"]);
	assert.equal(normal.status, 0, normal.stdout + normal.stderr);
	const broken = verify(testContext, ["run", "browser"], { PI_QUOTA_BAR_VERIFY_BREAK: "browser" });
	assert.equal(broken.status, 1);
	assert.match(broken.stdout, /FAIL browser: .*broken on purpose/);
});
