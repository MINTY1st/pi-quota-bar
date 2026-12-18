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
		estimate: "Fable week (estimate)",
		justNow: "just now",
		ago: { m: "{n}m ago", h: "{n}h ago", d: "{n}d ago" } as Record<string, string>,
		underMinute: "<1m",
		minutes: "{m}m",
		hours: "{h}h {m}m",
		days: "{d}d {h}h",
		left: "{name}: {p}% left",
		noData: "{name}: no data",
		reset: "reset",
		pending: "No data yet. It appears after the next response.",
		failed: "Could not refresh ({code}).",
		empty: "No limits reported.",
	},
	ja: {
		kinds: { "5h": "5時間", d: "日", wk: "週", mo: "月" } as Record<string, string>,
		other: "その他",
		estimate: "Fable週（推定）",
		justNow: "たった今",
		ago: { m: "{n}分前", h: "{n}時間前", d: "{n}日前" } as Record<string, string>,
		underMinute: "1分未満",
		minutes: "{m}分",
		hours: "{h}時間{m}分",
		days: "{d}日{h}時間",
		left: "{name}: 残り {p}%",
		noData: "{name}: データなし",
		reset: "リセット済み",
		pending: "まだデータがありません。次の応答の後に表示されます",
		failed: "更新できませんでした（{code}）",
		empty: "上限の情報がありません",
	},
};

const TABLE = {
	providers: [
		["claude-code", "Claude"],
		["gemini-app", "Gemini"],
		["antigravity", "Antigravity"],
		["openai-codex", "OpenAI"],
	] as Array<[string, string]>,
	minLines: 4,
	maxLines: 39,
	maxLineLength: 256,
	maxProviders: 4,
	minStaleSec: 60,
	maxStaleSec: 86400,
	en: {
		key: "Quota details",
		estimate: MESSAGES.en.estimate,
		summaryPrefix: "Quota: ",
		ringPrefix: "Ring: ",
		rings: { lowest: "lowest remaining", first: "first limit" } as Record<string, string>,
		fadePrefix: "Fade after ",
		fadeSuffix: " seconds",
		columns: "Limit [group] | Left | Reset (UTC)",
		checkedPrefix: "Checked ",
		checkedSuffix: " UTC",
		notChecked: "Not checked",
		pending: "Pending",
		failedPrefix: "Could not refresh (",
		failedSuffix: ")",
		kinds: { "5h": "5h", d: "Day", wk: "Week", mo: "Month", x: "Other" } as Record<string, string>,
	},
	ja: {
		key: "残量の内訳",
		estimate: MESSAGES.ja.estimate,
		summaryPrefix: "残量: ",
		ringPrefix: "リング: ",
		rings: { lowest: "最小残量", first: "先頭の枠" } as Record<string, string>,
		fadePrefix: "薄くなるまで ",
		fadeSuffix: "秒",
		columns: "枠 [グループ] | 残量 | リセット (UTC)",
		checkedPrefix: "取得 ",
		checkedSuffix: " UTC",
		notChecked: "未取得",
		pending: "取得待ち",
		failedPrefix: "更新失敗 (",
		failedSuffix: ")",
		kinds: { "5h": "5時間", d: "日", wk: "週", mo: "月", x: "その他" } as Record<string, string>,
	},
};

