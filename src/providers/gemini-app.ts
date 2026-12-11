// Gemini App: 導入済みの pi-gemini-app の取得関数（/gemini-quota と同じもの）に、Pi から受け取ったトークンを渡す。
// 通信するのは pi-gemini-app の関数で、この拡張自身は通信しない。トークンは fetchGemini の局所変数にだけ置く
import { join } from "node:path";
import { isAbsolutePath } from "../core/config.ts";
import { normalizeScope } from "../core/model.ts";
import type { QuotaWindow } from "../core/model.ts";
import { safeCode } from "../core/safety.ts";
import { window } from "./adapter.ts";
import type { AdapterContext, AdapterResult, QuotaAdapter } from "./adapter.ts";

const PACKAGE_NAME = "pi-gemini-app";
const MAX_MANIFEST_BYTES = 256 * 1024;
const FETCH_TIMEOUT_MS = 12_000;
const INCOMPATIBLE: AdapterResult = { kind: "error", code: "GEMINI_INCOMPATIBLE" };

type FetchUsage = (token: string, options: { signal: AbortSignal; timeoutMs: number }) => Promise<{ payload: unknown }>;
type DecodeUsage = (payload: unknown) => { usageRows?: unknown };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const nonEmpty = (value: string | null | undefined): string | undefined => (value === undefined || value === null || value === "" ? undefined : value);

function candidatesOf(context: AdapterContext): string[] {
	const agentDirectory = nonEmpty(context.environment.PI_CODING_AGENT_DIR) ?? join(context.homeDirectory, ".pi", "agent");
	const listed = [nonEmpty(context.config.geminiApp.packageDir), nonEmpty(context.environment.PI_GEMINI_APP_DIR), join(agentDirectory, "npm", "node_modules", PACKAGE_NAME)];
	return listed.filter((candidate): candidate is string => candidate !== undefined && isAbsolutePath(candidate));
}

function isGeminiPackage(context: AdapterContext, directory: string): boolean {
	try {
		const manifest: unknown = JSON.parse(context.readFile(join(directory, "package.json"), MAX_MANIFEST_BYTES) ?? "null");
		return isObject(manifest) && manifest.name === PACKAGE_NAME;
	} catch {
		return false;
	}
}

/** pi-gemini-app の公開 API ではない内部の関数なので、形が合わなければ使わない */
async function loadFunctions(context: AdapterContext, directory: string): Promise<{ fetchUsage: FetchUsage; decodeUsage: DecodeUsage } | undefined> {
	try {
		const [transport, quota] = await Promise.all([
			context.importModule(join(directory, "src", "gateway", "quota-transport.mjs")),
			context.importModule(join(directory, "src", "gateway", "quota.mjs")),
		]);
		const fetchUsage = isObject(transport) ? transport.fetchGoogleUsageInfo : undefined;
		const decodeUsage = isObject(quota) ? quota.decodeUsageInfo : undefined;
		if (typeof fetchUsage !== "function" || typeof decodeUsage !== "function") return undefined;
		return { fetchUsage: fetchUsage as FetchUsage, decodeUsage: decodeUsage as DecodeUsage };
	} catch {
		return undefined;
	}
}

function rowWindow(row: Record<string, unknown>): QuotaWindow {
	const used = typeof row.providerPercent === "number" ? row.providerPercent : null;
	const resetsAt = typeof row.providerTimestamp === "string" ? Date.parse(row.providerTimestamp) : Number.NaN;
	const remaining = used === null ? null : 100 - used;
	const reset = Number.isFinite(resetsAt) ? resetsAt : null;
	// groupType は 1 が 5 時間枠、2 が週枠（/gemini-quota の表示と突き合わせた対応）
	if (row.groupType === 1) return window("5h", undefined, remaining, reset);
	if (row.groupType === 2) return window("wk", undefined, remaining, reset);
	return window("x", normalizeScope(row.label), remaining, reset);
}

async function tokenOf(context: AdapterContext): Promise<string | undefined> {
	try {
		return nonEmpty(await context.host?.apiKey("gemini-app"));
	} catch {
		return undefined;
	}
}

async function fetchGemini(context: AdapterContext): Promise<AdapterResult> {
	if (context.host === undefined) return { kind: "unavailable", reason: "NEEDS_HOST" };
	const directory = candidatesOf(context).find((candidate) => isGeminiPackage(context, candidate));
	if (directory === undefined) return { kind: "unavailable", reason: "NOT_INSTALLED" };
	const token = await tokenOf(context);
	if (token === undefined) return { kind: "unavailable", reason: "NOT_SIGNED_IN" };
	const functions = await loadFunctions(context, directory);
	if (functions === undefined) return INCOMPATIBLE;
	try {
		const { payload } = await functions.fetchUsage(token, { signal: context.signal, timeoutMs: FETCH_TIMEOUT_MS });
		const decoded = functions.decodeUsage(payload);
		const rows = Array.isArray(decoded?.usageRows) ? decoded.usageRows.filter(isObject) : [];
		return { kind: "ok", observedAt: context.now(), windows: rows.map(rowWindow) };
	} catch (error) {
		// 例外の message は見ない。トークンを含みうるので、決まった形のコードだけを残す
		return { kind: "error", code: safeCode((error as { code?: unknown } | null)?.code, "GEMINI_FETCH_FAILED") };
	}
}

export const geminiAppAdapter: QuotaAdapter = {
	id: "gemini-app",
	displayName: "Gemini",
	cheap: false,
	fetch: fetchGemini,
};
