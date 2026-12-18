#!/usr/bin/env node
// pi-quota-bar の検証 CLI。利用者と Pi が触る入口（sink・拡張・CLI・Pi Web のチャンク・ブラウザーのスクリプト）を通して振る舞いを確かめる。
// 使い方: node scripts/verify.mjs doctor | run [sink|extension|cli|patch|browser|secrets]
// 非対話で、ネットワークを使わない。一時ディレクトリの外（利用者のホーム・設定・状態・Pi Web）には触れない。
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FEATURES = ["sink", "extension", "cli", "patch", "browser", "secrets"];
const SINK = join(ROOT, "src", "providers", "statusline-sink.mjs");
const CLI = join(ROOT, "src", "cli.ts");
const CHUNK = "(self.webpackChunk_N_E=self.webpackChunk_N_E||[]).push([[7177],{}]);";
const MARKER_START = "/* pi-quota-bar:start */";
const MARKER_END = "/* pi-quota-bar:end */";
const EXPECTED_SUMMARY = "Quota: Claude 46% · Gemini 60% · Antigravity 23% · OpenAI 66%";
const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
/** ChatGPT の wham/usage の応答の形（手元で実際に返った形から、アカウントの欄を除いたもの） */
const CODEX_USAGE = {
	plan_type: "plus",
	rate_limit: {
		allowed: true,
		limit_reached: false,
		primary_window: { used_percent: 34, limit_window_seconds: 18_000, reset_after_seconds: 16_622, reset_at: 4_070_908_800 },
		secondary_window: { used_percent: 5, limit_window_seconds: 604_800, reset_after_seconds: 603_422, reset_at: 4_071_513_600 },
	},
	code_review_rate_limit: null,
	additional_rate_limits: null,
};

// 秘密の値の形をソースに書かないよう、実行時に組み立てる
const DECOYS = {
	token: ["ya", "29.", "verifyDecoyToken", "Q7xZ"].join(""),
	codexToken: ["ey", "Jverify", ".", "decoyCodexToken", ".", "sig"].join(""),
	refresh: ["1", "//", "0verifyDecoyRefresh"].join(""),
	cookie: ["SID", "=", "verifyDecoyCookie"].join(""),
	sessionId: "verify-decoy-session-91ab",
	userPath: ["", "home", "verify-decoy-user", "work"].join("/"),
};

class Failure extends Error {}

/** 期待を確かめる。PI_QUOTA_BAR_VERIFY_BREAK で指定された機能では、最初の期待だけをわざと外す */
function expect(context, condition, reason) {
	if (context.breakPending) {
		context.breakPending = false;
		throw new Failure(`${reason} (broken on purpose by PI_QUOTA_BAR_VERIFY_BREAK)`);
	}
	if (!condition) throw new Failure(reason);
}

function run(command, commandArguments, options = {}) {
	const result = spawnSync(command, commandArguments, { encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024, ...options });
	return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function writeFile(path, content, mode) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	if (mode !== undefined) chmodSync(path, mode);
}

const readText = (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);

/** 偽の agy。手元の agy usage --json と同じ形を出し、標準エラーにはおとりの値を出す */
function fakeAgy(path) {
	const output = {
		status: "SUCCESS",
		command: { name: "usage", data: { groups: [
			{ name: "Gemini Models", buckets: [{ window: "weekly", remaining_fraction: 0.5, reset_time: "2099-01-01T00:00:00Z" }, { window: "5h", disabled: true, remaining_fraction: 1 }] },
			{ name: "Claude and GPT models", buckets: [{ window: "weekly", remaining_fraction: 0.2336, reset_time: "2099-01-02T00:00:00Z" }, { window: "5h", remaining_fraction: 1 }] },
		] } },
	};
	const script = `#!${process.execPath}\nprocess.stderr.write(${JSON.stringify(`warning ${DECOYS.cookie} ${DECOYS.refresh}\n`)});\nprocess.stdout.write(${JSON.stringify(`${JSON.stringify(output)}\n`)});\n`;
	writeFile(path, script, 0o755);
}

/** 偽の pi-gemini-app。/gemini-quota と同じ 2 つの関数だけを持つ */
function fakeGeminiPackage(directory) {
	writeFile(join(directory, "package.json"), JSON.stringify({ name: "pi-gemini-app", version: "0.1.17" }));
	writeFile(join(directory, "src", "gateway", "quota-transport.mjs"), "export async function fetchGoogleUsageInfo(token, options) {\n\tif (typeof token !== \"string\" || !token || !options || options.timeoutMs !== 12000) throw Object.assign(new Error(\"bad call\"), { code: \"QUOTA_BAD_CALL\" });\n\treturn { payload: \"usage\" };\n}\n");
	const rows = [{ label: "5 hours", providerPercent: 20, providerTimestamp: "2099-01-01T05:00:00Z", groupType: 1 }, { label: "Weekly", providerPercent: 40, providerTimestamp: "2099-01-07T00:00:00Z", groupType: 2 }];
	writeFile(join(directory, "src", "gateway", "quota.mjs"), `export function decodeUsageInfo(payload) {\n\treturn payload === "usage" ? { usageRows: ${JSON.stringify(rows)} } : { usageRows: [] };\n}\n`);
}

function fakePiWeb(directory, content = CHUNK) {
	writeFile(join(directory, "package.json"), JSON.stringify({ name: "@agegr/pi-web", version: "0.22.0" }));
	writeFile(join(directory, ".next", "static", "chunks", "app", "layout-a1b2c3.js"), content);
	writeFile(join(directory, ".next", "static", "chunks", "app", "page-a1b2c3.js"), CHUNK);
	return join(directory, ".next", "static", "chunks", "app", "layout-a1b2c3.js");
}

function statusLineInput(limits) {
	return JSON.stringify({ session_id: DECOYS.sessionId, transcript_path: `${DECOYS.userPath}/t.jsonl`, cwd: DECOYS.userPath, model: { id: "model" }, ...(limits === undefined ? {} : { rate_limits: limits }) });
}