export const SETTINGS = {
	messages: MESSAGES,
	table: TABLE,
	maxLength: 2000,
	maxItems: 8,
	/**
	 * 自作の汎用図形（14×14、線だけ）: ✳・✦・A・六角形の字形。各社のロゴの複製やパスのトレースはしない。
	 * 色は状態の色（ok・warn・crit）と重ねない。リングの弧の色とアイコンの色が同じだと、残量の警告と見分けられないため。
	 * 差し替えるときはこの表だけを変える
	 */
	icons: {
		"claude-code": { color: "var(--qb-icon-claude, #f2a36b)", paths: ["M7 1.5L7 12.5", "M1.5 7L12.5 7", "M3.1 3.1L10.9 10.9", "M10.9 3.1L3.1 10.9"] },
		"gemini-app": { color: "var(--ansi-blue, #6ea8fe)", paths: ["M7 1.2C7.5 4.9 9.1 6.5 12.8 7C9.1 7.5 7.5 9.1 7 12.8C6.5 9.1 4.9 7.5 1.2 7C4.9 6.5 6.5 4.9 7 1.2Z"] },
		antigravity: { color: "var(--ansi-magenta, #c586c0)", paths: ["M2.6 12.3L7 1.7L11.4 12.3", "M4.5 8.6H9.5"] },
		"openai-codex": { color: "var(--ansi-green, #7fc8a0)", paths: ["M7 1.6L11.7 4.3V9.7L7 12.4L2.3 9.7V4.3Z"] },
		generic: { color: "var(--text-muted, #a9a9b2)", paths: ["M2.5 9.5A4.5 4.5 0 0 1 11.5 9.5", "M7 9.5L9.2 6"] },
	} as Record<string, { color: string; paths: string[] }>,
	radius: 12,
	styleId: "pi-quota-bar-style",
	hiddenAttribute: "data-pi-quota-bar-hidden",
	popoverId: "pi-quota-bar-popover",
	ringSelector: ".pi-quota-bar [data-qb-provider]",
	closeDelayMs: 150,
	scanDelayMs: 50,
	refreshMs: 30000,
	popoverWidth: 320,
	css: [
		".extension-status-item[data-pi-quota-bar] > :not(.pi-quota-bar) { display: none }",
		".extension-status-item[data-pi-quota-bar] { display: inline-flex; align-items: center; padding: 0 8px }",
		".extension-status-item.extension-status-command[data-pi-quota-bar] { display: none !important }",
		".extension-widget-trigger[data-pi-quota-bar-hidden], .extension-widget-panel[data-pi-quota-bar-hidden] { display: none !important }",
		".extension-widget-panels:has(> .extension-widget-panel[data-pi-quota-bar-hidden]) { display: none !important }",
		".extension-widget-triggers:not(:has(> .extension-widget-trigger:not([data-pi-quota-bar-hidden]))) { display: none !important }",
		".pi-quota-bar[data-qb-beside] { display: inline-flex; align-items: center; padding: 0 8px }",
		".pi-quota-bar .qb-pill { display: inline-flex; gap: 2px; align-items: center }",
		".pi-quota-bar .qb-ring { display: inline-flex; padding: 1px; margin: 0; border: 0; border-radius: 50%; background: transparent; cursor: pointer; line-height: 0 }",
		".pi-quota-bar .qb-ring:hover, .pi-quota-bar .qb-ring[aria-expanded=true] { background: var(--bg-hover, #2e2e2e) }",
		".pi-quota-bar .qb-ring[data-qb-stale='1'] { opacity: .55 }",
		".pi-quota-bar circle { fill: none; stroke-width: 2.5; stroke-linecap: round }",
		".pi-quota-bar .qb-track { stroke: var(--border, #454545) }",
		"[data-qb-level=ok] .qb-arc, .qb-row[data-qb-level=ok] .qb-fill { stroke: var(--text, #e8e8e8); background: var(--text, #e8e8e8) }",
		"[data-qb-level=warn] .qb-arc, .qb-row[data-qb-level=warn] .qb-fill { stroke: var(--ansi-yellow, #d7a65a); background: var(--ansi-yellow, #d7a65a) }",
		"[data-qb-level=crit] .qb-arc, .qb-row[data-qb-level=crit] .qb-fill { stroke: var(--ansi-red, #e06c75); background: var(--ansi-red, #e06c75) }",
		".qb-glyph { fill: none; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round }",
		"#pi-quota-bar-popover { position: fixed; z-index: 2147483100; box-sizing: border-box; padding: 10px 12px; background: var(--bg-panel, #222); border: 1px solid var(--border, #454545); border-radius: 10px; color: var(--text, #e8e8e8); font: 12px/1.5 var(--font-ui, system-ui, sans-serif); font-variant-numeric: tabular-nums; box-shadow: 0 12px 32px rgba(0,0,0,.45) }",
		"#pi-quota-bar-popover .qb-pop-head { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 6px }",
		"#pi-quota-bar-popover .qb-pop-title { display: inline-flex; gap: 6px; align-items: center; font-weight: 600 }",
		"#pi-quota-bar-popover .qb-pop-age, #pi-quota-bar-popover .qb-reset, #pi-quota-bar-popover .qb-pop-note { color: var(--text-muted, #a9a9b2) }",
		"#pi-quota-bar-popover .qb-pop-rows { display: grid; grid-template-columns: minmax(0, max-content) auto minmax(40px, 1fr) auto; gap: 0 8px; align-items: center }",
		"#pi-quota-bar-popover .qb-row { display: contents }",
		"#pi-quota-bar-popover .qb-row > span { white-space: nowrap }",
		"#pi-quota-bar-popover .qb-label { overflow: hidden; text-overflow: ellipsis }",
		"#pi-quota-bar-popover .qb-pct { text-align: right }",
		"#pi-quota-bar-popover .qb-meter { display: block; height: 4px; border-radius: 2px; background: var(--border, #454545); overflow: hidden }",
		"#pi-quota-bar-popover .qb-fill { display: block; height: 100% }",
		"#pi-quota-bar-popover .qb-row[data-qb-state=reset] .qb-pct, #pi-quota-bar-popover .qb-row[data-qb-state=reset] .qb-meter { opacity: .5 }",
		"#pi-quota-bar-popover .qb-pop-note { margin-top: 6px }",
	],
};

export function tableOf(lang: string): typeof TABLE.en {
	return lang === "ja" ? SETTINGS.table.ja : SETTINGS.table.en;
}

export function padTwo(value: number): string {
	return value < 10 ? `0${value}` : String(value);
}

export function formatUtcSec(epochSec: number): string | undefined {
	if (typeof epochSec !== "number" || !Number.isInteger(epochSec) || epochSec <= 0 || epochSec > 253402300799) return undefined;
	const date = new Date(epochSec * 1000);
	const dayPart = `${String(date.getUTCFullYear()).padStart(4, "0")}-${padTwo(date.getUTCMonth() + 1)}-${padTwo(date.getUTCDate())}`;
	const timePart = `${padTwo(date.getUTCHours())}:${padTwo(date.getUTCMinutes())}:${padTwo(date.getUTCSeconds())}`;
	return `${dayPart} ${timePart}`;
}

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
	if (window.kind === "wke") return messages.estimate;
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

export function parseUtcSec(text: string): number | undefined {
	const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(text);
	if (!match) return undefined;
	const milliseconds = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
	if (!isFinite(milliseconds) || milliseconds <= 0) return undefined;
	const epochSec = Math.floor(milliseconds / 1000);
	return formatUtcSec(epochSec) === text ? epochSec : undefined;
}

export function providerIdForName(displayName: string): string | undefined {
	const pairs = SETTINGS.table.providers;
	for (let index = 0; index < pairs.length; index++) {
		if (pairs[index][1] === displayName) return pairs[index][0];
	}
	return undefined;
}

export function kindForTableLabel(label: string, words: typeof TABLE.en): string | undefined {
	const keys = Object.keys(words.kinds);
	for (let index = 0; index < keys.length; index++) {
		const kind = keys[index];
		if (words.kinds[kind] === label) return kind;
	}
	return undefined;
}

export function parseFadeSeconds(fade: string, words: typeof TABLE.en): number | undefined {
	if (fade.indexOf(words.fadePrefix) !== 0 || fade.slice(fade.length - words.fadeSuffix.length) !== words.fadeSuffix) return undefined;
	const digits = fade.slice(words.fadePrefix.length, fade.length - words.fadeSuffix.length);
	if (!/^[1-9][0-9]{1,4}$/.test(digits)) return undefined;
	const staleSec = Number(digits);
	return staleSec >= SETTINGS.table.minStaleSec && staleSec <= SETTINGS.table.maxStaleSec ? staleSec : undefined;
}

