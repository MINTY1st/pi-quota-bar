// Pi への配線。セッションの開始で Pi Web に当て、残量の表示を出し、/quota を受ける
import { join } from "node:path";
import { CLAUDE_SCOPED_STATE_FILE, decideScopedUpdate, MAX_SCOPED_BYTES, profileTag, scopedStateText, shouldWriteScoped } from "./providers/claude-scoped.ts";
import type { Collector } from "./core/collector.ts";
import type { QuotaConfig } from "./core/config.ts";
import type { FileAccess } from "./core/files.ts";
import type { HostContext, QuotaHost } from "./core/host.ts";
import type { Snapshot } from "./core/model.ts";
import { redact } from "./core/safety.ts";
import type { HostAccess } from "./providers/adapter.ts";
import { prepareStatusLine, statusLineCommand } from "./providers/claude-code.ts";
import type { StatusLineResult } from "./providers/claude-code.ts";
import { syncPiWeb } from "./pi-web/auto.ts";
import type { SyncResult } from "./pi-web/auto.ts";
import { locatePiWeb, notFoundLines, patchPiWeb } from "./pi-web/sync.ts";
import { buildDetailsTable } from "./view/details.ts";
import { renderReport, summaryLine } from "./view/summary.ts";

export interface ExtensionOptions {
	files: FileAccess;
	stateDirectory: string;
	loadConfig(): { config: QuotaConfig; problems: string[] };
	now(): number;
	/** process.env。statusLine のコマンドを書き込む */
	environment: Record<string, string | undefined>;
	cwd: string;
	/** Pi Web は自分のパッケージの置き場を作業ディレクトリにして動く。そこが Pi Web なら当てる */
	piWebDirectory: string | undefined;
	execPath: string;
	sinkPath: string;
	names: Record<string, string>;
	collector(): Collector;
	timers: { setTimeout(callback: () => void, milliseconds: number): unknown; clearTimeout(handle: unknown): void };
}

// Pi Web はキーが command:/… のステータスを、その命令を送るボタンにする。0.22 以降、拡張がカスタムフッター（setFooter）を
// 持つ画面では、ふつうのステータスは棚から消え、このボタンだけが残る。ターミナルのフッターはキーを見ず、文字だけを出す
const STATUS_KEY = "command:/quota";
const TURN_END_DELAY_MS = 1500;
const USAGE = "Usage: /quota [refresh|web apply|web remove|web status]\n  (no argument)  show the remaining quota\n  refresh        fetch now, then show\n  web …          add, remove or check the ring script in Pi Web";
const DISABLED = "pi-quota-bar is disabled in its config (enabled: false).";

interface Session {
	options: ExtensionOptions;
	config: QuotaConfig;
	problems: string[];
	statusLine: StatusLineResult;
	mode: "web" | "summary" | "none";
	context: HostContext | undefined;
	lastStatus: string | undefined | null;
	lastWidget: string | undefined | null;
	widgetKey: string | undefined;
	unsubscribe: (() => void) | undefined;
	turnTimer: unknown;
	webFailure: string | undefined;
	warned: Set<string>;
}

function hostAccessOf(context: HostContext): HostAccess {
	const registry = context.modelRegistry;
	return {
		hasProvider: (id) => registry?.getProvider?.(id) !== undefined,
		apiKey: async (id) => registry?.getApiKeyForProvider?.(id),
	};
}

function clearRegisteredWidget(session: Session, context: HostContext): void {
	const previousKey = session.widgetKey;
	if (previousKey === undefined) return;
	session.lastWidget = null;
	try {
		const setWidget = context.ui.setWidget;
		if (setWidget === undefined) return;
		setWidget.call(context.ui, previousKey, undefined);
		session.widgetKey = undefined;
	} catch {
		// 消去失敗時は終了時や次回更新で再試行できるよう widgetKey を保持する
	}
}

