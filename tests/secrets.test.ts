import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createCollector } from "../src/core/collector.ts";
import { configWith, decoyToken, NOW } from "./support/fixtures.ts";
import { createFileAccess } from "../src/core/files.ts";
import { readSnapshot, writeSnapshot } from "../src/core/store.ts";
import { createExtension } from "../src/extension.ts";
import { ADAPTERS, displayNames } from "../src/providers/registry.ts";
import { run } from "../src/cli.ts";
import { command, fakeHost, fakeSession, settle } from "./support/extension-harness.ts";
import { runSink, statusLineInput } from "./support/sink.ts";

const SOURCE = resolve(import.meta.dirname, "..", "src");
// 秘密の値の形をソースに書かないよう、実行時に組み立てる
const DECOYS = {
	token: decoyToken(),
	refresh: ["1", "//", "0decoyRefreshValue99"].join(""),
	cookie: ["SID", "=", "decoyCookieValue42"].join(""),
	sessionId: "decoy-session-5f1c",
	userPath: ["", "home", "decoy-user", "project"].join("/"),
};

function sandbox(t: { after(callback: () => void): void }) {
	const root = mkdtempSync(join(tmpdir(), "qb-secrets-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	return root;
}

function allFiles(directory: string): string {
	return readdirSync(directory, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
		.join("\n");
}

const assertNoDecoys = (text: string, label: string) => {
	for (const [name, value] of Object.entries(DECOYS)) assert.ok(!text.includes(value), `${label}: ${name}`);
	assert.ok(!text.includes("decoyTokenValue"), `${label}: token fragment`);
};

function extensionWith(state: string) {
	const files = createFileAccess();
	const geminiDirectory = join(state, "..", "gemini");
	files.write(join(geminiDirectory, "package.json"), JSON.stringify({ name: "pi-gemini-app" }));
	const failure = Object.assign(new Error(`upstream said Bearer ${DECOYS.token} ${DECOYS.cookie}`), { code: `Bearer ${DECOYS.token}` });
	const config = configWith();
	const collector = createCollector({
		adapters: ADAPTERS,
		config: () => config,
		now: () => NOW,
		store: { read: () => readSnapshot(files, state), write: (snapshot) => writeSnapshot(files, state, snapshot) },
		context: {
			environment: { PI_GEMINI_APP_DIR: geminiDirectory },
			homeDirectory: join(state, "..", "home"),
			stateDirectory: state,
			readFile: (path, maxBytes) => files.read(path, maxBytes),
			run: async () => {
				throw Object.assign(new Error(`agy: ${DECOYS.refresh} ${DECOYS.userPath}`), { code: "EFAILED", stderr: DECOYS.cookie });
			},
			importModule: async (path) => (path.endsWith("quota.mjs") ? { decodeUsageInfo: () => ({ usageRows: [] }) } : { fetchGoogleUsageInfo: async () => Promise.reject(failure) }),
			request: async () => Promise.reject(failure),
		},
	});
	const host = fakeHost();
	createExtension({
		files,
		stateDirectory: state,
		loadConfig: () => ({ config, problems: [] }),
		now: () => NOW,
		environment: {},
		cwd: state,
		piWebDirectory: undefined,
		execPath: "/usr/bin/node",
		sinkPath: "/opt/pi-quota-bar/src/providers/statusline-sink.mjs",
		names: displayNames(),
		collector: () => collector,
		timers: { setTimeout: () => undefined, clearTimeout: () => {} },
	})(host as never);
	return host;
}

test("T229 おとりのトークン・例外・標準エラーで一巡させた後、ステータス・通知・状態のファイルにおとりの値が現れない", async (t) => {
	const state = join(sandbox(t), "state");
	const host = extensionWith(state);
	const session = fakeSession({ token: DECOYS.token, providers: ["claude-code", "gemini-app"] });
	await host.emit("session_start", session.context);
	await settle();
	await command(host, "refresh", session.context);
	await command(host, "", session.context);
	const shown = [...session.statuses.map(([, text]) => text ?? ""), ...session.notices.map(([message]) => message)].join("\n");
	assert.match(shown, /Gemini · could not refresh \(GEMINI_FETCH_FAILED\)|Not shown/);
	assert.match(shown, /AGY_FAILED/);
	assert.match(shown, /CODEX_FETCH_FAILED/);
	assertNoDecoys(shown, "UI");
	assertNoDecoys(allFiles(state), "state");
});

test("T230 おとりの session_id・transcript_path・cwd を sink に渡した後、状態のファイルにそれらが現れない", (t) => {
	const state = join(sandbox(t), "state");
	const input = statusLineInput({ five_hour: { used_percentage: 12, resets_at: 1_765_446_380 } }, { sessionId: DECOYS.sessionId, transcriptPath: `${DECOYS.userPath}/t.jsonl`, cwd: DECOYS.userPath });
	runSink(input, { PI_QUOTA_BAR_STATE_DIR: state, PATH: process.env.PATH });
	const text = allFiles(state);
	assert.match(text, /five_hour/);
	assertNoDecoys(text, "sink");
});

const keysOf = (value: unknown, path = ""): string[] => {
	if (typeof value !== "object" || value === null) return [];
	return Object.entries(value).flatMap(([key, inner]) => {
		const here = Array.isArray(value) ? `${path}[]` : `${path}.${key}`;
		return [...(Array.isArray(value) ? [] : [here]), ...keysOf(inner, here)];
	});
};

test("T231 snapshot.json と claude-code.json のキーは、データモデルにあるものだけである", async (t) => {
	const state = join(sandbox(t), "state");
	runSink(statusLineInput({ five_hour: { used_percentage: 12, resets_at: 1_765_446_380 } }), { PI_QUOTA_BAR_STATE_DIR: state, PATH: process.env.PATH });
	const host = extensionWith(state);
	const session = fakeSession({ token: DECOYS.token });
	await host.emit("session_start", session.context);
	await settle();
	const sink = new Set(keysOf(JSON.parse(readFileSync(join(state, "claude-code.json"), "utf8"))).map((key) => key.replace(/^\.limits\.[a-z0-9_]+/, ".limits.<key>")));
	assert.deepEqual([...sink].sort(), [".limits", ".limits.<key>", ".limits.<key>.resetsAt", ".limits.<key>.used", ".observedAt", ".v"]);
	const snapshot = new Set(keysOf(JSON.parse(readFileSync(join(state, "snapshot.json"), "utf8"))).map((key) => key.replace(/^\.providers\.[a-z-]+/, ".providers.<id>")));
	const allowed = new Set([".v", ".providers", ...["", ".status", ".fetchedAt", ".attemptAt", ".failures", ".errorCode", ".windows", ".windows[].kind", ".windows[].scope", ".windows[].remainingPercent", ".windows[].resetsAt", ".windows[].active"].map((key) => `.providers.<id>${key}`)]);
	for (const key of snapshot) assert.ok(allowed.has(key), key);
});

function sourceFiles(): Array<{ name: string; text: string }> {
	return readdirSync(SOURCE, { recursive: true }).map(String).filter((name) => /\.(ts|mjs)$/.test(name)).map((name) => ({ name: name.split("\\").join("/"), text: readFileSync(join(SOURCE, name), "utf8") }));
}

test("T232 T299 src のコードは資格情報のファイルと Cookie を参照せず、通信の API を使うのは core/http.ts だけである", () => {
	for (const { name, text } of sourceFiles()) {
		for (const word of ["auth.json", ".credentials", "Cookie"]) assert.ok(!text.includes(word), `${name}: ${word}`);
		if (name === "core/http.ts") continue;
		// 式の中で呼ぶ fetch( だけを探す（アダプタの fetch メソッドの宣言と .fetch( の呼び出しは除く）
		assert.doesNotMatch(text, /(?:[=(,;!?&|]|\breturn|\bawait)[ \t]*fetch\(/, name);
		assert.doesNotMatch(text, /globalThis\.fetch|XMLHttpRequest|WebSocket/, name);
		assert.doesNotMatch(text, /node:(http|https|http2|net)\b/, name);
	}
});

test("T299 src に書いた送り先の URL は、OpenAI の使用量の 1 つだけである", () => {
	const urls = sourceFiles().flatMap(({ name, text }) => [...text.matchAll(/https?:\/\/[^\s"'`]+/g)].map((match) => `${name} ${match[0]}`));
	const requested = urls.filter((entry) => !/ (https:\/\/api\.openai\.com\/auth)$/.test(entry));
	assert.deepEqual(requested, ["providers/openai-codex.ts https://chatgpt.com/backend-api/wham/usage"]);
});

test("T233 child_process を使うのは run の実装（core/run.ts）だけで、exec・execSync・shell: true を使わない", () => {
	const users = sourceFiles().filter(({ text }) => /child_process/.test(text)).map(({ name }) => name);
	assert.deepEqual(users, ["core/run.ts"]);
	for (const { name, text } of sourceFiles()) assert.doesNotMatch(text, /(?<!\.)\bexec\(|execSync\(|shell:\s*true/, name);
});

test("T234 /quota と CLI の show は、スナップショットのエラーコードの欄に直接書いたおとりの値を出さない", async (t) => {
	const root = sandbox(t);
	const state = join(root, "state");
	const files = createFileAccess();
	const raw = { v: 1, providers: { antigravity: { status: "error", fetchedAt: NOW, attemptAt: NOW, failures: 1, errorCode: `token=${DECOYS.token}`, windows: [{ kind: "wk", scope: DECOYS.cookie, remainingPercent: 5, resetsAt: null, active: true }] } } };
	files.write(join(state, "snapshot.json"), JSON.stringify(raw));
	const shown = await run(["show"], { files, environment: { PI_QUOTA_BAR_STATE_DIR: state, PI_QUOTA_BAR_CONFIG: join(root, "none.json") }, cwd: root, execPath: process.execPath, homeDirectory: root, now: () => NOW, run: async () => ({ stdout: "" }), importModule: async () => ({}) });
	const json = await run(["show", "--json"], { files, environment: { PI_QUOTA_BAR_STATE_DIR: state, PI_QUOTA_BAR_CONFIG: join(root, "none.json") }, cwd: root, execPath: process.execPath, homeDirectory: root, now: () => NOW, run: async () => ({ stdout: "" }), importModule: async () => ({}) });
	assertNoDecoys([...shown.lines, ...json.lines].join("\n"), "cli");
	assert.match(shown.lines.join("\n"), /UNKNOWN/);
	const host = extensionWith(state);
	const session = fakeSession();
	await command(host, "", session.context);
	assertNoDecoys(session.notices.map(([message]) => message).join("\n"), "/quota");
});

test("T359 推定の処理は core と Node だけを使い、ブラウザーは外部依存なし。通信やコマンド、認証情報を追加しない", () => {
	const files = sourceFiles();
	const scoped = files.find(({ name }) => name === "providers/claude-scoped.ts");
	assert.ok(scoped);
	const imports = [...scoped.text.matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g)];
	for (const [, specifier] of imports) assert.match(specifier, /^(?:node:crypto$|\.\.\/core\/)/);
	const bar = files.find(({ name }) => name === "pi-web/bar.ts");
	assert.ok(bar);
	assert.doesNotMatch(bar.text, /^\s*import\s|\bimport\s*\(/m);
	const access = files.flatMap(({ name, text }) => {
		assert.doesNotMatch(text, /auth\.json|\.credentials|["']\/usage\b/, name);
		const matches = text.match(/\b(?:context\.(?:request|run)|execFile|spawn|(?<!\.)fetch)\s*\(/g) ?? [];
		return matches.map((call) => name + ":" + call);
	});
	assert.deepEqual(access.sort(), [
		"core/adapter.ts:fetch(", "core/http.ts:fetch(", "core/run.ts:execFile(",
		"providers/antigravity.ts:context.run(", "providers/openai-codex.ts:context.request(",
	]);
});