export function parseTableRingLine(line: string, words: typeof TABLE.en): { ring: "lowest" | "first"; staleSec: number } | undefined {
	const parts = line.split(" · ");
	if (parts.length !== 2 || parts[0].indexOf(words.ringPrefix) !== 0) return undefined;
	const ringLabel = parts[0].slice(words.ringPrefix.length);
	const ring = ringLabel === words.rings.lowest ? "lowest" : ringLabel === words.rings.first ? "first" : undefined;
	const staleSec = parseFadeSeconds(parts[1], words);
	return ring && staleSec !== undefined ? { ring, staleSec } : undefined;
}

export function parseTableChecked(segment: string, words: typeof TABLE.en): { ok: true; value: number | null } | { ok: false } {
	if (segment === words.notChecked) return { ok: true, value: null };
	const prefix = words.checkedPrefix;
	const suffix = words.checkedSuffix;
	if (segment.indexOf(prefix) !== 0 || segment.slice(segment.length - suffix.length) !== suffix) return { ok: false };
	const timestamp = parseUtcSec(segment.slice(prefix.length, segment.length - suffix.length));
	return timestamp === undefined ? { ok: false } : { ok: true, value: timestamp };
}

export function parseTableStatus(segment: string | undefined, words: typeof TABLE.en): { status: string; errorCode: string | null } | undefined {
	if (segment === undefined) return { status: "ok", errorCode: null };
	if (segment === words.pending) return { status: "pending", errorCode: null };
	const prefix = words.failedPrefix;
	const suffix = words.failedSuffix;
	if (segment.indexOf(prefix) !== 0 || segment.slice(segment.length - suffix.length) !== suffix) return undefined;
	const code = segment.slice(prefix.length, segment.length - suffix.length);
	return /^[A-Z0-9_]{2,40}$/.test(code) ? { status: "error", errorCode: code } : undefined;
}

export function parseTableProviderLine(line: string, words: typeof TABLE.en): BarProvider | undefined {
	if (/^\s/.test(line)) return undefined;
	const parts = line.split(" · ");
	if (parts.length < 2 || parts.length > 3) return undefined;
	const id = providerIdForName(parts[0]);
	const checked = parseTableChecked(parts[1], words);
	const state = parseTableStatus(parts[2], words);
	if (!id || !checked.ok || !state) return undefined;
	return { id, name: parts[0], status: state.status, fetchedAtSec: checked.value, errorCode: state.errorCode, windows: [] };
}

export function parsePercentCell(cell: string): { ok: true; value: number | null } | { ok: false } {
	if (cell === "—") return { ok: true, value: null };
	const match = /^(0|[1-9][0-9]?|100)%$/.exec(cell);
	return match ? { ok: true, value: Number(match[1]) } : { ok: false };
}

export function parseResetCell(cell: string): { ok: true; value: number | null } | { ok: false } {
	if (cell === "—") return { ok: true, value: null };
	const parsed = parseUtcSec(cell);
	return parsed === undefined ? { ok: false } : { ok: true, value: parsed };
}

export function parseTableWindowLine(line: string, words: typeof TABLE.en): BarWindow | undefined {
	if (line.indexOf("  ") !== 0 || line.charAt(2) === " ") return undefined;
	const cells = line.slice(2).split(" | ");
	if (cells.length !== 3) return undefined;
	const limitMatch = /^([^[\] ]+)(?: \[([A-Za-z0-9._/-]{1,24})\])?$/.exec(cells[0]);
	const kind = cells[0] === words.estimate ? "wke" : limitMatch && kindForTableLabel(limitMatch[1], words);
	const percent = parsePercentCell(cells[1]);
	const reset = parseResetCell(cells[2]);
	if (!kind || !percent.ok || !reset.ok) return undefined;
	return { kind, scope: limitMatch?.[2] || undefined, percent: percent.value, resetSec: reset.value };
}

export function selectedPercentAfter(windows: readonly BarWindow[], boundarySec: number, ring: string): number | null {
	const live = windows.filter(countsForRing).filter((window) => window.percent !== null && (window.resetSec === null || window.resetSec > boundarySec));
	if (live.length === 0) return null;
	return ring === "first" ? live[0].percent : Math.min.apply(null, live.map((window) => window.percent as number));
}

// 送信時刻は分からない。選ばれる値はリセット時刻を跨ぐときだけ変わるので、全枠が有効な時点と
// 各リセット直後のどれかで要約の値が選ばれていれば受理する。現在時刻では判断しない
export function shownPercentPossible(shown: number, provider: BarProvider, ring: string): boolean {
	const boundaries = [-Infinity];
	for (const window of provider.windows) {
		if (countsForRing(window) && window.resetSec !== null) boundaries.push(window.resetSec);
	}
	return boundaries.some((boundarySec) => selectedPercentAfter(provider.windows, boundarySec, ring) === shown);
}

export function summaryTokenConsistent(value: string, provider: BarProvider, ring: string): boolean {
	if (!/^(?:(?:0|[1-9][0-9]?|100)%|!|–)$/.test(value)) return false;
	const hasUnexpirablePercent = provider.windows.some((window) => countsForRing(window) && window.percent !== null && window.resetSec === null);
	if (value === "!") return provider.status === "error" && !hasUnexpirablePercent;
	if (value === "–") return provider.status !== "error" && !hasUnexpirablePercent;
	return shownPercentPossible(Number(value.slice(0, -1)), provider, ring);
}

export function summaryMatchesProviders(summary: string, providers: readonly BarProvider[], ring: string, words: typeof TABLE.en): boolean {
	if (summary.indexOf(words.summaryPrefix) !== 0 || providers.length === 0) return false;
	const tokens = summary.slice(words.summaryPrefix.length).split(" · ");
	if (tokens.length !== providers.length) return false;
	for (let index = 0; index < providers.length; index++) {
		const prefix = `${providers[index].name} `;
		if (tokens[index].indexOf(prefix) !== 0) return false;
		const value = tokens[index].slice(prefix.length);
		if (!summaryTokenConsistent(value, providers[index], ring)) return false;
	}
	return true;
}