const LIMITS = { five_hour: { used_percentage: 5, resets_at: 4_070_908_800 }, seven_day: { used_percentage: 54, resets_at: 4_071_513_600 }, seven_day_fable: { used_percentage: 28, resets_at: 4_071_513_600 } };

/** 実行ごとの一時ディレクトリと、子プロセスに渡す環境 */
function createSandbox(context) {
	const root = mkdtempSync(join(tmpdir(), "pi-quota-bar-verify-"));
	context.cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const home = join(root, "home");
	const state = join(root, "state");
	mkdirSync(home, { recursive: true });
	fakeAgy(join(root, "bin", "agy"));
	fakeGeminiPackage(join(root, "gemini"));
	const environment = {
		PATH: process.env.PATH,
		HOME: home,
		USERPROFILE: home,
		XDG_CONFIG_HOME: join(root, "config"),
		XDG_STATE_HOME: join(root, "xdg-state"),
		PI_QUOTA_BAR_STATE_DIR: state,
		PI_CLAUDE_CODE_CONFIG_DIR: DECOYS.userPath,
		PI_CODING_AGENT_DIR: join(root, "agent"),
		PI_QUOTA_BAR_CONFIG: join(root, "config.json"),
	};
	writeConfig(root, join(root, "bin", "agy"));
	return { root, home, state, environment };
}

function writeConfig(root, agy) {
	writeFile(join(root, "config.json"), JSON.stringify({ antigravity: { command: agy, timeoutSec: 20 }, geminiApp: { packageDir: join(root, "gemini") } }));
}

function sandboxOf(context) {
	context.sandbox ??= createSandbox(context);
	return context.sandbox;
}

function record(context, ...texts) {
	context.collected.push(...texts.filter((text) => typeof text === "string"));
}

function checkSink(context) {
	const box = sandboxOf(context);
	const file = join(box.state, "claude-code.json");
	const first = run(process.execPath, [SINK], { input: statusLineInput(LIMITS), env: box.environment });
	record(context, first.stdout, first.stderr);
	expect(context, first.status === 0 && first.stdout === "" && first.stderr === "", "the sink must exit with 0 and print nothing");
	const written = JSON.parse(readText(file) ?? "{}");
	expect(context, JSON.stringify(Object.keys(written).sort()) === '["limits","observedAt","v"]', "the state file must hold only v, observedAt and limits");
	expect(context, Object.keys(written.limits ?? {}).length === 3 && written.limits.seven_day?.used === 54, "the state file must hold the three limits");
	const before = readText(file);
	const empty = run(process.execPath, [SINK], { input: statusLineInput(undefined), env: box.environment });
	expect(context, empty.status === 0 && readText(file) === before, "input without rate_limits must keep the state file");
	const broken = run(process.execPath, [SINK], { input: "{ broken", env: box.environment });
	expect(context, broken.status === 0 && broken.stdout === "" && broken.stderr === "", "broken input must exit with 0 and print nothing");
}

/** 拡張を子プロセスで読み込み、偽の Pi で一巡させる。index.ts は読み込み時に環境と作業ディレクトリを読むので、場面ごとに別のプロセスにする */
function extensionRun(context, cwd, environment) {
	const box = sandboxOf(context);
	if (readText(join(box.state, "claude-code.json")) === undefined) run(process.execPath, [SINK], { input: statusLineInput(LIMITS), env: box.environment });
	const result = run(process.execPath, [fileURLToPath(import.meta.url), "__extension"], { cwd, env: environment ?? box.environment });
	record(context, result.stdout, result.stderr);
	try {
		return JSON.parse(result.stdout.trim().split("\n").pop() ?? "");
	} catch {
		throw new Failure(`the extension run did not finish (exit ${result.status})`);
	}
}

async function emitFableTurn(handlers, context) {
	const fixture = JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "scoped-weekly-limit.contract.json"), "utf8"));
	const { diagnostic, responseModel } = fixture.valid;
	const observedAt = Date.now();
	const resetsAt = diagnostic.details.resetsAt + Math.floor((observedAt - diagnostic.details.observedAt) / 1000);
	const scoped = { ...diagnostic, timestamp: observedAt, details: { ...diagnostic.details, observedAt, resetsAt } };
	const message = { role: "assistant", provider: "claude-code", stopReason: "stop", model: responseModel, diagnostics: [scoped], sessionId: DECOYS.sessionId };
	await handlers.turn_end({ type: "turn_end", message }, context);
	return resetsAt;
}

async function extensionChild() {
	const handlers = {};
	const commands = {};
	const statuses = [];
	const widgets = [];
	const events = [];
	const notices = [];
	// ネットワークを使わないよう、拡張が読み込まれる前に fetch を偽物にする。使用量の URL にだけ答え、ほかは通信の失敗にする
	const requests = [];
	globalThis.fetch = async (url, init) => {
		requests.push({ url: String(url), bearer: new Headers(init?.headers).get("authorization") === `Bearer ${DECOYS.codexToken}`, redirect: init?.redirect ?? null });
		if (String(url) !== CODEX_USAGE_URL) throw new TypeError("offline");
		return new Response(JSON.stringify(CODEX_USAGE), { status: 200, headers: { "content-type": "application/json" } });
	};
	const module = await import(pathToFileURL(join(ROOT, "src", "index.ts")).href);
	module.default({ on: (event, handler) => (handlers[event] = handler), registerCommand: (name, options) => (commands[name] = options) });
	const context = {
		hasUI: true,
		ui: {
			setStatus: (key, text) => {
				const value = text ?? null;
				statuses.push([key, value]);
				events.push({ kind: "status", key, text: value });
			},
			setWidget: (key, lines) => {
				const value = lines === undefined ? null : [...lines];
				widgets.push([key, value]);
				events.push({ kind: "widget", key, lines: value });
			},
			notify: (message, type) => notices.push([message, type ?? null]),
		},
		modelRegistry: { getProvider: (id) => (["claude-code", "gemini-app"].includes(id) ? { id } : undefined), getApiKeyForProvider: async (id) => (id === "openai-codex" ? DECOYS.codexToken : DECOYS.token) },
	};
	await handlers.session_start({}, context);
	await commands.quota.handler("refresh", context);
	const resetsAt = await emitFableTurn(handlers, context);
	await commands.quota.handler("refresh", context);
	await new Promise((done) => setTimeout(done, 100));
	await commands.quota.handler("", context);
	const statusLine = process.env.PI_CLAUDE_CODE_STATUS_LINE_COMMAND ?? "";
	await handlers.session_shutdown({}, context);
	process.stdout.write(`${JSON.stringify({ commands: Object.keys(commands), statusLine, statuses, widgets, events, notices, requests, resetsAt })}\n`);
	process.exit(0);
}

