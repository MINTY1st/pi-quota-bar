import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { configPath, DEFAULT_CONFIG, parseConfig, stateDirectory } from "../src/core/config.ts";

const parsed = (value: unknown) => parseConfig(JSON.stringify(value));

test("T001 設定ファイルが無ければ、すべて既定値で problems は空になる", () => {
	const result = parseConfig(undefined);
	assert.deepEqual(result.config, DEFAULT_CONFIG);
	assert.deepEqual(result.problems, []);
	assert.deepEqual(DEFAULT_CONFIG.providers, ["claude-code", "gemini-app", "antigravity", "openai-codex"]);
	assert.equal(DEFAULT_CONFIG.claudeCode.autoStatusLine, true);
});

test("T002 設定ファイルが JSON として壊れていれば、すべて既定値にして problems に 1 件入れる", () => {
	const result = parseConfig("{ broken");
	assert.deepEqual(result.config, DEFAULT_CONFIG);
	assert.equal(result.problems.length, 1);
	assert.match(result.problems[0]!, /not valid JSON/);
});

test("T003 設定の最上位がオブジェクトでなければ、すべて既定値にして problems に入れる", () => {
	for (const value of [[1], "text", null]) {
		const result = parsed(value);
		assert.deepEqual(result.config, DEFAULT_CONFIG, JSON.stringify(value));
		assert.equal(result.problems.length, 1, JSON.stringify(value));
	}
});

test("T004 locale は ja を採り、fr や数値は en にして problems に入れる", () => {
	assert.equal(parsed({ locale: "ja" }).config.locale, "ja");
	for (const locale of ["fr", 1]) {
		const result = parsed({ locale });
		assert.equal(result.config.locale, "en");
		assert.match(result.problems.join("\n"), /locale/);
	}
});

test("T005 providers は書かれた順序を保ち、書かれなかったプロバイダを含めない", () => {
	assert.deepEqual(parsed({ providers: ["antigravity", "claude-code"] }).config.providers, ["antigravity", "claude-code"]);
});

test("T006 providers の知らない id と重複を捨て、捨てた id を problems に入れる", () => {
	const result = parsed({ providers: ["gemini-app", "codex", "gemini-app", 3] });
	assert.deepEqual(result.config.providers, ["gemini-app"]);
	const text = result.problems.join("\n");
	assert.match(text, /codex/);
	assert.match(text, /gemini-app/);
	assert.equal(result.problems.length, 3);
});

test("T007 providers が空の配列なら、表示するプロバイダは 0 個になる", () => {
	const result = parsed({ providers: [] });
	assert.deepEqual(result.config.providers, []);
	assert.deepEqual(result.problems, []);
});

test("T008 refreshIntervalSec は 60 と 3600 を採り、範囲の外と数でない値は 300 にして problems に入れる", () => {
	assert.equal(parsed({ refreshIntervalSec: 60 }).config.refreshIntervalSec, 60);
	assert.equal(parsed({ refreshIntervalSec: 3600 }).config.refreshIntervalSec, 3600);
	for (const value of [59, 3601, "120", 90.5]) {
		const result = parsed({ refreshIntervalSec: value });
		assert.equal(result.config.refreshIntervalSec, 300, String(value));
		assert.deepEqual(result.problems, ["config: refreshIntervalSec must be 60-3600; using 300"]);
	}
});

test("T009 staleAfterSec・antigravity.timeoutSec も、範囲の端を採り、外を既定値にする", () => {
	assert.equal(parsed({ staleAfterSec: 60 }).config.staleAfterSec, 60);
	assert.equal(parsed({ staleAfterSec: 86400 }).config.staleAfterSec, 86400);
	assert.equal(parsed({ staleAfterSec: 59 }).config.staleAfterSec, 1800);
	assert.equal(parsed({ staleAfterSec: 86401 }).config.staleAfterSec, 1800);
	assert.equal(parsed({ antigravity: { timeoutSec: 5 } }).config.antigravity.timeoutSec, 5);
	assert.equal(parsed({ antigravity: { timeoutSec: 120 } }).config.antigravity.timeoutSec, 120);
	const outside = parsed({ antigravity: { timeoutSec: 4 } });
	assert.equal(outside.config.antigravity.timeoutSec, 30);
	assert.match(outside.problems.join("\n"), /antigravity\.timeoutSec/);
	assert.equal(parsed({ antigravity: { timeoutSec: 121 } }).config.antigravity.timeoutSec, 30);
});