export function isCleanTableLines(lines: readonly string[]): boolean {
	if (lines.length < SETTINGS.table.minLines || lines.length > SETTINGS.table.maxLines) return false;
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		if (typeof line !== "string" || line.length === 0 || line.length > SETTINGS.table.maxLineLength) return false;
		if (/[\u0000-\u001f\u007f<>&"']/.test(line)) return false;
	}
	return true;
}

export function appendTableWindow(providers: BarProvider[], line: string, words: typeof TABLE.en): boolean {
	const current = providers[providers.length - 1];
	if (!current || current.windows.length >= SETTINGS.maxItems) return false;
	const window = parseTableWindowLine(line, words);
	if (!window) return false;
	current.windows.push(window);
	return true;
}

export function appendTableProvider(providers: BarProvider[], seen: Record<string, boolean>, line: string, words: typeof TABLE.en): boolean {
	const provider = parseTableProviderLine(line, words);
	if (!provider || seen[provider.id] || providers.length >= SETTINGS.table.maxProviders) return false;
	seen[provider.id] = true;
	providers.push(provider);
	return true;
}

export function collectTableProviders(bodyLines: readonly string[], words: typeof TABLE.en): BarProvider[] | undefined {
	const providers: BarProvider[] = [];
	const seen: Record<string, boolean> = {};
	for (let index = 0; index < bodyLines.length; index++) {
		const line = bodyLines[index];
		const ok = line.indexOf("  ") === 0 ? appendTableWindow(providers, line, words) : appendTableProvider(providers, seen, line, words);
		if (!ok) return undefined;
	}
	return providers.length > 0 ? providers : undefined;
}

export function tableLanguageForKey(expectedKey: string): Lang | undefined {
	if (expectedKey === SETTINGS.table.en.key) return "en";
	return expectedKey === SETTINGS.table.ja.key ? "ja" : undefined;
}

export function parseDetailsTable(lines: readonly string[], expectedSummary: string, expectedKey: string): BarModel | undefined {
	const lang = tableLanguageForKey(expectedKey);
	if (!lang || !Array.isArray(lines) || !isCleanTableLines(lines)) return undefined;
	const words = tableOf(lang);
	if (lines[0] !== expectedSummary || lines[2] !== words.columns) return undefined;
	const header = parseTableRingLine(lines[1], words);
	if (!header) return undefined;
	const providers = collectTableProviders(lines.slice(3), words);
	if (!providers || !summaryMatchesProviders(expectedSummary, providers, header.ring, words)) return undefined;
	return { lang, ring: header.ring, staleSec: header.staleSec, providers };
}


export interface Ring {
	percent: number | null;
	level: "ok" | "warn" | "crit" | "none";
	stale: boolean;
}

/** 0〜100 の整数。数でなければ null（style と表示に入れる値はここを通す） */
export function clampPercent(value: unknown): number | null {
	if (typeof value !== "number" || !isFinite(value)) return null;
	return Math.max(0, Math.min(100, Math.round(value)));
}

export function levelOf(percent: number | null): Ring["level"] {
	if (percent === null) return "none";
	if (percent <= 10) return "crit";
	return percent <= 25 ? "warn" : "ok";
}

/** 切り替わりの時刻を過ぎた枠は、観測の後に切り替わっていて値が当てにならない */
export function isPastReset(window: BarWindow, now: number): boolean {
	return window.resetSec !== null && window.resetSec * 1000 <= now;
}

export function visibleWindows(provider: BarProvider, staleSec: number, now: number): BarWindow[] {
	const fetched = provider.fetchedAtSec;
	const fresh = provider.status === "ok" && fetched !== null && now - fetched * 1000 <= staleSec * 1000;
	return provider.windows.filter((window) => window.kind !== "wke" || (fresh && window.percent !== null && !isPastReset(window, now)));
}

export function countsForRing(window: BarWindow): boolean {
	return window.kind !== "wke";
}

export function ringOf(provider: BarProvider, model: BarModel, now: number): Ring {
	const candidates = provider.windows.filter(countsForRing).filter((window) => clampPercent(window.percent) !== null && !isPastReset(window, now)).map((window) => clampPercent(window.percent) as number);
	let percent: number | null = null;
	if (candidates.length > 0) percent = model.ring === "first" ? candidates[0] : Math.min.apply(null, candidates);
	const fetched = provider.fetchedAtSec;
	const stale = provider.status !== "ok" || fetched === null || now - fetched * 1000 > model.staleSec * 1000;
	return { percent, level: levelOf(percent), stale };
}

export function iconKeyOf(id: string): string {
	return Object.prototype.hasOwnProperty.call(SETTINGS.icons, id) && id !== "generic" ? id : "generic";
}

export function glyphSvg(id: string): string {
	const key = iconKeyOf(id);
	const paths = SETTINGS.icons[key].paths.map((path) => `<path d="${escapeHtml(path)}"/>`).join("");
	return `<g class="qb-glyph" data-qb-icon="${key}">${paths}</g>`;
}

export function ringSvg(provider: BarProvider, ring: Ring): string {
	const circumference = 2 * Math.PI * SETTINGS.radius;
	const track = '<circle class="qb-track" cx="14" cy="14" r="12"/>';
	const length = ((circumference * (ring.percent || 0)) / 100).toFixed(2);
	const arc = ring.percent ? `<circle class="qb-arc" cx="14" cy="14" r="12" stroke-dasharray="${length} ${circumference.toFixed(2)}" transform="rotate(-90 14 14)"/>` : "";
	const glyph = glyphSvg(provider.id).replace('class="qb-glyph"', 'class="qb-glyph" transform="translate(7 7)"');
	return `<svg viewBox="0 0 28 28" width="26" height="26" aria-hidden="true" focusable="false">${track}${arc}${glyph}</svg>`;
}

export function ringLabel(provider: BarProvider, ring: Ring, lang: string): string {
	const messages = messagesOf(lang);
	const template = ring.percent === null ? messages.noData : messages.left;
	return template.replace("{name}", provider.name).replace("{p}", String(ring.percent));
}

export function barHtml(model: BarModel, now: number): string {
	const buttons = model.providers.map((provider) => {
		const ring = ringOf(provider, model, now);
		const attributes = `type="button" class="qb-ring" data-qb-provider="${escapeHtml(provider.id)}" data-qb-level="${ring.level}" data-qb-stale="${ring.stale ? "1" : "0"}" aria-label="${escapeHtml(ringLabel(provider, ring, model.lang))}" aria-expanded="false"`;
		return `<button ${attributes}>${ringSvg(provider, ring)}</button>`;
	});
	// title="" は、祖先の .extension-status-line の title がリング上のツールチップに重なるのを止める
	return `<span class="qb-pill" title="">${buttons.join("")}</span>`;
}

export function rowHtml(window: BarWindow, lang: string, now: number): string {
	const percent = clampPercent(window.percent);
	const past = percent !== null && isPastReset(window, now);
	const state = percent === null ? "none" : past ? "reset" : "ok";
	const remaining = window.resetSec === null ? "—" : formatRemaining(window.resetSec * 1000 - now, lang);
	const meter = percent === null ? '<span class="qb-meter"></span>' : `<span class="qb-meter"><span class="qb-fill" style="width:${percent}%"></span></span>`;
	const cells = [
		`<span class="qb-label">${escapeHtml(windowLabel(window, lang))}</span>`,
		`<span class="qb-pct">${percent === null ? "—" : `${percent}%`}</span>`,
		meter,
		`<span class="qb-reset">${escapeHtml(past ? messagesOf(lang).reset : remaining)}</span>`,
	];
	return `<div class="qb-row" data-qb-state="${state}" data-qb-level="${levelOf(percent)}">${cells.join("")}</div>`;
}

export function noteOf(provider: BarProvider, lang: string): string {
	const messages = messagesOf(lang);
	if (provider.status === "pending") return messages.pending;
	if (provider.status === "error") return messages.failed.replace("{code}", provider.errorCode || "UNKNOWN");
	return provider.windows.length === 0 ? messages.empty : "";
}

export function popoverHtml(provider: BarProvider, model: BarModel, now: number): string {
	const age = provider.fetchedAtSec === null ? "" : formatAgo(now - provider.fetchedAtSec * 1000, model.lang);
	const head = `<div class="qb-pop-head"><span class="qb-pop-title"><svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true" focusable="false">${glyphSvg(provider.id)}</svg>${escapeHtml(provider.name)}</span><span class="qb-pop-age">${escapeHtml(age)}</span></div>`;
	const rows = `<div class="qb-pop-rows">${visibleWindows(provider, model.staleSec, now).map((window) => rowHtml(window, model.lang, now)).join("")}</div>`;
	const note = noteOf(provider, model.lang);
	return head + rows + (note === "" ? "" : `<div class="qb-pop-note">${escapeHtml(note)}</div>`);
}


/** スクリプトが使う window の部分。時計も window から取る（テストで差し替えるため） */
export type BarView = Window & {
	Date: { now(): number };
	console: { warn(...values: unknown[]): void };
	MutationObserver: typeof MutationObserver;
};

export interface BarGroupEntry {
	bar: Element;
	providers: Record<string, { provider: BarProvider; model: BarModel }>;
}

export interface BarState {
	bars: BarGroupEntry[];
	openBar: Element | null;
	openId: string;
	pinned: boolean;
	closeTimer: unknown;
	scanTimer: unknown;
	popoverHtml: string;
	triggerObserver?: MutationObserver;
}

export function styleText(): string {
	const icons = Object.keys(SETTINGS.icons).map((key) => `.qb-glyph[data-qb-icon="${key}"] { stroke: ${SETTINGS.icons[key].color} }`);
	return SETTINGS.css.concat(icons).join("\n");
}

export function ensureStyle(view: BarView): void {
	const doc = view.document;
	if (doc.getElementById(SETTINGS.styleId)) return;
	const style = doc.createElement("style");
	style.id = SETTINGS.styleId;
	style.textContent = styleText();
	doc.head.appendChild(style);
}

/** キーが command:/… のステータスのボタン。React がラベルを文字のノードとして直に入れるので、中には足さず、すぐ後ろに置く */
export function isCommandItem(item: Element): boolean {
	return item.classList.contains("extension-status-command");
}

/** React が描いた子（自分の span 以外の最初の子）の文字。コマンドのボタンはラベルそのもの */
export function sourceText(item: Element): string {
	if (isCommandItem(item)) return item.textContent || "";
	for (let index = 0; index < item.children.length; index++) {
		const child = item.children[index];
		if (!child.classList.contains("pi-quota-bar")) return child.textContent || "";
	}
	return "";
}

export function ownBar(item: Element): Element | null {
	if (isCommandItem(item)) {
		const next = item.nextElementSibling;
		return next && next.classList.contains("pi-quota-bar") && next.hasAttribute("data-qb-beside") ? next : null;
	}
	for (let index = 0; index < item.children.length; index++) {
		if (item.children[index].classList.contains("pi-quota-bar")) return item.children[index];
	}
	return null;
}

export function restoreItem(item: Element): void {
	const bar = ownBar(item);
	if (bar) bar.remove();
	item.removeAttribute("data-pi-quota-bar");
}

export function ownData(target: unknown, name: string): { ok: true; value: unknown } | { ok: false } {
	if ((typeof target !== "object" && typeof target !== "function") || target === null) return { ok: false };
	try {
		const descriptor = Object.getOwnPropertyDescriptor(target, name);
		if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, "value")) return { ok: false };
		return { ok: true, value: descriptor.value };
	} catch {
		return { ok: false };
	}
}

