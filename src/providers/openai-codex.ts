// OpenAI（ChatGPT のサブスクの Codex の枠）: Pi が持つ openai-codex のトークンで、Codex CLI と同じ使用量の API を読む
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

function usageWindow(input: unknown, now: number): QuotaWindow[] {
	if (!isObject(input)) return [];
	const used = isFiniteNumber(input.used_percent) ? input.used_percent : null;
	return [window(kindOf(input.limit_window_seconds), undefined, used === null ? null : 100 - used, resetOf(input, now))];
}

function windowsOf(rateLimit: unknown, now: number): QuotaWindow[] {
	if (!isObject(rateLimit)) return [];
	return [...usageWindow(rateLimit.primary_window, now), ...usageWindow(rateLimit.secondary_window, now)];
}

async function fetchCodex(context: AdapterContext): Promise<AdapterResult> {
	if (context.host === undefined) return { kind: "unavailable", reason: "NEEDS_HOST" };
	const token = await tokenOf(context);
	if (token === undefined) return { kind: "unavailable", reason: "NOT_SIGNED_IN" };
	const { body } = await context.request(USAGE_URL, { headers: headersOf(token), timeoutMs: FETCH_TIMEOUT_MS, maxBytes: MAX_BODY_BYTES, signal: context.signal });
	const parsed = JSON.parse(body) as Record<string, unknown>;
	return { kind: "ok", observedAt: context.now(), windows: windowsOf(parsed.rate_limit, context.now()) };
}

export const openAiCodexAdapter: QuotaAdapter = {
	id: "openai-codex",
	displayName: "OpenAI",
	cheap: false,
	fetch: fetchCodex,
};