function renderWidget(session: Session, context: HostContext, snapshot: Snapshot, now: number): void {
	if (session.mode !== "web") return;
	const { config, options } = session;
	let details: ReturnType<typeof buildDetailsTable>;
	try {
		details = buildDetailsTable(snapshot, config, options.names, now);
	} catch {
		details = undefined;
	}
	if (details === undefined) {
		clearRegisteredWidget(session, context);
		return;
	}
	const joined = details.lines.join("\n");
	if (joined === session.lastWidget) return;
	try {
		const setWidget = context.ui.setWidget;
		if (setWidget === undefined) {
			clearRegisteredWidget(session, context);
			return;
		}
		setWidget.call(context.ui, details.key, details.lines);
		session.lastWidget = joined;
		session.widgetKey = details.key;
	} catch {
		clearRegisteredWidget(session, context);
	}
}

function render(session: Session): void {
	const context = session.context;
	if (context === undefined) return;
	const { config, options } = session;
	const now = options.now();
	const snapshot = options.collector().snapshot();
	const text = session.mode === "none" ? undefined : summaryLine(snapshot, config, options.names, now);
	if (text !== session.lastStatus) {
		session.lastStatus = text;
		context.ui.setStatus(STATUS_KEY, text);
	}
	renderWidget(session, context, snapshot, now);
}

function onSessionStart(session: Session, context: HostContext): void {
	if (!context.hasUI) return;
	session.context = context;
	session.lastStatus = null;
	session.lastWidget = null;
	session.widgetKey = undefined;
	const notify = (message: string, type: "info" | "warning") => context.ui.notify(message, type);
	const result: SyncResult = syncPiWeb({ files: session.options.files, piWebDirectory: session.options.piWebDirectory, config: session.config, notify, warned: session.warned });
	session.webFailure = result === "failed" ? "Pi Web: could not add the ring script; the status line shows a summary instead (try /quota web apply)" : undefined;
	session.mode = result === "ready" ? "web" : session.config.statusText ? "summary" : "none";
	const collector = session.options.collector();
	collector.setHost(hostAccessOf(context));
	session.unsubscribe?.();
	session.unsubscribe = collector.subscribe(() => render(session));
	render(session);
	void collector.refresh();
}

function recordScopedLimit(session: Session, event: unknown): void {
	if (!session.config.providers.includes("claude-code")) return;
	if (typeof event !== "object" || event === null || !("message" in event)) return;
	const { options } = session;
	const now = options.now();
	const decision = decideScopedUpdate(event.message, now);
	if (decision.action === "keep") return;
	const path = join(options.stateDirectory, CLAUDE_SCOPED_STATE_FILE);
	const profile = profileTag(options.environment);
	let text: string | undefined;
	try {
		text = options.files.read(path, MAX_SCOPED_BYTES);
	} catch {
		// 読めないときは新しい観測だけを書ける。消去は同じ設定の控えに限る。
	}
	if (shouldWriteScoped(decision, text, profile, now)) options.files.write(path, scopedStateText(decision, profile, now));
}

function onTurnEnd(session: Session, event: unknown, context: HostContext): void {
	try {
		recordScopedLimit(session, event);
	} catch {
		// 推定の保存失敗で応答や通常の再取得を止めない。
	}
	if (!context.hasUI || session.unsubscribe === undefined) return;
	session.context = context;
	const { timers } = session.options;
	timers.clearTimeout(session.turnTimer);
	// Claude Code は応答の約 1 秒後に statusLine を実行するので、その後に読む
	const handle = timers.setTimeout(() => void session.options.collector().refresh(), TURN_END_DELAY_MS);
	(handle as { unref?: () => void } | undefined)?.unref?.();
	session.turnTimer = handle;
}

function onShutdown(session: Session, context: HostContext): void {
	session.unsubscribe?.();
	session.unsubscribe = undefined;
	session.options.timers.clearTimeout(session.turnTimer);
	session.context = undefined;
	try {
		context.ui.setStatus(STATUS_KEY, undefined);
	} catch {
		// 閉じる途中で画面がもう無いことがある
	}
	clearRegisteredWidget(session, context);
}