const lastStatus = (outcome) => outcome.statuses.filter(([key, text]) => key === "command:/quota" && text !== null).pop()?.[1];

function recordOutcome(context, outcome) {
	const widgetTexts = (outcome.widgets ?? []).flatMap(([key, lines]) => [key, ...(lines ?? [])]);
	context.notices.push(...outcome.notices.map(([message]) => message), ...outcome.statuses.map(([, text]) => text ?? ""), ...widgetTexts);
}

function scopedDetails(context) {
	const box = sandboxOf(context);
	const directory = join(box.root, "pi-web-estimate");
	fakePiWeb(directory);
	const limits = { five_hour: LIMITS.five_hour, seven_day: LIMITS.seven_day };
	const setLimits = (values) => run(process.execPath, [SINK], { input: statusLineInput(values), env: box.environment });
	setLimits(limits);
	try {
		const outcome = extensionRun(context, directory);
		recordOutcome(context, outcome);
		const lines = outcome.widgets.filter(([key, rows]) => key === "Quota details" && rows !== null).at(-1)?.[1] ?? [];
		const utc = new Date(outcome.resetsAt * 1000).toISOString().slice(0, 19).replace("T", " ");
		expect(context, lines.includes(`  Fable week (estimate) | 58% | ${utc}`), "Quota details must include Fable week (estimate) with its remaining share and reset");
		expect(context, lastStatus(outcome) === EXPECTED_SUMMARY && lines[0] === EXPECTED_SUMMARY, "the estimate must not change the summary");
		const report = outcome.notices.at(-1)?.[0] ?? "";
		expect(context, /Fable week \(estimate\) +58%/.test(report), "/quota must show the estimated Fable week");
		return lines;
	} finally {
		setLimits(LIMITS);
	}
}

function checkExtension(context) {
	const box = sandboxOf(context);
	context.scopedLines = scopedDetails(context);
	const outcome = extensionRun(context, box.root);
	recordOutcome(context, outcome);
	expect(context, outcome.commands.includes("quota"), "/quota must be registered");
	expect(context, outcome.statusLine.includes("statusline-sink.mjs"), "PI_CLAUDE_CODE_STATUS_LINE_COMMAND must point to the sink");
	expect(context, lastStatus(outcome) === EXPECTED_SUMMARY, `the status line must read "${EXPECTED_SUMMARY}"`);
	const report = outcome.notices.map(([message]) => message).pop() ?? "";
	expect(context, /Claude ·[\s\S]*Fable Week +72%[\s\S]*Gemini ·[\s\S]*Week +60%[\s\S]*Antigravity ·[\s\S]*Claude\/GPT Week +23%[\s\S]*OpenAI ·[\s\S]*5h +66%[\s\S]*Week +95%/.test(report), "/quota must list the windows of the four providers");
	expect(context, !report.includes("Fable week (estimate)"), "a reported Fable week must suppress the estimate");
	const sent = outcome.requests ?? [];
	expect(context, sent.length >= 1 && sent.every((request) => request.url === CODEX_USAGE_URL && request.bearer && request.redirect === "error"), "the only request must be the OpenAI usage URL, with the openai-codex token and without following redirects");
	writeConfig(box.root, join(box.root, "bin", "missing-agy"));
	const withoutAgy = extensionRun(context, box.root);
	writeConfig(box.root, join(box.root, "bin", "agy"));
	recordOutcome(context, withoutAgy);
	expect(context, lastStatus(withoutAgy) === "Quota: Claude 46% · Gemini 60% · OpenAI 66%", "without agy, Antigravity must be left out and the others shown");
}

const cli = (box, cliArguments, cwd) => run(process.execPath, [CLI, ...cliArguments], { cwd: cwd ?? box.root, env: box.environment });

function checkCli(context) {
	const box = sandboxOf(context);
	const raw = { v: 1, providers: { "gemini-app": { status: "ok", fetchedAt: 1_765_430_000_000, attemptAt: null, failures: 0, errorCode: "bad code", windows: [{ kind: "5h", scope: "<b>", remainingPercent: 500, resetsAt: null, active: true }] } } };
	const saved = readText(join(box.state, "snapshot.json"));
	writeFile(join(box.state, "snapshot.json"), JSON.stringify(raw));
	const shown = cli(box, ["show", "--json"]);
	if (saved !== undefined) writeFile(join(box.state, "snapshot.json"), saved);
	record(context, shown.stdout, shown.stderr);
	const window = JSON.parse(shown.stdout || "{}").providers?.["gemini-app"]?.windows?.[0];
	expect(context, shown.status === 0 && window?.scope === "-b-" && window?.remainingPercent === 100, "show --json must print the normalized snapshot");
	const wrong = cli(box, ["bogus"]);
	expect(context, wrong.status === 2 && wrong.stdout.startsWith("Usage: "), "a wrong argument must print the usage and exit with 2");
	const other = join(box.root, "not-pi-web");
	writeFile(join(other, "package.json"), JSON.stringify({ name: "something-else" }));
	writeFile(join(other, ".next", "static", "chunks", "app", "layout-a1b2c3.js"), CHUNK);
	const refused = cli(box, ["web", "apply", "--dir", other]);
	record(context, refused.stdout, refused.stderr);
	expect(context, refused.status === 1 && readText(join(other, ".next", "static", "chunks", "app", "layout-a1b2c3.js")) === CHUNK, "web apply must refuse a directory that is not Pi Web and write nothing");
}

