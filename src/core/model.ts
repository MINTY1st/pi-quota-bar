// 残量の型と正規化。アダプタの結果も、ディスクから読んだ値も、必ずここを通す
import { safeCode } from "./safety.ts";

export type WindowKind = "5h" | "d" | "wk" | "wke" | "mo" | "x";
export interface QuotaWindow {
	kind: WindowKind;
	/** モデルやグループの名前。無ければ全体の枠 */
	scope: string | undefined;
	/** 残量 0〜100。分からなければ null */
	remainingPercent: number | null;
	/** 枠が切り替わる時刻（Unix ミリ秒）。分からなければ null */
	resetsAt: number | null;
	/** false は「今はこの枠が効いていない」 */
	active: boolean;
}
export type ProviderStatus = "ok" | "pending" | "error";
export interface ProviderState {
	status: ProviderStatus;
	/** 表示している枠を観測した時刻（Unix ミリ秒） */
	fetchedAt: number | null;
	/** 最後に取得を試みた時刻 */
	attemptAt: number | null;
	/** 続けて失敗した回数 */
	failures: number;
	errorCode: string | null;
	windows: QuotaWindow[];
}
export interface Snapshot {
	v: 1;
	providers: Record<string, ProviderState>;
}

export const WINDOW_KINDS: readonly WindowKind[] = ["5h", "d", "wk", "wke", "mo", "x"];
export const PROVIDER_ID = /^[a-z][a-z0-9-]{1,23}$/;
const MAX_WINDOWS = 8;
const MAX_PROVIDERS = 8;
const MAX_SCOPE_LENGTH = 24;
const STATUSES: readonly ProviderStatus[] = ["ok", "pending", "error"];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const positiveOrNull = (value: unknown): number | null => (isFiniteNumber(value) && value > 0 ? value : null);

export const emptySnapshot = (): Snapshot => ({ v: 1, providers: {} });

/** 画面と端末に出せる文字だけにする。空になれば undefined */
export function normalizeScope(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const cleaned = value.replace(/[^A-Za-z0-9._/-]/g, "-").slice(0, MAX_SCOPE_LENGTH);
	return cleaned === "" ? undefined : cleaned;
}

function normalizeWindow(input: Record<string, unknown>): QuotaWindow {
	const kind = WINDOW_KINDS.includes(input.kind as WindowKind) ? (input.kind as WindowKind) : "x";
	const percent = input.remainingPercent;
	return {
		kind,
		scope: kind === "wke" ? undefined : normalizeScope(input.scope),
		remainingPercent: isFiniteNumber(percent) ? Math.min(100, Math.max(0, percent)) : null,
		resetsAt: positiveOrNull(input.resetsAt),
		active: input.active !== false,
	};
}

const rankOf = (window: QuotaWindow): number => WINDOW_KINDS.indexOf(window.kind) * 2 + (window.scope === undefined ? 0 : 1);

export function normalizeWindows(input: unknown): QuotaWindow[] {
	if (!Array.isArray(input)) return [];
	const windows = input.filter(isObject).slice(0, MAX_WINDOWS).map(normalizeWindow);
	// sort は安定なので、同じ順位の枠はアダプタが返した順に残る
	return windows.sort((left, right) => rankOf(left) - rankOf(right));
}

function normalizeProvider(input: Record<string, unknown>): ProviderState {
	const status = STATUSES.includes(input.status as ProviderStatus) ? (input.status as ProviderStatus) : "error";
	const failures = Number.isInteger(input.failures) && (input.failures as number) > 0 ? (input.failures as number) : 0;
	const errorCode = input.errorCode === null || input.errorCode === undefined ? null : safeCode(input.errorCode, "UNKNOWN");
	return {
		status,
		fetchedAt: positiveOrNull(input.fetchedAt),
		attemptAt: positiveOrNull(input.attemptAt),
		failures,
		errorCode: status === "error" && errorCode === null ? "UNKNOWN" : errorCode,
		windows: normalizeWindows(input.windows),
	};
}

export function normalizeSnapshot(input: unknown): Snapshot {
	if (!isObject(input) || input.v !== 1 || !isObject(input.providers)) return emptySnapshot();
	const entries = Object.entries(input.providers).filter(([id, state]) => PROVIDER_ID.test(id) && isObject(state));
	const providers: Record<string, ProviderState> = {};
	for (const [id, state] of entries.slice(0, MAX_PROVIDERS)) providers[id] = normalizeProvider(state as Record<string, unknown>);
	return { v: 1, providers };
}

/** 設定が異なるプロセスや、推定を通常の枠として扱う旧版に渡さない。 */
export function withoutEstimates(snapshot: Snapshot): Snapshot {
	const providers = Object.fromEntries(Object.entries(snapshot.providers).map(([id, state]) => {
		const windows = state.windows.filter((window) => window.kind !== "wke");
		return [id, { ...state, windows }];
	}));
	return { ...snapshot, providers };
}