function statusLineNote(session: Session): string[] {
	const command = statusLineCommand(session.options.execPath, session.options.sinkPath);
	const hint = `To collect it, run the sink from your own status line command: ${command}`;
	if (session.statusLine === "foreign") return [`Claude Code: PI_CLAUDE_CODE_STATUS_LINE_COMMAND already runs another command, so Claude Code usage is not collected. ${hint}`];
	if (session.statusLine === "inherit") return [`Claude Code: PI_CLAUDE_CODE_STATUS_LINE_INHERIT is on, so your own status line is kept and Claude Code usage is not collected. ${hint}`];
	if (session.statusLine === "unsafe-path") return ["Claude Code: the path of node or of the sink has characters that a shell interprets, so the status line was not set. Set PI_CLAUDE_CODE_STATUS_LINE_COMMAND yourself."];
	return [];
}

function report(session: Session): string {
	const collector = session.options.collector();
	const notes = [...session.problems, ...statusLineNote(session), ...(session.webFailure === undefined ? [] : [session.webFailure])];
	return renderReport({ snapshot: collector.snapshot(), config: session.config, names: session.options.names, unavailable: collector.unavailable(), notes, now: session.options.now() });
}

function webCommand(session: Session, action: "apply" | "remove" | "status"): { text: string; ok: boolean } {
	const { options } = session;
	const piWeb = locatePiWeb({ environment: options.environment, cwd: options.cwd, execPath: options.execPath, files: options.files, includeCwd: true });
	if (typeof piWeb !== "string") return { text: notFoundLines(piWeb).join("\n"), ok: false };
	try {
		const result = patchPiWeb(piWeb, action, { files: options.files });
		return { text: result.lines.join("\n"), ok: result.exitCode === 0 };
	} catch (error) {
		return { text: `Could not write to Pi Web (${String((error as { code?: unknown }).code ?? "UNKNOWN")}).`, ok: false };
	}
}

async function handleCommand(session: Session, argumentText: string, context: HostContext): Promise<void> {
	const words = argumentText.trim().split(/\s+/).filter(Boolean);
	const key = words.join(" ");
	if (key === "" || key === "refresh") {
		if (key === "refresh") await session.options.collector().refresh({ force: true });
		context.ui.notify(report(session), "info");
		return;
	}
	if (words[0] === "web" && words.length === 2 && ["apply", "remove", "status"].includes(words[1]!)) {
		const result = webCommand(session, words[1] as "apply" | "remove" | "status");
		context.ui.notify(redact(result.text), result.ok ? "info" : "warning");
		return;
	}
	context.ui.notify(USAGE, "info");
}

export function createExtension(options: ExtensionOptions): (host: QuotaHost) => void {
	return (host) => {
		const { config, problems } = options.loadConfig();
		const description = "Show the remaining usage quota of Claude Code, Gemini App, Antigravity and OpenAI";
		if (!config.enabled) {
			host.registerCommand("quota", { description, handler: async (_argumentText, context) => context.ui.notify(DISABLED, "info") });
			return;
		}
		const statusLine = prepareStatusLine(options.environment, { config, execPath: options.execPath, sinkPath: options.sinkPath });
		const session: Session = { options, config, problems, statusLine, mode: "none", context: undefined, lastStatus: null, lastWidget: null, widgetKey: undefined, unsubscribe: undefined, turnTimer: undefined, webFailure: undefined, warned: new Set() };
		host.on("session_start", (_event, context) => onSessionStart(session, context));
		host.on("turn_end", (event, context) => onTurnEnd(session, event, context));
		host.on("session_shutdown", (_event, context) => onShutdown(session, context));
		host.registerCommand("quota", { description, handler: (argumentText, context) => handleCommand(session, argumentText, context) });
	};
}
