import { createHash } from "node:crypto";
import type { QuotaWindow } from "../core/model.ts";

export const SCOPED_DIAGNOSTIC_TYPE = "claude-code.scoped-weekly-limit";
const FABLE = /^claude-fable-[a-z0-9.-]+$/;
const MODEL = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const MAX_LEAD_MS = 60_000;
const MAX_WINDOW_MS = 8 * 86_400_000;

interface Observation {
	v: 1;
	observedAt: number;
	limit: { window: "7d_oi"; used: number; resetsAt: number };
}

type Decision = { action: "keep" } | { action: "clear" } | { action: "record"; state: Observation };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isPositiveInteger = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const validTime = (value: unknown, now: number): value is number => isPositiveInteger(value) && value <= now + MAX_LEAD_MS;
const validReset = (value: unknown, observed: number): value is number => isPositiveInteger(value) && value * 1000 > observed && value * 1000 <= observed + MAX_WINDOW_MS;
const inRange = (value: unknown, maximum: number): value is number => typeof value === "number" && value >= 0 && value <= maximum;

function classify(details: unknown, now: number): Decision {
	if (!isObject(details) || details.v !== 1 || details.window !== "7d_oi") return { action: "clear" };
	const { responseModel, observedAt, resetsAt, usedFraction } = details;
	if (typeof responseModel !== "string" || !MODEL.test(responseModel)) return { action: "clear" };
	if (!validTime(observedAt, now) || !validReset(resetsAt, observedAt) || !inRange(usedFraction, 1)) return { action: "clear" };
	if (!FABLE.test(responseModel)) return { action: "keep" };
	const used = Math.min(Math.round(usedFraction * 1000) / 10, 100);
	return { action: "record", state: { v: 1, observedAt, limit: { window: "7d_oi", used, resetsAt } } };
}

function isClaudeResponse(message: unknown): message is Record<string, unknown> {
	return isObject(message) && message.role === "assistant" && message.provider === "claude-code" && message.stopReason !== "error" && message.stopReason !== "aborted";
}

export function decideScopedUpdate(message: unknown, now: number): Decision {
	if (!isClaudeResponse(message)) return { action: "keep" };
	const diagnostics: unknown[] = Array.isArray(message.diagnostics) ? message.diagnostics : [];
	const scoped = diagnostics.filter(isObject).filter((item) => item.type === SCOPED_DIAGNOSTIC_TYPE);
	if (scoped.length > 1) return { action: "clear" };
	if (scoped.length === 1) return classify(scoped[0].details, now);
	return typeof message.model === "string" && FABLE.test(message.model) ? { action: "clear" } : { action: "keep" };
}

export function profileTag(environment: Record<string, string | undefined>): string {
	const directory = environment.PI_CLAUDE_CODE_CONFIG_DIR ?? environment.CLAUDE_CONFIG_DIR ?? "";
	return createHash("sha256").update(directory).digest("hex").slice(0, 16);
}

export const CLAUDE_SCOPED_STATE_FILE = "claude-code-scoped.json";

export const MAX_SCOPED_BYTES = 64 * 1024;

type Update = Exclude<Decision, { action: "keep" }>;

function currentState(text: string | undefined, profile: string, now: number) {
	if (text === undefined) return undefined;
	try {
		const state: unknown = JSON.parse(text);
		if (!isObject(state) || state.v !== 1 || state.profile !== profile || !validTime(state.observedAt, now)) return undefined;
		return { observedAt: state.observedAt, limit: state.limit };
	} catch {
		return undefined;
	}
}

export function shouldWriteScoped(decision: Decision, text: string | undefined, profile: string, now: number): boolean {
	if (decision.action === "keep") return false;
	const current = currentState(text, profile, now);
	if (decision.action === "clear") return current !== undefined && current.limit !== null;
	// 並列の長い応答が、先に完了した新しい観測や欠測を戻さないようにする。
	return current === undefined || current.observedAt <= decision.state.observedAt;
}

export function scopedStateText(decision: Update, profile: string, now: number): string {
	const state = decision.action === "record" ? decision.state : { v: 1, observedAt: now, limit: null };
	return JSON.stringify({ ...state, profile }) + "\n";
}

interface Conditions {
	profile: string;
	now: number;
	staleAfterSec: number;
	windows: QuotaWindow[];
}

export function scopedWindowOf(text: string | undefined, conditions: Conditions): QuotaWindow | undefined {
	if (conditions.windows.some((window) => window.kind === "wk" && window.scope?.startsWith("Fable"))) return undefined;
	const state = currentState(text, conditions.profile, conditions.now);
	if (!state || !isObject(state.limit)) return undefined;
	if (conditions.now - state.observedAt > conditions.staleAfterSec * 1000) return undefined;
	const { used, resetsAt } = state.limit;
	if (state.limit.window !== "7d_oi" || !inRange(used, 100)) return undefined;
	if (!validReset(resetsAt, state.observedAt) || resetsAt * 1000 <= conditions.now) return undefined;
	return { kind: "wke", scope: undefined, remainingPercent: 100 - used, resetsAt: resetsAt * 1000, active: true };
}