export function isQuotaCommandButton(item: Element, label: string): boolean {
	return item.getAttribute("title") === `${label} · /quota` && item.getAttribute("aria-label") === `${label} (/quota)`;
}

export function summaryInfoOfCommand(item: Element): { label: string; key: string } | undefined {
	if (!isCommandItem(item)) return undefined;
	const label = (item.textContent || "").trim();
	const key = label.indexOf(SETTINGS.table.en.summaryPrefix) === 0 ? SETTINGS.table.en.key : label.indexOf(SETTINGS.table.ja.summaryPrefix) === 0 ? SETTINGS.table.ja.key : "";
	if (key === "" || !isQuotaCommandButton(item, label)) return undefined;
	return { label, key };
}

// 同じ棚のトリガー群が複数あると位置と props の添字の対応が決まらないため、一つのときだけ使う。
// 入れ子の別の棚に属する群は数えない
export function triggersContainerOf(shelf: Element): Element | null {
	const containers = Array.prototype.filter.call(shelf.querySelectorAll(".extension-widget-triggers"), (container: Element) => !container.closest || container.closest(".extension-status-shelf") === shelf) as Element[];
	return containers.length === 1 ? containers[0] : null;
}

export function isTriggerButton(element: Element | undefined): element is Element {
	return Boolean(element && element.tagName.toUpperCase() === "BUTTON" && element.classList.contains("extension-widget-trigger"));
}

