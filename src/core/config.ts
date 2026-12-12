// 設定の読み込みと検証、設定と状態の置き場
import { join } from "node:path";

export type Locale = "en" | "ja";
export type RingMode = "lowest" | "first";

export interface QuotaConfig {
	enabled: boolean;
	locale: Locale;
	providers: string[];
	refreshIntervalSec: number;
	staleAfterSec: number;
	ring: RingMode;
	webPatch: boolean;
	statusText: boolean;
	claudeCode: { autoStatusLine: boolean };
	geminiApp: { packageDir: string | null };
	antigravity: { command: string; timeoutSec: number };
}

export const DEFAULT_CONFIG: QuotaConfig = {
	enabled: true,
	locale: "en",
	providers: ["claude-code", "gemini-app", "antigravity", "openai-codex"],
	refreshIntervalSec: 300,
	staleAfterSec: 1800,
	ring: "lowest",
	webPatch: true,
	statusText: true,
	claudeCode: { autoStatusLine: true },
	geminiApp: { packageDir: null },
	antigravity: { command: "agy", timeoutSec: 30 },
};

/** 表示できるプロバイダの id。アダプタの表（providers/registry.ts）と同じ並び */
export const KNOWN_PROVIDERS: readonly string[] = ["claude-code", "gemini-app", "antigravity", "openai-codex"];

const COMMAND_NAME = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_PATH_LENGTH = 260;

type Fields = Record<string, unknown>;
type Problems = string[];

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

/** POSIX の絶対パスか、Windows のドライブつき・\ で始まる（UNC を含む）絶対パス。実行する OS に依らず同じ判定にする */
export function isAbsolutePath(value: string): boolean {
	return value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(value);
}

const isSafePath = (value: string): boolean => value.length <= MAX_PATH_LENGTH && !/[\0\r\n]/.test(value) && isAbsolutePath(value);

function pick<T>(source: Fields, key: string, label: string, accept: (value: unknown) => value is T, fallback: T, rule: string, problems: Problems): T {
	if (!(key in source)) return fallback;
	const value = source[key];
	if (accept(value)) return value;
	problems.push(`config: ${label} must be ${rule}; using ${JSON.stringify(fallback)}`);
	return fallback;
}

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const inRange = (low: number, high: number) => (value: unknown): value is number => Number.isInteger(value) && (value as number) >= low && (value as number) <= high;
const oneOf = <T extends string>(choices: readonly T[]) => (value: unknown): value is T => choices.includes(value as T);
const isCommand = (value: unknown): value is string => typeof value === "string" && (COMMAND_NAME.test(value) || isSafePath(value));
const isPackageDirectory = (value: unknown): value is string | null => value === null || (typeof value === "string" && isSafePath(value));

function pickProviders(source: Fields, problems: Problems): string[] {
	if (!("providers" in source)) return [...DEFAULT_CONFIG.providers];
	if (!Array.isArray(source.providers)) {
		problems.push("config: providers must be an array of provider ids; using the default list");
		return [...DEFAULT_CONFIG.providers];
	}
	const chosen: string[] = [];
	for (const entry of source.providers) {
		if (typeof entry === "string" && KNOWN_PROVIDERS.includes(entry) && !chosen.includes(entry)) chosen.push(entry);
		else problems.push(`config: providers: ignored ${JSON.stringify(entry)} (unknown or duplicate)`);
	}
	return chosen;
}

function section(source: Fields, key: string, problems: Problems): Fields {
	const value = source[key];
	if (value === undefined) return {};
	if (isObject(value)) return value;
	problems.push(`config: ${key} must be an object; using the defaults`);
	return {};
}

function pickNested(source: Fields, problems: Problems): Pick<QuotaConfig, "claudeCode" | "geminiApp" | "antigravity"> {
	const defaults = DEFAULT_CONFIG;
	const claude = section(source, "claudeCode", problems);
	const gemini = section(source, "geminiApp", problems);
	const antigravity = section(source, "antigravity", problems);
	return {
		claudeCode: { autoStatusLine: pick(claude, "autoStatusLine", "claudeCode.autoStatusLine", isBoolean, defaults.claudeCode.autoStatusLine, "true or false", problems) },
		geminiApp: { packageDir: pick(gemini, "packageDir", "geminiApp.packageDir", isPackageDirectory, defaults.geminiApp.packageDir, "an absolute path or null", problems) },
		antigravity: {
			command: pick(antigravity, "command", "antigravity.command", isCommand, defaults.antigravity.command, "a command name or an absolute path", problems),
			timeoutSec: pick(antigravity, "timeoutSec", "antigravity.timeoutSec", inRange(5, 120), defaults.antigravity.timeoutSec, "5-120", problems),
		},
	};
}

function fromObject(source: Fields, problems: Problems): QuotaConfig {
	const defaults = DEFAULT_CONFIG;
	return {
		enabled: pick(source, "enabled", "enabled", isBoolean, defaults.enabled, "true or false", problems),
		locale: pick(source, "locale", "locale", oneOf(["en", "ja"] as const), defaults.locale, '"en" or "ja"', problems),
		providers: pickProviders(source, problems),
		refreshIntervalSec: pick(source, "refreshIntervalSec", "refreshIntervalSec", inRange(60, 3600), defaults.refreshIntervalSec, "60-3600", problems),
		staleAfterSec: pick(source, "staleAfterSec", "staleAfterSec", inRange(60, 86400), defaults.staleAfterSec, "60-86400", problems),
		ring: pick(source, "ring", "ring", oneOf(["lowest", "first"] as const), defaults.ring, '"lowest" or "first"', problems),
		webPatch: pick(source, "webPatch", "webPatch", isBoolean, defaults.webPatch, "true or false", problems),
		statusText: pick(source, "statusText", "statusText", isBoolean, defaults.statusText, "true or false", problems),
		...pickNested(source, problems),
	};
}

/** 設定の文を読む。無ければ既定値。不正な項目は既定値にして、理由を problems に入れる */
export function parseConfig(text: string | undefined): { config: QuotaConfig; problems: string[] } {
	if (text === undefined) return { config: structuredClone(DEFAULT_CONFIG), problems: [] };
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return { config: structuredClone(DEFAULT_CONFIG), problems: ["config: the file is not valid JSON; using the defaults"] };
	}
	if (!isObject(value)) return { config: structuredClone(DEFAULT_CONFIG), problems: ["config: the file must hold a JSON object; using the defaults"] };
	const problems: Problems = [];
	return { config: fromObject(value, problems), problems };
}

/** ファイルから読む。読めない（無い）ときは既定値 */
export function loadConfig(path: string, read: (path: string) => string | undefined): { config: QuotaConfig; problems: string[] } {
	return parseConfig(read(path));
}

const nonEmpty = (value: string | undefined): string | undefined => (value === undefined || value === "" ? undefined : value);

export function configPath(environment: Record<string, string | undefined>, home: string): string {
	const explicit = nonEmpty(environment.PI_QUOTA_BAR_CONFIG);
	if (explicit !== undefined) return explicit;
	return join(nonEmpty(environment.XDG_CONFIG_HOME) ?? join(home, ".config"), "pi-quota-bar", "config.json");
}

/** sink（providers/statusline-sink.mjs）も同じ規則を持つ。変えるときは両方を変える */
export function stateDirectory(environment: Record<string, string | undefined>, home: string): string {
	const explicit = nonEmpty(environment.PI_QUOTA_BAR_STATE_DIR);
	if (explicit !== undefined) return explicit;
	return join(nonEmpty(environment.XDG_STATE_HOME) ?? join(home, ".local", "state"), "pi-quota-bar");
}