async function timelineFunctions() {
	return import(pathToFileURL(join(ROOT, "tests", "support", "timeline-patch.ts")).href);
}

async function checkPatch(context) {
	const box = sandboxOf(context);
	const timeline = await timelineFunctions();
	const block = "\n;(function(){/* timeline */})();\n";
	const original = timeline.timelinePatchText(CHUNK, block);
	const directory = join(box.root, "pi-web");
	const layout = fakePiWeb(directory, original);
	const applied = cli(box, ["web", "apply", "--dir", directory]);
	record(context, applied.stdout, applied.stderr);
	const content = readText(layout) ?? "";
	expect(context, applied.status === 0 && content.startsWith(CHUNK) && content.includes(MARKER_START) && content.includes(timeline.TIMELINE_START), "web apply must add the block beside the timeline block");
	context.patchedChunk = content;
	cli(box, ["web", "apply", "--dir", directory]);
	expect(context, readText(layout) === content, "a second web apply must not change a byte");
	const changes = [];
	for (let round = 0; round < 3; round += 1) changes.push(alternate(box, directory, layout, timeline, block));
	expect(context, changes.slice(1).every((changed) => !changed), "alternating re-application must settle from the second round");
	cli(box, ["web", "remove", "--dir", directory]);
	expect(context, readText(layout) === original, "web remove must leave exactly the timeline-only chunk");
}

/** timeline の再適用と、こちらの再適用を 1 回ずつ。どちらかが書き換えたら true（往復して元に戻る書き換え合いも数える） */
function alternate(box, directory, layout, timeline, block) {
	const afterTimeline = timeline.timelinePatchText(readText(layout), block);
	if (afterTimeline !== null) writeFileSync(layout, afterTimeline);
	const beforeOurs = readText(layout);
	cli(box, ["web", "apply", "--dir", directory]);
	return afterTimeline !== null || readText(layout) !== beforeOurs;
}

async function patchedScript(context) {
	if (context.patchedChunk === undefined) await quietly(context, checkPatch);
	const chunk = context.patchedChunk ?? "";
	const start = chunk.indexOf(MARKER_START);
	const end = chunk.indexOf(MARKER_END);
	if (start < 0 || end < 0) throw new Failure("no patched chunk to take the script from");
	return chunk.slice(start + MARKER_START.length, end);
}

const LEGACY_WIRE = "qb1 lang=en ring=lowest stale=1800 | claude-code n=Claude s=ok t=4070900000 5h=95@4070908800 wk=46@4071513600 wk:Fable=72@4071513600 | gemini-app n=Gemini s=ok t=4070900000 5h=80@4070908800 wk=60@4071513600 | antigravity n=Antigravity s=ok t=4070900000 wk:Claude/GPT=23@4071513600 | openai-codex n=OpenAI s=ok t=4070900000 5h=66@4070908800 wk=95@4071513600";
const DETAIL_LEAK_PATTERN = /qb1|Checked|Fade after|Reset \(UTC\)|QUOTA_|AGY_|GEMINI_|CODEX_|\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/;

/** kind: "text" は旧ワイヤ文字列の通常項目、"command" は旧ワイヤ文字列のコマンドボタン（後方互換用） */
async function browserPage(script, wire, kind = "text") {
	const { FakeDom } = await import(pathToFileURL(join(ROOT, "tests", "support", "fake-dom.ts")).href);
	const dom = new FakeDom(Date.now());
	const item = kind === "command" ? dom.addCommandItem(wire) : dom.addStatusItem(wire);
	vm.runInNewContext(script, { window: dom.window, document: dom.document });
	const ring = (id) => dom.document.querySelector(`.pi-quota-bar [data-qb-provider="${id}"]`);
	return { dom, item, ring, popover: () => dom.document.querySelector("#pi-quota-bar-popover") };
}

function validShortSummaries() {
	const parts = ["Claude 46%", "Gemini 60%", "Antigravity 23%", "OpenAI 66%"];
	const allowed = new Set();
	for (let mask = 1; mask < 1 << parts.length; mask += 1) {
		const chosen = parts.filter((_, index) => (mask & (1 << index)) !== 0);
		allowed.add(`Quota: ${chosen.join(" · ")}`);
	}
	return allowed;
}

function matchesSummaryDom(shelf, text) {
	const button = shelf.querySelector(".extension-status-command");
	const statusLine = shelf.querySelector(".extension-status-line");
	const footer = shelf.querySelector("pre.extension-footer");
	if (button === null || statusLine === null || footer === null) return false;
	const buttonMatches = button.textContent === text && button.getAttribute("title") === `${text} · /quota` && button.getAttribute("aria-label") === `${text} (/quota)`;
	const lineMatches = statusLine.getAttribute("title") === text && statusLine.getAttribute("aria-label") === text;
	return buttonMatches && lineMatches && footer.textContent === text;
}

function hasNoExposedDetails(shelf) {
	if (shelf.querySelector(".extension-widget-content") !== null) return false;
	const trigger = shelf.querySelector(".extension-widget-trigger");
	const triggerAttributes = `${trigger?.getAttribute("title") ?? ""} ${trigger?.getAttribute("aria-label") ?? ""}`;
	const line = shelf.querySelector(".extension-status-line");
	const lineAttributes = `${line?.getAttribute("title") ?? ""} ${line?.getAttribute("aria-label") ?? ""}`;
	const combined = `${shelf.textContent} ${triggerAttributes} ${lineAttributes}`;
	return !DETAIL_LEAK_PATTERN.test(combined);
}