export function findShelfSlot(shelf: Element, widgetKey: string): { trigger: Element; slot: number; total: number } | undefined {
	const container = triggersContainerOf(shelf);
	if (!container) return undefined;
	const children = container.children;
	let slot = -1;
	for (let index = 0; index < children.length; index++) {
		const keyNode = children[index].querySelector(".extension-widget-key");
		if (keyNode && keyNode.textContent === widgetKey) {
			if (slot !== -1) return undefined;
			slot = index;
		}
	}
	const trigger = slot < 0 ? undefined : children[slot];
	return isTriggerButton(trigger) ? { trigger, slot, total: children.length } : undefined;
}

export function readShelfWidgetsArray(shelf: Element): unknown[] | undefined {
	const propNames = Object.getOwnPropertyNames(shelf).filter((name) => name.indexOf("__reactProps$") === 0);
	if (propNames.length !== 1) return undefined;
	const shelfProps = ownData(shelf, propNames[0]);
	const children = shelfProps.ok ? ownData(shelfProps.value, "children") : { ok: false as const };
	if (!children.ok) return undefined;
	let widgetElement: unknown = children.value;
	if (Array.isArray(children.value)) {
		if (children.value.length !== 2) return undefined;
		const first = ownData(children.value, "0");
		if (!first.ok) return undefined;
		widgetElement = first.value;
	}
	const elementProps = ownData(widgetElement, "props");
	const widgets = elementProps.ok ? ownData(elementProps.value, "widgets") : { ok: false as const };
	return widgets.ok && Array.isArray(widgets.value) ? widgets.value : undefined;
}

export function copyOwnedLines(rawLines: unknown): string[] | undefined {
	if (!Array.isArray(rawLines)) return undefined;
	const length = rawLines.length;
	if (length < SETTINGS.table.minLines || length > SETTINGS.table.maxLines) return undefined;
	const copied: string[] = [];
	for (let index = 0; index < length; index++) {
		const entry = ownData(rawLines, String(index));
		if (!entry.ok || typeof entry.value !== "string") return undefined;
		copied.push(entry.value);
	}
	return copied;
}

export function readWidgetLinesAt(widgets: unknown[], slot: number, total: number, widgetKey: string): string[] | undefined {
	if (widgets.length !== total) return undefined;
	const selected = ownData(widgets, String(slot));
	if (!selected.ok) return undefined;
	const keyField = ownData(selected.value, "key");
	if (!keyField.ok || keyField.value !== widgetKey) return undefined;
	const linesField = ownData(selected.value, "lines");
	return linesField.ok ? copyOwnedLines(linesField.value) : undefined;
}

export function readCommandModel(item: Element): { model: BarModel | undefined; trigger: Element | null } {
	try {
		const info = summaryInfoOfCommand(item);
		const shelf = item.closest ? item.closest(".extension-status-shelf") : null;
		if (!info || !shelf) return { model: undefined, trigger: null };
		const found = findShelfSlot(shelf, info.key);
		if (!found) return { model: undefined, trigger: null };
		const widgets = readShelfWidgetsArray(shelf);
		const lines = widgets ? readWidgetLinesAt(widgets, found.slot, found.total, info.key) : undefined;
		const model = lines ? parseDetailsTable(lines, info.label, info.key) : undefined;
		return { model, trigger: found.trigger };
	} catch {
		return { model: undefined, trigger: null };
	}
}

export function resolveItemModel(item: Element): { model: BarModel | undefined; trigger: Element | null } {
	const raw = sourceText(item).trim();
	if (raw.indexOf("qb1 ") === 0) {
		if (isCommandItem(item) && !isQuotaCommandButton(item, raw)) return { model: undefined, trigger: null };
		const model = parseWire(raw);
		return { model: model && model.providers.length > 0 ? model : undefined, trigger: null };
	}
	return readCommandModel(item);
}

export function watchTriggers(state: BarState, triggers: readonly Element[]): void {
	const observer = state.triggerObserver;
	if (!observer) return;
	observer.disconnect();
	for (let index = 0; index < triggers.length; index++) {
		observer.observe(triggers[index], { attributes: true, attributeFilter: ["class"] });
	}
}

export function entryForBar(state: BarState, bar: Element | null, id: string): { provider: BarProvider; model: BarModel } | undefined {
	if (!bar || id === "") return undefined;
	for (let index = 0; index < state.bars.length; index++) {
		if (state.bars[index].bar === bar) return state.bars[index].providers[id];
	}
	return undefined;
}

/** React が描いた要素に行うのは、属性 1 つの追加と、末尾への子 1 つ（コマンドのボタンならすぐ後ろへの兄弟 1 つ）の追加だけ */
export function renderItem(view: BarView, state: BarState, item: Element, model: BarModel): boolean {
	if (model.providers.length === 0) {
		restoreItem(item);
		return false;
	}
	try {
		const html = barHtml(model, view.Date.now());
		let bar = ownBar(item) as (Element & { qbHtml?: string }) | null;
		if (!bar) {
			bar = view.document.createElement("span");
			bar.className = "pi-quota-bar";
			bar.innerHTML = html;
			bar.qbHtml = html;
			if (isCommandItem(item)) {
				bar.setAttribute("data-qb-beside", "1");
				item.after(bar);
			} else item.appendChild(bar);
		} else if (bar.qbHtml !== html || bar.innerHTML === "") {
			bar.innerHTML = html;
			bar.qbHtml = html;
		}
		if (item.getAttribute("data-pi-quota-bar") !== "1") item.setAttribute("data-pi-quota-bar", "1");
		const providers: Record<string, { provider: BarProvider; model: BarModel }> = {};
		for (const provider of model.providers) providers[provider.id] = { provider, model };
		state.bars.push({ bar, providers });
		return true;
	} catch {
		restoreItem(item);
		return false;
	}
}

