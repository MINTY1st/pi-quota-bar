import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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

test("T305 検証 CLI の browser は未適用キャッシュでの再読込と同時に現行タブへ同じ実拡張の出力を渡し、旧タブでは要約、現行タブでは4社のリングと全枠のポップオーバーを表示する", posixOnly, (testContext) => {
	const browserOnly = verify(testContext, ["run", "browser"]);
	assert.equal(browserOnly.status, 0, browserOnly.stdout + browserOnly.stderr);
	assert.deepEqual(browserOnly.lines, ["ok browser", "verify: 1 passed, 0 failed"]);
	const fullRun = verify(testContext, ["run"]);
	assert.equal(fullRun.status, 0, fullRun.stdout + fullRun.stderr);
	assert.equal(fullRun.lines[fullRun.lines.length - 1], "verify: 6 passed, 0 failed");
});
