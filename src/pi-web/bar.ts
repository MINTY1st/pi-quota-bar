// Pi Web の画面に足す、残量のリングのスクリプト。
// 下の関数はブラウザーで動く。buildBarScript が関数の中身をそのまま文字にして並べるので、
// それぞれの関数は、ここに並ぶ関数と SETTINGS のほかは、モジュールの外のものを使わない（import も置かない）。
// 時間と枠の名前の整形は、/quota の本文（view/summary.ts）も同じ関数を使う。

export type Lang = "en" | "ja";
export interface BarWindow {
	kind: string;
	scope: string | undefined;
	percent: number | null;
	resetSec: number | null;
}
export interface BarProvider {
	id: string;
	name: string;
	status: string;
	fetchedAtSec: number | null;
	errorCode: string | null;
	windows: BarWindow[];
}
export interface BarModel {
	lang: Lang;
	ring: "lowest" | "first";
	staleSec: number;
	providers: BarProvider[];
}

const MESSAGES = {
	en: {
		kinds: { "5h": "5h", d: "Day", wk: "Week", mo: "Month" } as Record<string, string>,
		other: "Other",
		justNow: "just now",
		ago: { m: "{n}m ago", h: "{n}h ago", d: "{n}d ago" } as Record<string, string>,
		underMinute: "<1m",
		minutes: "{m}m",
		hours: "{h}h {m}m",
		days: "{d}d {h}h",
	},
	ja: {
		kinds: { "5h": "5時間", d: "日", wk: "週", mo: "月" } as Record<string, string>,
		other: "その他",
		justNow: "たった今",
		ago: { m: "{n}分前", h: "{n}時間前", d: "{n}日前" } as Record<string, string>,
		underMinute: "1分未満",
		minutes: "{m}分",
		hours: "{h}時間{m}分",
		days: "{d}日{h}時間",
	},
};

export const SETTINGS = {
	messages: MESSAGES,
	maxLength: 2000,
	maxItems: 8,
};

export function messagesOf(lang: string): typeof MESSAGES.en {
	return lang === "ja" ? SETTINGS.messages.ja : SETTINGS.messages.en;
}

export function escapeHtml(text: string): string {
	return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function formatAgo(milliseconds: number, lang: string): string {
	const messages = messagesOf(lang);
	const minutes = Math.floor(milliseconds / 60000);
	if (!(minutes >= 1)) return messages.justNow;
	if (minutes < 60) return messages.ago.m.replace("{n}", String(minutes));
	if (minutes < 1440) return messages.ago.h.replace("{n}", String(Math.floor(minutes / 60)));
	return messages.ago.d.replace("{n}", String(Math.floor(minutes / 1440)));
}

export function formatRemaining(milliseconds: number, lang: string): string {
	const messages = messagesOf(lang);
	const minutes = Math.floor(milliseconds / 60000);
	if (!(minutes >= 1)) return messages.underMinute;
	if (minutes < 60) return messages.minutes.replace("{m}", String(minutes));
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return messages.hours.replace("{h}", String(hours)).replace("{m}", String(minutes % 60));
	return messages.days.replace("{d}", String(Math.floor(hours / 24))).replace("{h}", String(hours % 24));
}

export function windowLabel(window: Pick<BarWindow, "kind" | "scope">, lang: string): string {
	const messages = messagesOf(lang);
	const base = messages.kinds[window.kind];
	if (base === undefined) return window.scope || messages.other;
	return window.scope ? `${window.scope} ${base}` : base;
}

/** head の 1 語を読む。知らないキーは読み飛ばす */
export function readHead(model: BarModel, token: string): void {
	const pair = token.split("=");
	if (pair[0] === "lang" && (pair[1] === "en" || pair[1] === "ja")) model.lang = pair[1];
	if (pair[0] === "ring" && (pair[1] === "lowest" || pair[1] === "first")) model.ring = pair[1];
	if (pair[0] === "stale" && /^[0-9]{1,6}$/.test(pair[1] || "")) model.staleSec = Number(pair[1]);
}

export function readWindow(token: string): BarWindow | undefined {
	const match = /^(5h|d|wk|mo|x)(?::([A-Za-z0-9._/-]{1,24}))?=([0-9]{1,3}|-)(?:@([0-9]{1,12}))?$/.exec(token);
	if (!match) return undefined;
	const percent = match[3] === "-" ? null : Number(match[3]);
	if (percent !== null && percent > 100) return undefined;
	return { kind: match[1], scope: match[2] || undefined, percent, resetSec: match[4] ? Number(match[4]) : null };
}

/** プロバイダの n=・s=・t=・e= の語。形に合わない値は読み飛ばす */
export function readField(provider: BarProvider, key: string, value: string): void {
	if (key === "n=" && /^[A-Za-z0-9._/-]{1,24}$/.test(value)) provider.name = value;
	if (key === "s=" && /^(ok|pending|error)$/.test(value)) provider.status = value;
	if (key === "t=" && /^[0-9]{1,12}$/.test(value)) provider.fetchedAtSec = Number(value);
	if (key === "e=" && /^[A-Z0-9_]{2,40}$/.test(value)) provider.errorCode = value;
}

/** プロバイダの 1 語を読む。知らない語は読み飛ばす */
export function readToken(provider: BarProvider, token: string): void {
	const window = readWindow(token);
	if (!window) readField(provider, token.slice(0, 2), token.slice(2));
	else if (provider.windows.length < SETTINGS.maxItems) provider.windows.push(window);
}

export function readSegment(segment: string): BarProvider | undefined {
	const tokens = segment.split(" ");
	const id = tokens[0] || "";
	if (!/^[a-z][a-z0-9-]{1,23}$/.test(id)) return undefined;
	const provider: BarProvider = { id, name: id, status: "pending", fetchedAtSec: null, errorCode: null, windows: [] };
	for (const token of tokens.slice(1)) readToken(provider, token);
	return provider;
}

/** ステータスの文字列を読む。形に合わなければ undefined（その項目に手を付けない） */
export function parseWire(text: string): BarModel | undefined {
	if (typeof text !== "string" || text.length > SETTINGS.maxLength || !/^[A-Za-z0-9 ._:/@=|-]+$/.test(text)) return undefined;
	const normalized = text.replace(/ +/g, " ").trim();
	if (normalized.indexOf("qb1 ") !== 0) return undefined;
	const parts = normalized.split(" | ");
	const model: BarModel = { lang: "en", ring: "lowest", staleSec: 1800, providers: [] };
	for (const token of parts[0].split(" ").slice(1)) readHead(model, token);
	for (const segment of parts.slice(1)) {
		const provider = readSegment(segment);
		if (provider && model.providers.length < SETTINGS.maxItems) model.providers.push(provider);
	}
	return model;
}