function ownDetailsPanel(trigger: Element): Element | null {
	const shelf = trigger.closest(".extension-status-shelf");
	if (!shelf || !trigger.id) return null;
	const panels = Array.from(shelf.querySelectorAll(".extension-widget-panel")).filter((panel) => panel.closest(".extension-status-shelf") === shelf);
	if (panels.length !== 1) return null;
	const panel = panels[0];
	if (panel.tagName !== "SECTION" || !panel.id || panel.id !== trigger.getAttribute("aria-controls")) return null;
	return panel.getAttribute("aria-labelledby") === trigger.id ? panel : null;
}

function collectDetails(targets: Set<Element>, trigger: Element): void {
	if (trigger.getAttribute("aria-expanded") === "true" || trigger.classList.contains("is-expanded")) {
		// パネルが残ったまま閉じる操作だけを奪わない。
		const panel = ownDetailsPanel(trigger);
		if (!panel) return;
		targets.add(panel);
	}
	targets.add(trigger);
}

function clearOtherMarks(view: BarView, targets: Set<Element>): void {
	const attribute = SETTINGS.hiddenAttribute;
	for (const element of view.document.querySelectorAll(`[${attribute}]`)) {
		if (!targets.has(element)) element.removeAttribute(attribute);
	}
}

function syncDetails(view: BarView, rendered: Map<Element, Element>): void {
	const targets = new Set<Element>();
	const attribute = SETTINGS.hiddenAttribute;
	try {
		for (const trigger of rendered.values()) collectDetails(targets, trigger);
		for (const target of targets) {
			if (target.getAttribute(attribute) !== "1") target.setAttribute(attribute, "1");
		}
		clearOtherMarks(view, targets);
	} catch {
		// 同期の途中で失敗したときは、部分的に隠したままにせず要約へ戻す。
		for (const item of rendered.keys()) restoreItem(item);
		clearOtherMarks(view, new Set());
	}
}

export function scan(view: BarView, state: BarState): void {
	const items = view.document.querySelectorAll(".extension-status-item");
	const triggers = new Set<Element>();
	const rendered = new Map<Element, Element>();
	state.bars = [];
	for (let index = 0; index < items.length; index++) {
		const item = items[index];
		const resolved = resolveItemModel(item);
		if (resolved.trigger) triggers.add(resolved.trigger);
		if (resolved.model) {
			ensureStyle(view);
			if (renderItem(view, state, item, resolved.model) && resolved.trigger) rendered.set(item, resolved.trigger);
		} else if (item.hasAttribute("data-pi-quota-bar")) restoreItem(item);
	}
	watchTriggers(state, Array.from(triggers));
	syncDetails(view, rendered);
	removeStrays(view);
	state.bars = state.bars.filter((group) => view.document.body.contains(group.bar));
	if (state.openId !== "" && !entryForBar(state, state.openBar, state.openId)) closePopover(view, state);
	else if (state.openId !== "") renderPopover(view, state);
	syncExpanded(view, state);
}

/** すぐ前が印の付いたコマンドのボタンでない兄弟の span（React がボタンを外したか、描き替えた後に残ったもの）を除く */
export function removeStrays(view: BarView): void {
	const bars = view.document.querySelectorAll(".pi-quota-bar[data-qb-beside]");
	for (let index = 0; index < bars.length; index++) {
		const previous = bars[index].previousElementSibling;
		if (!previous || !isCommandItem(previous) || previous.getAttribute("data-pi-quota-bar") !== "1") bars[index].remove();
	}
}

export function syncExpanded(view: BarView, state: BarState): void {
	const rings = view.document.querySelectorAll(SETTINGS.ringSelector);
	for (let index = 0; index < rings.length; index++) {
		const ring = rings[index];
		const sameBar = Boolean(ring.closest && ring.closest(".pi-quota-bar") === state.openBar);
		const open = state.pinned && sameBar && ring.getAttribute("data-qb-provider") === state.openId;
		const value = open ? "true" : "false";
		if (ring.getAttribute("aria-expanded") !== value) ring.setAttribute("aria-expanded", value);
	}
}

export function ringFor(bar: Element | null, id: string): Element | null {
	if (!bar) return null;
	const rings = bar.querySelectorAll("[data-qb-provider]");
	for (let index = 0; index < rings.length; index++) if (rings[index].getAttribute("data-qb-provider") === id) return rings[index];
	return null;
}

export function placePopover(view: BarView, popover: HTMLElement, anchor: Element | null): void {
	const width = Math.min(SETTINGS.popoverWidth, view.innerWidth - 16);
	const rect = anchor ? anchor.getBoundingClientRect() : { top: view.innerHeight, right: view.innerWidth };
	const left = Math.max(8, Math.min(rect.right - width, view.innerWidth - width - 8));
	popover.style.width = `${width}px`;
	popover.style.left = `${left}px`;
	popover.style.bottom = `${view.innerHeight - rect.top + 8}px`;
}

export function renderPopover(view: BarView, state: BarState): void {
	const entry = entryForBar(state, state.openBar, state.openId);
	const popover = view.document.getElementById(SETTINGS.popoverId);
	if (!entry || !popover) return;
	const html = popoverHtml(entry.provider, entry.model, view.Date.now());
	popover.setAttribute("aria-label", entry.provider.name);
	if (html !== state.popoverHtml) popover.innerHTML = html;
	state.popoverHtml = html;
	placePopover(view, popover, ringFor(state.openBar, state.openId));
}

export function openPopover(view: BarView, state: BarState, bar: Element | null, id: string, pinned: boolean): void {
	if (!entryForBar(state, bar, id)) return;
	view.clearTimeout(state.closeTimer as number);
	let popover = view.document.getElementById(SETTINGS.popoverId);
	if (!popover) {
		popover = view.document.createElement("div");
		popover.id = SETTINGS.popoverId;
		popover.setAttribute("role", "dialog");
		view.document.body.appendChild(popover);
	}
	if (state.openBar !== bar || state.openId !== id) state.popoverHtml = "";
	state.openBar = bar;
	state.openId = id;
	state.pinned = pinned;
	renderPopover(view, state);
	syncExpanded(view, state);
}

