// OpenAI（ChatGPT のサブスクの Codex の枠）: Pi が持つ openai-codex のトークンで、Codex CLI と同じ使用量の API を読む
import { normalizeScope } from "../core/model.ts";
import type { QuotaWindow } from "../core/model.ts";
import { window } from "./adapter.ts";
import type { AdapterContext, AdapterResult, QuotaAdapter } from "./adapter.ts";

const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const FETCH_TIMEOUT_MS = 12_000;
const MAX_BODY_BYTES = 256 * 1024;
const AUTH_CLAIM = "https://api.openai.com/auth";

async function tokenOf(context: AdapterContext): Promise<string | undefined> {
	try {
		const token = await context.host?.apiKey("openai-codex");
		return token === undefined || token === "" ? undefined : token;
	} catch {
		return undefined;
	}
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Codex CLI と同じく、アクセストークン（JWT）の中の ChatGPT のアカウント ID を添える。署名は確かめない（送り先が確かめる） */
function accountIdOf(token: string): string | undefined {
	try {
		const claims: unknown = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
		const auth = isObject(claims) ? claims[AUTH_CLAIM] : undefined;
		const id = isObject(auth) ? auth.chatgpt_account_id : undefined;
		return typeof id === "string" && id !== "" ? id : undefined;
	} catch {
		return undefined;
	}
}

function headersOf(token: string): Record<string, string> {
	const accountId = accountIdOf(token);
	return { Authorization: `Bearer ${token}`, Accept: "application/json", "User-Agent": "pi-quota-bar", ...(accountId === undefined ? {} : { "chatgpt-account-id": accountId }) };
}

const HOUR_SEC = 3_600;
const DAY_SEC = 24 * HOUR_SEC;

/** primary と secondary の長さはプランで変わる（無料プランは primary が週枠）ので、名前でなく長さで種類を決める */
function kindOf(seconds: unknown): QuotaWindow["kind"] {
	if (seconds === 5 * HOUR_SEC) return "5h";
	if (seconds === DAY_SEC) return "d";
	if (seconds === 7 * DAY_SEC) return "wk";
	if (typeof seconds === "number" && seconds >= 28 * DAY_SEC && seconds <= 31 * DAY_SEC) return "mo";
	return "x";
}

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function resetOf(input: Record<string, unknown>, now: number): number | null {
	if (isFiniteNumber(input.reset_at)) return input.reset_at * 1000;
	return isFiniteNumber(input.reset_after_seconds) ? now + input.reset_after_seconds * 1000 : null;
}

function usageWindow(input: unknown, scope: string | undefined, now: number): QuotaWindow[] {
	if (!isObject(input)) return [];
	const used = isFiniteNumber(input.used_percent) ? input.used_percent : null;
	return [window(kindOf(input.limit_window_seconds), scope, used === null ? null : 100 - used, resetOf(input, now))];
}

function limitWindows(rateLimit: unknown, scope: string | undefined, now: number): QuotaWindow[] {
	if (!isObject(rateLimit)) return [];
	return [...usageWindow(rateLimit.primary_window, scope, now), ...usageWindow(rateLimit.secondary_window, scope, now)];
}

/** 全体の枠（rate_limit）と、モデルなどごとの枠（additional_rate_limits）。code_review_rate_limit はレビュー機能だけの枠なので出さない */
function windowsOf(payload: Record<string, unknown>, now: number): QuotaWindow[] {
	const additional = Array.isArray(payload.additional_rate_limits) ? payload.additional_rate_limits.filter(isObject) : [];
	const scoped = additional.flatMap((entry) => limitWindows(entry.rate_limit, normalizeScope(entry.limit_name), now));
	return [...limitWindows(payload.rate_limit, undefined, now), ...scoped];
}

function parseBody(body: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(body);
		return isObject(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

async function fetchCodex(context: AdapterContext): Promise<AdapterResult> {
	if (context.host === undefined) return { kind: "unavailable", reason: "NEEDS_HOST" };
	const token = await tokenOf(context);
	if (token === undefined) return { kind: "unavailable", reason: "NOT_SIGNED_IN" };
	let status: number;
	let body: string;
	try {
		({ status, body } = await context.request(USAGE_URL, { headers: headersOf(token), timeoutMs: FETCH_TIMEOUT_MS, maxBytes: MAX_BODY_BYTES, signal: context.signal }));
	} catch (error) {
		// 例外の message は見ない。トークンを含みうるので、決まった形のコードだけを残す
		return { kind: "error", code: (error as { code?: unknown } | null)?.code === "ETIMEDOUT" ? "CODEX_TIMEOUT" : "CODEX_FETCH_FAILED" };
	}
	if (status === 401 || status === 403) return { kind: "error", code: "CODEX_UNAUTHORIZED" };
	if (status < 200 || status > 299) return { kind: "error", code: `CODEX_HTTP_${status}` };
	const parsed = parseBody(body);
	if (parsed === undefined) return { kind: "error", code: "CODEX_UNPARSEABLE" };
	return { kind: "ok", observedAt: context.now(), windows: windowsOf(parsed, context.now()) };
}

export const openAiCodexAdapter: QuotaAdapter = {
	id: "openai-codex",
	displayName: "OpenAI",
	cheap: false,
	fetch: fetchCodex,
};
