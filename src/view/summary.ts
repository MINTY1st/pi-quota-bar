// 人が読む表示。リングを出せない所のステータスの 1 行と、/quota と CLI の show の本文
import type { QuotaConfig } from "../core/config.ts";
import type { Snapshot } from "../core/model.ts";
import { redact } from "../core/safety.ts";
import { formatAgo, formatRemaining, isPastReset, ringOf, visibleWindows, windowLabel } from "../pi-web/bar.ts";
import type { BarProvider, BarWindow } from "../pi-web/bar.ts";
import { toBarModel } from "./wire.ts";

const TEXT = {
	en: {
		summary: "Quota:",
		title: "Quota (remaining)",
		resetsIn: "resets in {t}",
		reset: "reset",
		inactive: "not active",
		failed: "could not refresh ({code})",
		pending: "no data yet",
		notShown: "Not shown:",
		notes: "Notes:",
		empty: "No quota data yet.",
		reasons: { NOT_INSTALLED: "not installed", NOT_SIGNED_IN: "not signed in", NEEDS_HOST: "available only inside Pi" } as Record<string, string>,
	},
	ja: {
		summary: "残量:",
		title: "残量",
		resetsIn: "リセットまで {t}",
		reset: "リセット済み",
		inactive: "無効",
		failed: "更新できませんでした（{code}）",
		pending: "まだデータがありません",
		notShown: "表示していない:",
		notes: "注記:",
		empty: "まだ残量のデータがありません。",
		reasons: { NOT_INSTALLED: "未導入", NOT_SIGNED_IN: "未サインイン", NEEDS_HOST: "Pi の中でだけ取得できる" } as Record<string, string>,
	},
};

export interface ReportInput {
	snapshot: Snapshot;
	config: QuotaConfig;
	names: Record<string, string>;
	unavailable: ReadonlyMap<string, string>;
	notes: string[];
	now: number;
}

/** リングと同じ規則で選んだ値の 1 行。表示するプロバイダが無ければ undefined */
export function summaryLine(snapshot: Snapshot, config: QuotaConfig, names: Record<string, string>, now: number): string | undefined {
	const model = toBarModel(snapshot, config, names);
	if (model.providers.length === 0) return undefined;
	const parts = model.providers.map((provider) => {
		const { percent } = ringOf(provider, model, now);
		const value = percent !== null ? `${percent}%` : provider.status === "error" ? "!" : "–";
		return `${provider.name} ${value}`;
	});
	return `${TEXT[config.locale].summary} ${parts.join(" · ")}`;
}

function headLine(provider: BarProvider, text: (typeof TEXT)["en"], lang: string, now: number): string {
	const parts = [provider.name];
	if (provider.fetchedAtSec !== null) parts.push(formatAgo(now - provider.fetchedAtSec * 1000, lang));
	if (provider.status === "pending") parts.push(text.pending);
	if (provider.status === "error") parts.push(text.failed.replace("{code}", provider.errorCode ?? "UNKNOWN"));
	return parts.join(" · ");
}

function windowLine(window: BarWindow, active: boolean, text: (typeof TEXT)["en"], lang: string, now: number, width: number): string {
	const percent = window.percent === null ? "—" : `${window.percent}%`;
	let detail = "";
	if (!active) detail = text.inactive;
	else if (window.resetSec !== null) detail = isPastReset(window, now) ? text.reset : text.resetsIn.replace("{t}", formatRemaining(window.resetSec * 1000 - now, lang));
	return `  ${windowLabel(window, lang).padEnd(width)}  ${percent.padStart(4)}   ${detail}`.trimEnd();
}

function providerLines(input: ReportInput, provider: BarProvider): string[] {
	const lang = input.config.locale;
	const text = TEXT[lang];
	const states = input.snapshot.providers[provider.id]?.windows ?? [];
	const windows = visibleWindows(provider, input.config.staleAfterSec, input.now);
	const width = Math.max(0, ...windows.map((window) => windowLabel(window, lang).length));
	const lines = windows.map((window) => {
		const active = states[provider.windows.indexOf(window)]?.active !== false;
		return windowLine(window, active, text, lang, input.now, width);
	});
	return [headLine(provider, text, lang, input.now), ...lines];
}

/** /quota と CLI の show の本文。最後の防御として redact を通す */
export function renderReport(input: ReportInput): string {
	const text = TEXT[input.config.locale];
	const model = toBarModel(input.snapshot, input.config, input.names);
	const lines = [text.title, ...(model.providers.length === 0 ? [text.empty] : model.providers.flatMap((provider) => providerLines(input, provider)))];
	const hidden = [...input.unavailable].filter(([id]) => input.snapshot.providers[id] === undefined && input.config.providers.includes(id));
	if (hidden.length > 0) lines.push(`${text.notShown} ${hidden.map(([id, reason]) => `${id} (${text.reasons[reason] ?? reason})`).join(", ")}`);
	if (input.notes.length > 0) lines.push(text.notes, ...input.notes.map((note) => `  - ${note}`));
	return redact(lines.join("\n"));
}
