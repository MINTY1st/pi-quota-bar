// Antigravity: `agy usage --json` を実行して、グループごとの 5 時間枠と週枠を読む
import { normalizeScope } from "../core/model.ts";
import type { QuotaWindow } from "../core/model.ts";
import { window } from "./adapter.ts";
import type { AdapterContext, AdapterResult, QuotaAdapter } from "./adapter.ts";

const MAX_OUTPUT_BYTES = 1024 * 1024;
// 設計の /sign ?in|log ?in|unauth/i に、signed in・logged in の形を足した
const SIGN_IN_HINT = /sign(?:ed)? ?in|log(?:ged)? ?in|unauth/i;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function scopeOf(name: unknown): string | undefined {
	const text = typeof name === "string" ? name : "";
	if (/^gemini/i.test(text)) return "Gemini";
	if (/claude|gpt/i.test(text)) return "Claude/GPT";
	return normalizeScope(text);
}

function kindOf(windowName: unknown): QuotaWindow["kind"] {
	if (windowName === "5h") return "5h";
	if (windowName === "weekly") return "wk";
	return "x";
}

function bucketWindow(bucket: Record<string, unknown>, scope: string | undefined): QuotaWindow {
	const fraction = bucket.remaining_fraction;
	const resetsAt = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : Number.NaN;
	return window(kindOf(bucket.window), scope, typeof fraction === "number" ? fraction * 100 : null, Number.isFinite(resetsAt) ? resetsAt : null, bucket.disabled !== true);
}

function windowsOf(groups: unknown[]): QuotaWindow[] {
	return groups.filter(isObject).flatMap((group) => {
		const scope = scopeOf(group.name);
		const buckets = Array.isArray(group.buckets) ? group.buckets.filter(isObject) : [];
		return buckets.map((bucket) => bucketWindow(bucket, scope));
	});
}

/** ログの行が前に付くことがあるので、{ で始まる最初の行から後ろを JSON として読む */
function parseOutput(stdout: string): unknown {
	const lines = stdout.split(/\r?\n/);
	const start = lines.findIndex((line) => line.trimStart().startsWith("{"));
	try {
		return JSON.parse(start < 0 ? stdout : lines.slice(start).join("\n"));
	} catch {
		return undefined;
	}
}

function groupsOf(parsed: unknown): unknown[] | undefined {
	if (!isObject(parsed) || !isObject(parsed.command) || !isObject(parsed.command.data)) return undefined;
	const groups = parsed.command.data.groups;
	return Array.isArray(groups) ? groups : undefined;
}

function interpret(stdout: string, now: number): AdapterResult {
	const parsed = parseOutput(stdout);
	const groups = groupsOf(parsed);
	if (groups !== undefined) return { kind: "ok", observedAt: now, windows: windowsOf(groups) };
	const response = isObject(parsed) && typeof parsed.response === "string" ? parsed.response : stdout;
	return SIGN_IN_HINT.test(response) ? { kind: "unavailable", reason: "NOT_SIGNED_IN" } : { kind: "error", code: "AGY_UNPARSEABLE" };
}

async function fetchAntigravity(context: AdapterContext): Promise<AdapterResult> {
	const { command, timeoutSec } = context.config.antigravity;
	let stdout: string;
	try {
		({ stdout } = await context.run(command, ["usage", "--json"], { timeoutMs: timeoutSec * 1000, maxBytes: MAX_OUTPUT_BYTES }));
	} catch (error) {
		const code = (error as { code?: unknown }).code;
		if (code === "ENOENT") return { kind: "unavailable", reason: "NOT_INSTALLED" };
		return { kind: "error", code: code === "ETIMEDOUT" ? "AGY_TIMEOUT" : "AGY_FAILED" };
	}
	return interpret(stdout, context.now());
}

export const antigravityAdapter: QuotaAdapter = {
	id: "antigravity",
	displayName: "Antigravity",
	cheap: false,
	fetch: fetchAntigravity,
};
