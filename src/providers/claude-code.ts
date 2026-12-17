// Claude Code: statusline-sink.mjs が書いた状態ファイルを読む。sink を呼ぶ statusLine のコマンドも用意する
import { join } from "node:path";
import type { QuotaConfig } from "../core/config.ts";
import type { QuotaWindow } from "../core/model.ts";
import { window } from "./adapter.ts";
import { CLAUDE_SCOPED_STATE_FILE, MAX_SCOPED_BYTES, profileTag, scopedWindowOf } from "./claude-scoped.ts";
import type { AdapterContext, AdapterResult, QuotaAdapter } from "./adapter.ts";

export const CLAUDE_STATE_FILE = "claude-code.json";
export const STATUS_LINE_COMMAND = "PI_CLAUDE_CODE_STATUS_LINE_COMMAND";
export const STATUS_LINE_INHERIT = "PI_CLAUDE_CODE_STATUS_LINE_INHERIT";
const SINK_FILE_NAME = "statusline-sink.mjs";
const MAX_STATE_BYTES = 64 * 1024;
const INVALID: AdapterResult = { kind: "error", code: "CLAUDE_STATE_INVALID" };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const capitalize = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

/** rate_limits のキーを枠の種別と名前にする。モデル別の枠が来るかは未確認なので、キーを決め打ちにしない */
function windowOfKey(key: string): Pick<QuotaWindow, "kind" | "scope"> {
	if (key === "five_hour") return { kind: "5h", scope: undefined };
	if (key === "seven_day") return { kind: "wk", scope: undefined };
	if (key.startsWith("five_hour_")) return { kind: "5h", scope: capitalize(key.slice("five_hour_".length)) };
	if (key.startsWith("seven_day_")) return { kind: "wk", scope: capitalize(key.slice("seven_day_".length)) };
	return { kind: "x", scope: key.replaceAll("_", "-") };
}

function windowsOf(limits: Record<string, unknown>): QuotaWindow[] {
	return Object.entries(limits).flatMap(([key, value]) => {
		if (!isObject(value) || typeof value.used !== "number") return [];
		const resetsAt = typeof value.resetsAt === "number" ? value.resetsAt * 1000 : null;
		const { kind, scope } = windowOfKey(key);
		return [window(kind, scope, 100 - value.used, resetsAt)];
	});
}

type StateRead = { kind: "missing" } | { kind: "invalid" } | { kind: "found"; limits: Record<string, unknown>; observedAt: unknown };

/** 状態ファイルを読む。上限を超えるものと、形の違うものは invalid */
function readState(context: AdapterContext): StateRead {
	let text: string | undefined;
	try {
		text = context.readFile(join(context.stateDirectory, CLAUDE_STATE_FILE), MAX_STATE_BYTES);
	} catch {
		return { kind: "invalid" };
	}
	if (text === undefined) return { kind: "missing" };
	try {
		const parsed: unknown = JSON.parse(text);
		if (!isObject(parsed) || parsed.v !== 1 || !isObject(parsed.limits)) return { kind: "invalid" };
		return { kind: "found", limits: parsed.limits, observedAt: parsed.observedAt };
	} catch {
		return { kind: "invalid" };
	}
}

const sinkIsWired = (environment: Record<string, string | undefined>): boolean => (environment[STATUS_LINE_COMMAND] ?? "").includes(SINK_FILE_NAME);

function waitingOrMissing(context: AdapterContext): AdapterResult {
	const installed = context.host?.hasProvider("claude-code") === true || sinkIsWired(context.environment);
	return installed ? { kind: "pending" } : { kind: "unavailable", reason: "NOT_INSTALLED" };
}

function readEstimate(context: AdapterContext, windows: QuotaWindow[]): QuotaWindow | undefined {
	try {
		const text = context.readFile(join(context.stateDirectory, CLAUDE_SCOPED_STATE_FILE), MAX_SCOPED_BYTES);
		return scopedWindowOf(text, { profile: profileTag(context.environment), now: context.now(), staleAfterSec: context.config.staleAfterSec, windows });
	} catch {
		return undefined;
	}
}

async function fetchClaudeCode(context: AdapterContext): Promise<AdapterResult> {
	const state = readState(context);
	if (state.kind === "invalid") return INVALID;
	const windows = state.kind === "found" ? windowsOf(state.limits) : [];
	if (state.kind === "missing" || windows.length === 0) return waitingOrMissing(context);
	const observedAt = typeof state.observedAt === "number" && state.observedAt > 0 ? state.observedAt : context.now();
	const estimate = readEstimate(context, windows);
	if (estimate) windows.push(estimate);
	return { kind: "ok", observedAt, windows };
}

export const claudeCodeAdapter: QuotaAdapter = {
	id: "claude-code",
	displayName: "Claude",
	cheap: true,
	fetch: fetchClaudeCode,
};

export type StatusLineResult = "disabled" | "ready" | "foreign" | "inherit" | "unsafe-path";

/** pi-claude-code-tui の src/shared/env.ts の envFlagEnabled と同じ規則 */
function flagEnabled(value: string | undefined): boolean {
	const normalized = (value ?? "").trim().toLowerCase();
	return normalized !== "" && !["0", "false", "no", "off"].includes(normalized);
}

// このコマンドはシェルが解釈する。二重引用符の中で意味を持つ " $ ` と、改行・; などを通さない
const SAFE_PATH = /^[A-Za-z0-9 _.\-/:\\@+~]+$/;

export const statusLineCommand = (execPath: string, sinkPath: string): string => `"${execPath}" "${sinkPath}"`;

/** 読み込みのときに 1 回呼ぶ。利用者がすでに自分の statusLine を指定していれば置き換えない */
export function prepareStatusLine(environment: Record<string, string | undefined>, options: { config: QuotaConfig; execPath: string; sinkPath: string }): StatusLineResult {
	const { config } = options;
	if (!config.enabled || !config.providers.includes("claude-code") || !config.claudeCode.autoStatusLine) return "disabled";
	const command = statusLineCommand(options.execPath, options.sinkPath);
	const current = environment[STATUS_LINE_COMMAND];
	if (current === command) return "ready";
	if (current !== undefined && current !== "") return "foreign";
	if (flagEnabled(environment[STATUS_LINE_INHERIT])) return "inherit";
	if (!SAFE_PATH.test(options.execPath) || !SAFE_PATH.test(options.sinkPath)) return "unsafe-path";
	environment[STATUS_LINE_COMMAND] = command;
	return "ready";
}
