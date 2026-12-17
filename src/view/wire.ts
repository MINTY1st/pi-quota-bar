// スナップショットを、Pi Web のステータスに流す 1 行（ワイヤ文字列）にする。読むのは pi-web/bar.ts の parseWire
import type { QuotaConfig } from "../core/config.ts";
import { normalizeScope } from "../core/model.ts";
import type { ProviderState, QuotaWindow, Snapshot } from "../core/model.ts";
import type { BarModel, BarProvider } from "../pi-web/bar.ts";

const MAX_LENGTH = 2000;

const seconds = (milliseconds: number): number => Math.floor(milliseconds / 1000);

/** 0 を使い切りだけに使うため、0 より大きく 1 未満は 1 にする */
function percentText(window: QuotaWindow): string {
	const value = window.remainingPercent;
	if (value === null || !window.active) return "-";
	return String(value > 0 && value < 1 ? 1 : Math.round(value));
}

/** ワイヤ文字列に載せる残量。効いていない枠と分からない枠は null */
export function shownPercent(window: QuotaWindow): number | null {
	const text = percentText(window);
	return text === "-" ? null : Number(text);
}

function windowToken(window: QuotaWindow): string {
	const scope = window.scope === undefined ? "" : `:${window.scope}`;
	const reset = window.resetsAt === null ? "" : `@${seconds(window.resetsAt)}`;
	return `${window.kind}${scope}=${percentText(window)}${reset}`;
}

function segment(id: string, name: string, state: ProviderState): string {
	const tokens = [id, `n=${normalizeScope(name) ?? id}`, `s=${state.status}`];
	if (state.status === "error" && state.errorCode !== null) tokens.push(`e=${state.errorCode}`);
	if (state.fetchedAt !== null) tokens.push(`t=${seconds(state.fetchedAt)}`);
	return [...tokens, ...state.windows.filter((window) => window.kind !== "wke").map(windowToken)].join(" ");
}

/** 表示するプロバイダが無ければ undefined（ステータスを消す） */
export function buildWire(snapshot: Snapshot, config: QuotaConfig, names: Record<string, string>): string | undefined {
	const shown = config.providers.filter((id) => snapshot.providers[id] !== undefined);
	if (shown.length === 0) return undefined;
	let text = `qb1 lang=${config.locale} ring=${config.ring} stale=${config.staleAfterSec}`;
	for (const id of shown) {
		const next = `${text} | ${segment(id, names[id] ?? id, snapshot.providers[id]!)}`;
		// 上限を超えるプロバイダは出さない（読み手が全体を捨てないように）
		if (next.length > MAX_LENGTH) break;
		text = next;
	}
	return text;
}

/** 画面と同じ規則でリングの値を選ぶための、ワイヤ文字列を読んだときと同じ形 */
export function toBarModel(snapshot: Snapshot, config: QuotaConfig, names: Record<string, string>): BarModel {
	const providers: BarProvider[] = config.providers.flatMap((id) => {
		const state = snapshot.providers[id];
		if (state === undefined) return [];
		const windows = state.windows.map((window) => ({ kind: window.kind, scope: window.scope, percent: shownPercent(window), resetSec: window.resetsAt === null ? null : seconds(window.resetsAt) }));
		return [{ id, name: names[id] ?? id, status: state.status, fetchedAtSec: state.fetchedAt === null ? null : seconds(state.fetchedAt), errorCode: state.errorCode, windows }];
	});
	return { lang: config.locale, ring: config.ring, staleSec: config.staleAfterSec, providers };
}
