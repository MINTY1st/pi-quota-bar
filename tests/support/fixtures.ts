// テストで使う偽の依存
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../../src/core/config.ts";
import type { QuotaConfig } from "../../src/core/config.ts";
import type { AdapterContext } from "../../src/providers/adapter.ts";

export const STATE = join("/", "state");
export const HOME = join("/", "home-dir");
export const NOW = 1_765_430_000_000;

type ConfigOverrides = Partial<Omit<QuotaConfig, "claudeCode" | "geminiApp" | "antigravity">> & {
	claudeCode?: Partial<QuotaConfig["claudeCode"]>;
	geminiApp?: Partial<QuotaConfig["geminiApp"]>;
	antigravity?: Partial<QuotaConfig["antigravity"]>;
};

export function configWith(overrides: ConfigOverrides = {}): QuotaConfig {
	const base = structuredClone(DEFAULT_CONFIG);
	return {
		...base,
		...overrides,
		claudeCode: { ...base.claudeCode, ...overrides.claudeCode },
		geminiApp: { ...base.geminiApp, ...overrides.geminiApp },
		antigravity: { ...base.antigravity, ...overrides.antigravity },
	} as QuotaConfig;
}

export interface FakeContextOptions {
	files?: Record<string, string>;
	tooLarge?: string[];
	environment?: Record<string, string | undefined>;
	config?: QuotaConfig;
	host?: AdapterContext["host"];
	run?: AdapterContext["run"];
	importModule?: AdapterContext["importModule"];
}

/** AdapterContext の偽物。呼び出しを記録する */
export function fakeContext(options: FakeContextOptions = {}) {
	const files = new Map(Object.entries(options.files ?? {}));
	const calls = { read: [] as string[], run: [] as Array<{ command: string; commandArguments: readonly string[]; timeoutMs: number }>, imports: [] as string[] };
	const context: AdapterContext = {
		now: () => NOW,
		environment: options.environment ?? {},
		homeDirectory: HOME,
		stateDirectory: STATE,
		config: options.config ?? configWith(),
		readFile(path) {
			calls.read.push(path);
			if (options.tooLarge?.includes(path)) throw Object.assign(new Error("too large"), { code: "TOO_LARGE" });
			return files.get(path);
		},
		run: async (command, commandArguments, runOptions) => {
			calls.run.push({ command, commandArguments, timeoutMs: runOptions.timeoutMs });
			if (options.run === undefined) throw Object.assign(new Error("not found"), { code: "ENOENT" });
			return options.run(command, commandArguments, runOptions);
		},
		importModule: async (path) => {
			calls.imports.push(path);
			if (options.importModule === undefined) throw new Error(`no module ${path}`);
			return options.importModule(path);
		},
		host: options.host,
		signal: new AbortController().signal,
	};
	return { context, calls };
}

/** 秘密の値の形をソースに書かないよう、実行時に組み立てる */
export const decoyToken = (): string => ["ya", "29.", "decoyTokenValue", "7Q9xZ"].join("");