const HIDDEN = "data-pi-quota-bar-hidden";

function prepareShelfTab(FakeDom, chunk, options) {
	const dom = new FakeDom(Date.now());
	const controller = dom.createPiWebShelf(options);
	const load = () => vm.runInNewContext(chunk, { self: dom.window, window: dom.window, document: dom.document });
	return { dom, controller, shelf: controller.shelf, load };
}

function createShelfTab(FakeDom, chunk) {
	const tab = prepareShelfTab(FakeDom, chunk, { version: "0.22.1", withFooter: true });
	tab.load();
	return tab;
}

function checkDetailsMarks(context, tab, expanded = false) {
	const trigger = tab.shelf.querySelectorAll(".extension-widget-trigger").find((node) => node.textContent === "Quota details");
	expect(context, trigger?.getAttribute(HIDDEN) === "1" && trigger.getAttribute("aria-expanded") === String(expanded), "current tab must hide the Quota details trigger after rendering rings without changing selection");
	if (expanded) {
		const panel = tab.shelf.querySelector("section.extension-widget-panel");
		expect(context, panel?.getAttribute(HIDDEN) === "1" && panel.id === trigger.getAttribute("aria-controls") && panel.getAttribute("aria-labelledby") === trigger.id, "current tab must hide its open Quota details panel");
	}
	expect(context, tab.dom.document.querySelectorAll(`[${HIDDEN}]`).length === (expanded ? 2 : 1), "other triggers and panels must remain unmarked");
}

function applyUiEvent(tab, event) {
	if (event.kind === "status") tab.controller.setStatus(event.key, event.text ?? undefined);
	else tab.controller.setWidget(event.key, event.lines ?? undefined);
	tab.dom.advance(60);
}

function verifyCurrentTabRings(context, tab, estimated = false) {
	tab.dom.advance(1200);
	const ring = (id) => tab.dom.document.querySelector(`.pi-quota-bar [data-qb-provider="${id}"]`);
	const popover = () => tab.dom.document.querySelector("#pi-quota-bar-popover");
	const bars = tab.shelf.querySelectorAll(".pi-quota-bar");
	expect(context, bars.length === 1 && bars[0].getAttribute("data-qb-beside") === "1", "current tab must render one ring bar beside command:/quota");
	const rings = bars[0].querySelectorAll("[data-qb-provider]").map((node) => `${node.getAttribute("data-qb-provider")}:${/stroke-dasharray="([^"]+)"/.exec(node.innerHTML)?.[1]}`);
	expect(context, rings.join(",") === "claude-code:34.68 75.40,gemini-app:45.24 75.40,antigravity:17.34 75.40,openai-codex:49.76 75.40", `four rings in the configured order with the expected arcs (got ${rings.join(",")})`);
	checkDetailsMarks(context, tab);
	tab.dom.dispatch("mouseover", ring("claude-code"));
	const panel = popover()?.textContent ?? "";
	if (estimated) expect(context, /Claude.*5h95%.*Week46%.*Fable week \(estimate\)58%/.test(panel), "Claude panel must show Fable week (estimate) at 58%");
	else expect(context, /Claude.*5h95%.*Week46%.*Fable Week72%/.test(panel) && !panel.includes("(estimate)"), "hovering Claude ring must show all three reported windows without estimates");
	tab.dom.dispatch("mouseout", ring("claude-code"), tab.dom.document.body);
	tab.dom.advance(500);
	tab.dom.dispatch("mouseover", ring("openai-codex"));
	expect(context, /OpenAI.*5h66%.*Week95%/.test(popover()?.textContent ?? ""), "hovering OpenAI ring must show 5h and weekly windows");
	tab.dom.dispatch("click", ring("gemini-app"));
	tab.dom.dispatch("mouseout", ring("gemini-app"), tab.dom.document.body);
	tab.dom.advance(500);
	expect(context, popover()?.getAttribute("aria-label") === "Gemini", "clicking a ring must pin its popover");
	tab.dom.dispatch("click", ring("gemini-app"));
	expect(context, popover() === null, "clicking the same ring must close the pinned popover");
	tab.dom.dispatch("click", ring("gemini-app"));
	expect(context, popover() !== null, "a closed popover must reopen");
	tab.dom.dispatch("click", tab.dom.document.body);
	expect(context, popover() === null, "clicking outside must close the pinned popover");
}

function assertTabState(context, tabs, currentSummary, currentWidget, allowed) {
	for (const tab of [tabs.cachedTab, tabs.reloadedTab, tabs.currentTab]) {
		expect(context, hasNoExposedDetails(tab.shelf), "shelf attributes and footer must not expose details, codes, timestamps or wire text");
	}
	for (const tab of [tabs.cachedTab, tabs.reloadedTab]) {
		expect(context, tab.dom.document.querySelector(".pi-quota-bar") === null, "cached chunk tab must not render rings");
		expect(context, tab.dom.document.querySelector(`[${HIDDEN}]`) === null, "cached tabs must have no details marks");
		if (currentWidget !== null) {
			const trigger = tab.shelf.querySelector(".extension-widget-trigger");
			expect(context, trigger?.textContent === "Quota details" && trigger.getAttribute("aria-expanded") === "false", "cached tab must show a closed Quota details trigger");
		}
	}
	if (currentSummary === null) return;
	const matchesAll = allowed.has(currentSummary) && matchesSummaryDom(tabs.cachedTab.shelf, currentSummary) && matchesSummaryDom(tabs.reloadedTab.shelf, currentSummary) && matchesSummaryDom(tabs.currentTab.shelf, currentSummary);
	expect(context, matchesAll, `cached chunk tab exposed non-summary text: ${String(currentSummary).slice(0, 80)}`);
}