test("T010 ring は lowest と first だけを採る", () => {
	assert.equal(parsed({ ring: "first" }).config.ring, "first");
	assert.equal(parsed({ ring: "lowest" }).config.ring, "lowest");
	const result = parsed({ ring: "highest" });
	assert.equal(result.config.ring, "lowest");
	assert.match(result.problems.join("\n"), /ring/);
});

test("T011 antigravity.command は名前と絶対パスを採り、不正な値を既定値にして problems に入れる", () => {
	for (const command of ["agy", "agy-2.exe", "/opt/agy/bin/agy", "C:\\Tools\\agy.exe"]) {
		assert.equal(parsed({ antigravity: { command } }).config.antigravity.command, command, command);
	}
	for (const command of ["", "agy\nrm", "agy\u0000", "./agy", "../agy", `/${"a".repeat(260)}`, "agy; touch x", 3]) {
		const result = parsed({ antigravity: { command } });
		assert.equal(result.config.antigravity.command, "agy", JSON.stringify(command));
		assert.match(result.problems.join("\n"), /antigravity\.command/);
	}
});

test("T012 geminiApp.packageDir は絶対パスと null だけを採り、相対パスを null にして problems に入れる", () => {
	const absolute = join("/", "opt", "pi-gemini-app");
	assert.equal(parsed({ geminiApp: { packageDir: absolute } }).config.geminiApp.packageDir, absolute);
	assert.equal(parsed({ geminiApp: { packageDir: null } }).config.geminiApp.packageDir, null);
	const relative = parsed({ geminiApp: { packageDir: "node_modules/pi-gemini-app" } });
	assert.equal(relative.config.geminiApp.packageDir, null);
	assert.match(relative.problems.join("\n"), /geminiApp\.packageDir/);
});

test("T013 設定の場所は PI_QUOTA_BAR_CONFIG、XDG_CONFIG_HOME、ホームの .config の順に決まる", () => {
	const home = join("/", "home-dir");
	assert.equal(configPath({ PI_QUOTA_BAR_CONFIG: join("/", "c.json"), XDG_CONFIG_HOME: join("/", "xdg") }, home), join("/", "c.json"));
	assert.equal(configPath({ XDG_CONFIG_HOME: join("/", "xdg") }, home), join("/", "xdg", "pi-quota-bar", "config.json"));
	assert.equal(configPath({ PI_QUOTA_BAR_CONFIG: "", XDG_CONFIG_HOME: "" }, home), join(home, ".config", "pi-quota-bar", "config.json"));
});

test("T014 状態のディレクトリは PI_QUOTA_BAR_STATE_DIR、XDG_STATE_HOME、ホームの .local/state の順に決まる", () => {
	const home = join("/", "home-dir");
	assert.equal(stateDirectory({ PI_QUOTA_BAR_STATE_DIR: join("/", "s"), XDG_STATE_HOME: join("/", "xs") }, home), join("/", "s"));
	assert.equal(stateDirectory({ XDG_STATE_HOME: join("/", "xs") }, home), join("/", "xs", "pi-quota-bar"));
	assert.equal(stateDirectory({}, home), join(home, ".local", "state", "pi-quota-bar"));
});

test("T015 enabled・webPatch・statusText・claudeCode.autoStatusLine は boolean だけを採る", () => {
	const flipped = parsed({ enabled: false, webPatch: false, statusText: false, claudeCode: { autoStatusLine: false } });
	assert.equal(flipped.config.enabled, false);
	assert.equal(flipped.config.webPatch, false);
	assert.equal(flipped.config.statusText, false);
	assert.equal(flipped.config.claudeCode.autoStatusLine, false);
	assert.deepEqual(flipped.problems, []);
	const wrong = parsed({ enabled: "no", webPatch: 0, statusText: null, claudeCode: { autoStatusLine: "false" } });
	assert.equal(wrong.config.enabled, true);
	assert.equal(wrong.config.webPatch, true);
	assert.equal(wrong.config.statusText, true);
	assert.equal(wrong.config.claudeCode.autoStatusLine, true);
	assert.equal(wrong.problems.length, 4);
});