export function closePopover(view: BarView, state: BarState): void {
	view.clearTimeout(state.closeTimer as number);
	const popover = view.document.getElementById(SETTINGS.popoverId);
	if (popover) popover.remove();
	state.openBar = null;
	state.openId = "";
	state.pinned = false;
	state.popoverHtml = "";
	syncExpanded(view, state);
}

export function closeLater(view: BarView, state: BarState): void {
	if (state.pinned || state.openId === "") return;
	view.clearTimeout(state.closeTimer as number);
	state.closeTimer = view.setTimeout(() => closePopover(view, state), SETTINGS.closeDelayMs);
}

/** イベントの対象を、リングの属する bar と id、ポップオーバーの中、それ以外に分ける */
export function targetOf(view: BarView, node: unknown): { bar: Element | null; ring: string; inPopover: boolean; trigger: boolean } {
	const element = node as Element | null;
	const closest = (selector: string): Element | null => (element && element.closest ? element.closest(selector) : null);
	const ring = closest(SETTINGS.ringSelector);
	const bar = ring && ring.closest ? ring.closest(".pi-quota-bar") : null;
	const popover = view.document.getElementById(SETTINGS.popoverId);
	return { bar, ring: ring ? ring.getAttribute("data-qb-provider") || "" : "", inPopover: !!(popover && element && popover.contains(element)), trigger: !!closest(".extension-widget-trigger") };
}

export function onEnter(view: BarView, state: BarState, event: Event): void {
	const target = targetOf(view, event.target);
	if (target.inPopover) view.clearTimeout(state.closeTimer as number);
	else if (target.ring !== "" && !state.pinned) openPopover(view, state, target.bar, target.ring, false);
}

export function onLeave(view: BarView, state: BarState, event: Event & { relatedTarget?: unknown }): void {
	const from = targetOf(view, event.target);
	if (from.ring === "" && !from.inPopover) return;
	const to = targetOf(view, event.relatedTarget);
	if (to.inPopover || (to.ring !== "" && to.bar === from.bar && to.ring === from.ring)) return;
	closeLater(view, state);
}

export function onClick(view: BarView, state: BarState, event: Event): void {
	const target = targetOf(view, event.target);
	if (target.ring !== "") {
		if (state.pinned && state.openBar === target.bar && state.openId === target.ring) closePopover(view, state);
		else openPopover(view, state, target.bar, target.ring, true);
	} else if (!target.inPopover && !target.trigger && state.openId !== "") closePopover(view, state);
}

/**
 * 監視とイベントを取り付ける。伝播は止めない。
 * キーは見張らない。Pi Web では Esc が実行の中断なので、ポップオーバーを閉じるつもりの Esc が作業を止めてしまう。
 */
export function installBar(view: BarView): BarState {
	const state: BarState = { bars: [], openBar: null, openId: "", pinned: false, closeTimer: 0, scanTimer: 0, popoverHtml: "" };
	const tick = (): void => {
		state.scanTimer = 0;
		try {
			scan(view, state);
		} catch (error) {
			if (view.console) view.console.warn("[pi-quota-bar]", error);
		}
	};
	const doc = view.document;
	const schedule = (): void => {
		if (!state.scanTimer) state.scanTimer = view.setTimeout(tick, SETTINGS.scanDelayMs);
	};
	state.triggerObserver = new view.MutationObserver(schedule);
	new view.MutationObserver(schedule).observe(doc.body, { childList: true, subtree: true, characterData: true });
	doc.addEventListener("mouseover", (event) => onEnter(view, state, event));
	doc.addEventListener("focusin", (event) => onEnter(view, state, event));
	doc.addEventListener("mouseout", (event) => onLeave(view, state, event));
	doc.addEventListener("focusout", (event) => onLeave(view, state, event));
	doc.addEventListener("click", (event) => onClick(view, state, event));
	view.setInterval(tick, SETTINGS.refreshMs);
	scan(view, state);
	return state;
}

const EMBEDDED = [tableOf, padTwo, formatUtcSec, messagesOf, escapeHtml, formatAgo, formatRemaining, windowLabel, readHead, readWindow, readField, readToken, readSegment, parseWire, parseUtcSec, providerIdForName, kindForTableLabel, parseFadeSeconds, parseTableRingLine, parseTableChecked, parseTableStatus, parseTableProviderLine, parsePercentCell, parseResetCell, parseTableWindowLine, selectedPercentAfter, shownPercentPossible, summaryTokenConsistent, summaryMatchesProviders, isCleanTableLines, appendTableWindow, appendTableProvider, collectTableProviders, tableLanguageForKey, parseDetailsTable, clampPercent, levelOf, isPastReset, visibleWindows, countsForRing, ringOf, iconKeyOf, glyphSvg, ringSvg, ringLabel, barHtml, rowHtml, noteOf, popoverHtml, styleText, ensureStyle, isCommandItem, sourceText, ownBar, restoreItem, ownData, isQuotaCommandButton, summaryInfoOfCommand, triggersContainerOf, isTriggerButton, findShelfSlot, readShelfWidgetsArray, copyOwnedLines, readWidgetLinesAt, readCommandModel, resolveItemModel, watchTriggers, entryForBar, renderItem, ownDetailsPanel, collectDetails, clearOtherMarks, syncDetails, scan, removeStrays, syncExpanded, ringFor, placePopover, renderPopover, openPopover, closePopover, closeLater, targetOf, onEnter, onLeave, onClick, installBar];

/** チャンクの末尾に足すスクリプト。失敗しても、Pi Web の画面は元のまま動く。版ごとに固定の文字列で、利用者の値を含まない */
export function buildBarScript(): string {
	const definitions = EMBEDDED.map((embedded) => `var ${embedded.name} = ${embedded.toString()};`);
	return [";(function () {", "try {", `var SETTINGS = ${JSON.stringify(SETTINGS)};`, ...definitions, "installBar(window);", "} catch (error) {", 'if (window.console) window.console.warn("[pi-quota-bar]", error);', "}", "})();"].join("\n");
}