function recordSessionEvent(context, state, event) {
	if (event.kind === "status") {
		expect(context, event.key === "command:/quota", `unexpected status key ${event.key}`);
		state.currentSummary = event.text ?? null;
		if (state.currentSummary !== null) state.lastNonEmptySummary = state.currentSummary;
		return;
	}
	expect(context, event.key === "Quota details", `unexpected widget key ${event.key}`);
	state.currentWidget = event.lines ?? null;
	if (state.currentWidget !== null) state.lastNonEmptyWidget = state.currentWidget;
}

function replaySessionEvents(context, events, tabs, allowed) {
	const state = { currentSummary: null, currentWidget: null, lastNonEmptySummary: null, lastNonEmptyWidget: null, peakSummary: null, peakWidget: null, verifiedPeak: false };
	for (const event of events) {
		recordSessionEvent(context, state, event);
		for (const tab of [tabs.cachedTab, tabs.reloadedTab, tabs.currentTab]) applyUiEvent(tab, event);
		assertTabState(context, tabs, state.currentSummary, state.currentWidget, allowed);
		if (state.currentSummary === EXPECTED_SUMMARY && state.currentWidget?.[0] === EXPECTED_SUMMARY) {
			state.peakSummary = state.currentSummary;
			state.peakWidget = state.currentWidget;
			if (!state.verifiedPeak) {
				verifyCurrentTabRings(context, tabs.currentTab);
				state.verifiedPeak = true;
			}
		}
	}
	return state;
}

function checkArrivalOrder(context, tab, order, summary, lines) {
	const { dom, controller, shelf, load } = tab;
	controller.setWidget("timeline", ["first", "second"]);
	if (order === "script-first") load();
	if (order !== "widget-first") controller.setStatus("command:/quota", summary);
	if (order === "status-first") load();
	controller.setWidget("Quota details", lines);
	if (order === "widget-first") {
		load();
		controller.setStatus("command:/quota", summary);
	}
	dom.advance(60);
	expect(context, shelf.querySelectorAll(".pi-quota-bar [data-qb-provider]").length === 4, `arrival order ${order} must render four rings`);
	expect(context, shelf.querySelector(".extension-widget-panel")?.textContent === "first\nsecond", "timeline panel must remain open");
	checkDetailsMarks(context, tab);
}

function checkSummaryFallback(context, tab, summary) {
	const button = tab.shelf.querySelector(".extension-status-command");
	expect(context, button?.textContent === summary && !button.hasAttribute("data-pi-quota-bar"), "broken or missing widget must restore the summary button");
	expect(context, tab.dom.document.querySelector(`[${HIDDEN}]`) === null && tab.shelf.querySelector(".pi-quota-bar") === null, "broken or missing widget must clear all marks and rings");
}

function checkOpenDetails(context, tab, summary, lines) {
	const { dom, controller, shelf } = tab;
	controller.setStatus("command:/quota", summary);
	controller.setWidget("Quota details", lines);
	controller.setWidget("timeline", ["entry"]);
	controller.toggleWidget("Quota details");
	tab.load();
	dom.advance(60);
	expect(context, shelf.querySelectorAll(".qb-ring").length === 4, "open details must not prevent rendering four rings");
	checkDetailsMarks(context, tab, true);
	controller.toggleWidget("timeline");
	dom.advance(60);
	expect(context, shelf.querySelector(".extension-widget-panel")?.textContent === "entry", "timeline must open after quota details");
	checkDetailsMarks(context, tab);
	controller.toggleWidget("timeline");
	dom.advance(60);
	expect(context, shelf.querySelector(".extension-widget-panel") === null, "timeline must close normally");
	controller.setWidget("Quota details", ["broken"]);
	dom.advance(60);
	checkSummaryFallback(context, tab, summary);
	expect(context, shelf.querySelector(".extension-widget-trigger")?.textContent === "Quota details", "broken details must keep their trigger");
	controller.toggleWidget("Quota details");
	controller.setWidget("Quota details", lines);
	dom.advance(60);
	checkDetailsMarks(context, tab, true);
	controller.setWidget("Quota details", undefined);
	dom.advance(60);
	checkSummaryFallback(context, tab, summary);
}

function checkArrivalOrders(context, FakeDom, diskChunk, summary, lines) {
	for (const version of ["0.20.0", "0.22.0", "0.22.1"]) {
		for (const withFooter of [false, true]) {
			const prepare = () => prepareShelfTab(FakeDom, diskChunk, { version, withFooter });
			for (const order of ["script-first", "status-first", "widget-first"]) checkArrivalOrder(context, prepare(), order, summary, lines);
			checkOpenDetails(context, prepare(), summary, lines);
		}
	}
}

function checkConsecutiveWidgetPulses(context, FakeDom, diskChunk, summary, lines) {
	const tab = createShelfTab(FakeDom, diskChunk);
	tab.controller.setStatus("command:/quota", summary);
	tab.controller.setWidget("Quota details", lines);
	tab.dom.advance(60);
	const claudeRing = tab.dom.document.querySelector('.pi-quota-bar [data-qb-provider="claude-code"]');
	tab.dom.dispatch("click", claudeRing);
	const replaceFable = (percent) => lines.map((line) => (line.includes("Week [Fable] | 72%") ? line.replace("72%", `${percent}%`) : line));
	tab.controller.setWidget("Quota details", replaceFable(73));
	tab.dom.advance(60);
	expect(context, /Fable Week73%/.test(tab.dom.document.querySelector("#pi-quota-bar-popover")?.textContent ?? ""), "pulse start must refresh pinned popover to 73%");
	tab.controller.setWidget("Quota details", replaceFable(74));
	tab.dom.advance(1160);
	expect(context, /Fable Week74%/.test(tab.dom.document.querySelector("#pi-quota-bar-popover")?.textContent ?? ""), "pulse removal must refresh pinned popover to final 74%");
}

export { EXPECTED_SUMMARY, Failure, createShelfTab, replaySessionEvents, validShortSummaries, verifyBrowserSessions };

function isTabCleared(tab) {
	const line = tab.shelf.querySelector(".extension-status-line");
	const statusCleared = tab.shelf.querySelector(".extension-status-command") === null && tab.shelf.querySelector("pre.extension-footer") === null && line?.getAttribute("title") === null && line?.getAttribute("aria-label") === null;
	const widgetCleared = tab.shelf.querySelector(".extension-widget-trigger") === null && tab.shelf.querySelector(".extension-widget-content") === null;
	const ringsCleared = tab.dom.document.querySelector(".pi-quota-bar") === null && tab.dom.document.querySelector("#pi-quota-bar-popover") === null;
	return statusCleared && widgetCleared && ringsCleared && tab.dom.document.querySelector(`[${HIDDEN}]`) === null;
}

function assertSessionCompleted(context, tabs, replay, label) {
	expect(context, replay.verifiedPeak, `${label}: must render four-provider rings in current tab`);
	expect(context, replay.lastNonEmptySummary === EXPECTED_SUMMARY && replay.lastNonEmptyWidget?.[0] === EXPECTED_SUMMARY, `${label}: last non-empty summary must match "${EXPECTED_SUMMARY}"`);
	expect(context, replay.currentSummary === null && replay.currentWidget === null, `${label}: shutdown must clear status and details widget`);
	const allTabsCleared = [tabs.cachedTab, tabs.reloadedTab, tabs.currentTab].every(isTabCleared);
	expect(context, allTabsCleared, `${label}: shutdown must clear status, details widget and rings across tabs`);
}

function verifyBrowserSessions(context, tabs, firstEvents, secondEvents, allowed = validShortSummaries()) {
	const firstReplay = replaySessionEvents(context, firstEvents, tabs, allowed);
	assertSessionCompleted(context, tabs, firstReplay, "first session");
	const secondReplay = replaySessionEvents(context, secondEvents, tabs, allowed);
	assertSessionCompleted(context, tabs, secondReplay, "restart session");
	return { firstReplay, secondReplay };
}

async function checkCachedAndCurrentBrowser(context) {
	const box = sandboxOf(context);
	const directory = join(box.root, "pi-web-session");
	const layout = fakePiWeb(directory);
	const cachedChunk = readText(layout) ?? "";
	const firstOutcome = extensionRun(context, directory);
	recordOutcome(context, firstOutcome);
	const diskChunk = readText(layout) ?? "";
	expect(context, !cachedChunk.includes(MARKER_START) && diskChunk.includes(MARKER_START), "cached layout must predate the session_start patch on disk");
	const secondOutcome = extensionRun(context, directory);
	recordOutcome(context, secondOutcome);
	expect(context, readText(layout) === diskChunk, "restarting on an already patched Pi Web must not rewrite layout on disk");
	const { FakeDom } = await import(pathToFileURL(join(ROOT, "tests", "support", "fake-dom.ts")).href);
	const tabs = {
		cachedTab: createShelfTab(FakeDom, cachedChunk),
		reloadedTab: createShelfTab(FakeDom, cachedChunk),
		currentTab: createShelfTab(FakeDom, diskChunk),
	};
	const { firstReplay } = verifyBrowserSessions(context, tabs, firstOutcome.events, secondOutcome.events);
	checkArrivalOrders(context, FakeDom, diskChunk, firstReplay.peakSummary, firstReplay.peakWidget);
	checkConsecutiveWidgetPulses(context, FakeDom, diskChunk, firstReplay.peakSummary, firstReplay.peakWidget);
	const lines = context.scopedLines ?? scopedDetails(context);
	for (const tab of Object.values(tabs)) {
		applyUiEvent(tab, { kind: "status", key: "command:/quota", text: EXPECTED_SUMMARY });
		applyUiEvent(tab, { kind: "widget", key: "Quota details", lines });
	}
	assertTabState(context, tabs, EXPECTED_SUMMARY, lines, validShortSummaries());
	verifyCurrentTabRings(context, tabs.currentTab, true);
}

async function checkLegacyWire(context, script) {
	const page = await browserPage(script, LEGACY_WIRE);
	const rings = page.item.querySelectorAll("[data-qb-provider]").map((ring) => `${ring.getAttribute("data-qb-provider")}:${/stroke-dasharray="([^"]+)"/.exec(ring.innerHTML)?.[1]}`);
	expect(context, page.item.getAttribute("data-pi-quota-bar") === "1", "the legacy wire status item must be marked");
	expect(context, rings.join(",") === "claude-code:34.68 75.40,gemini-app:45.24 75.40,antigravity:17.34 75.40,openai-codex:49.76 75.40", `legacy wire rings (got ${rings.join(",")})`);
	page.item.children[0].textContent = EXPECTED_SUMMARY;
	page.dom.mutate();
	page.dom.advance(100);
	expect(context, !page.item.hasAttribute("data-pi-quota-bar") && page.item.querySelector(".pi-quota-bar") === null, "switching to the summary without a details widget must restore the item");
}

async function checkBrowser(context) {
	await checkCachedAndCurrentBrowser(context);
	const script = await patchedScript(context);
	await checkLegacyWire(context, script);
	await checkCommandButton(context, script);
	await checkHostileTexts(context, script);
}

/** Pi Web 0.22 以降、旧ワイヤ文字列のコマンドボタンに対する後方互換検査 */
async function checkCommandButton(context, script) {
	const page = await browserPage(script, LEGACY_WIRE, "command");
	const bar = page.item.nextElementSibling;
	expect(context, page.item.getAttribute("data-pi-quota-bar") === "1" && bar?.getAttribute("data-qb-beside") === "1", "a wire command button must get its rings right after it");
	expect(context, bar.querySelectorAll("[data-qb-provider]").length === 4 && page.item.children.length === 0, "the rings must sit beside the button, not inside it");
	page.dom.dispatch("mouseover", page.ring("antigravity"));
	expect(context, page.popover()?.getAttribute("aria-label") === "Antigravity", "hovering a ring beside the button must show its windows");
	page.item.remove();
	page.dom.mutate();
	page.dom.advance(100);
	expect(context, page.dom.document.body.querySelector(".pi-quota-bar") === null, "the rings must go when the button goes");
}

async function checkHostileTexts(context, script) {
	for (const hostile of ['<img src=x onerror=alert(1)>', 'qb1 lang=en ring=lowest stale=1800 | claude-code n="x" s=ok 5h=1', "qb1 <script>alert(1)</script>"]) {
		const page = await browserPage(script, hostile);
		const touched = page.item.hasAttribute("data-pi-quota-bar") || page.item.children.length !== 1;
		const injected = page.dom.htmlLog.some((html) => /<img|<script|onerror/i.test(html));
		expect(context, !touched && !injected, "a malformed status text must be left untouched");
	}
}

/** 一時ディレクトリの中身。おとりの値を自分で書いた偽の agy（bin）は除く */
function scanTree(directory) {
	return readdirSync(directory, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && !entry.parentPath.startsWith(join(directory, "bin")))
		.map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
		.join("\n");
}

async function checkSecrets(context) {
	for (const feature of ["sink", "extension", "cli", "patch", "browser"]) if (!context.ran.has(feature)) await quietly(context, CHECKS[feature]);
	const box = sandboxOf(context);
	const scoped = readText(join(box.state, "claude-code-scoped.json"));
	expect(context, scoped !== undefined && !scoped.includes(box.root) && !scoped.includes(tmpdir()), "the scoped state must exist without local paths");
	const haystacks = [["scoped state", scoped], ["state and temporary files", scanTree(box.root)], ["process output", context.collected.join("\n")], ["status and notices", context.notices.join("\n")]];
	for (const [label, text] of haystacks) {
		const leaked = Object.entries(DECOYS).filter(([, value]) => text.includes(value)).map(([name]) => name);
		expect(context, leaked.length === 0, `decoy values appeared in the ${label}: ${leaked.join(", ")}`);
	}
	const script = await patchedScript(context);
	expect(context, !script.includes(box.root) && !script.includes(tmpdir()), "the Pi Web script must not contain local paths");
}

const CHECKS = { sink: checkSink, extension: checkExtension, cli: checkCli, patch: checkPatch, browser: checkBrowser, secrets: checkSecrets };

/** 前提として動かす。結果は報告しない */
async function quietly(context, check) {
	const pending = context.breakPending;
	context.breakPending = false;
	try {
		await check(context);
	} catch {
		// 前提の失敗は、その前提の機能を指定して動かしたときに報告する
	} finally {
		context.breakPending = pending;
	}
}

async function runChecks(selected) {
	const context = { cleanup: [], collected: [], notices: [], ran: new Set(), breakPending: false, sandbox: undefined, patchedChunk: undefined };
	const failed = [];
	try {
		for (const name of selected) {
			context.breakPending = process.env.PI_QUOTA_BAR_VERIFY_BREAK === name;
			try {
				await CHECKS[name](context);
				console.log(`ok ${name}`);
			} catch (error) {
				failed.push(name);
				console.log(`FAIL ${name}: ${error instanceof Failure ? error.message : `unexpected error (${error?.name ?? "Error"})`}`);
			}
			context.ran.add(name);
		}
	} finally {
		for (const cleanup of context.cleanup) cleanup();
	}
	console.log(`verify: ${selected.length - failed.length} passed, ${failed.length} failed${failed.length > 0 ? ` (${failed.join(", ")})` : ""}`);
	return failed.length === 0 ? 0 : 1;
}

function versionAtLeast(actual, required) {
	const [major, minor, patch] = actual.split(".").map(Number);
	const [wantMajor, wantMinor, wantPatch] = required.split(".").map(Number);
	if (major !== wantMajor) return major > wantMajor;
	return minor !== wantMinor ? minor > wantMinor : patch >= wantPatch;
}

/** 読み取りだけで、動かす前提を確かめる */
async function doctor() {
	const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
	const required = String(manifest.engines?.node ?? "").replace(/^>=/, "");
	const results = [
		[`node ${process.versions.node} satisfies ${manifest.engines?.node}`, versionAtLeast(process.versions.node, required)],
		["the extension entry exists", (manifest.pi?.extensions ?? []).every((entry) => existsSync(join(ROOT, entry)))],
		["the status line sink exists", existsSync(SINK)],
	];
	try {
		// ネットワークを使わないよう、拡張が読み込まれる前に fetch を偽物にする。使用量の URL にだけ答え、ほかは通信の失敗にする
	const requests = [];
	globalThis.fetch = async (url, init) => {
		requests.push({ url: String(url), bearer: new Headers(init?.headers).get("authorization") === `Bearer ${DECOYS.token}`, redirect: init?.redirect ?? null });
		if (String(url) !== CODEX_USAGE_URL) throw new TypeError("offline");
		return new Response(JSON.stringify(CODEX_USAGE), { status: 200, headers: { "content-type": "application/json" } });
	};
	const module = await import(pathToFileURL(join(ROOT, "src", "index.ts")).href);
		results.push(["src/index.ts can be imported", typeof module.default === "function"]);
	} catch {
		results.push(["src/index.ts can be imported", false]);
	}
	for (const [label, ok] of results) console.log(`${ok ? "ok" : "FAIL"} ${label}`);
	return results.every(([, ok]) => ok) ? 0 : 1;
}

const USAGE = `Usage: node scripts/verify.mjs doctor | run [${FEATURES.join("|")}]`;

async function main(argv) {
	const [command, feature, ...extra] = argv;
	if (command === "__extension") return extensionChild();
	if (command === "doctor" && feature === undefined) return doctor();
	if (command !== "run" || extra.length > 0) {
		console.log(USAGE);
		return 2;
	}
	if (feature !== undefined && !FEATURES.includes(feature)) {
		console.log(`Unknown check: ${feature}. Checks: ${FEATURES.join(", ")}`);
		return 2;
	}
	return runChecks(feature === undefined ? FEATURES : [feature]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	process.exitCode = await main(process.argv.slice(2));
}
