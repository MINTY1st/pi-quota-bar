// pi-quota-bar: Claude Code・Gemini App・Antigravity・OpenAI の残量を、Pi Web の下端のリングとターミナルの 1 行で見せる Pi の拡張。使い方は README.md
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCollector, sharedCollector } from "./core/collector.ts";
import { configPath, loadConfig, stateDirectory } from "./core/config.ts";
import type { QuotaConfig } from "./core/config.ts";
import { createFileAccess } from "./core/files.ts";
import { httpGet } from "./core/http.ts";
import { runCommand } from "./core/run.ts";
import { readSnapshot, writeSnapshot } from "./core/store.ts";
import { createExtension } from "./extension.ts";
import { ADAPTERS, displayNames } from "./providers/registry.ts";

const MAX_CONFIG_BYTES = 256 * 1024;
const home = homedir();
const files = createFileAccess();
const environment = process.env;
const directory = stateDirectory(environment, home);

function readConfig(): { config: QuotaConfig; problems: string[] } {
	try {
		return loadConfig(configPath(environment, home), (path) => files.read(path, MAX_CONFIG_BYTES));
	} catch {
		return { ...loadConfig("", () => undefined), problems: ["config: the file could not be read; using the defaults"] };
	}
}

const loaded = readConfig();
// collector はプロセスに 1 つで、/reload の後も残る。設定は読み込みのたびに置き換え、collector はここから読む
const CURRENT_CONFIG = Symbol.for("pi-quota-bar.config");
(globalThis as { [CURRENT_CONFIG]?: QuotaConfig })[CURRENT_CONFIG] = loaded.config;
const currentConfig = (): QuotaConfig => (globalThis as { [CURRENT_CONFIG]?: QuotaConfig })[CURRENT_CONFIG] ?? loaded.config;

const collector = () =>
	sharedCollector(() =>
		createCollector({
			adapters: ADAPTERS,
			config: currentConfig,
			now: Date.now,
			store: { read: () => readSnapshot(files, directory), write: (snapshot) => writeSnapshot(files, directory, snapshot) },
			context: {
				environment,
				homeDirectory: home,
				stateDirectory: directory,
				readFile: (path, maxBytes) => files.read(path, maxBytes),
				run: runCommand,
				importModule: (path) => import(pathToFileURL(path).href),
				request: httpGet,
			},
			timers: { setInterval: (callback, milliseconds) => setInterval(callback, milliseconds), clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>) },
		}),
	);

export default createExtension({
	files,
	stateDirectory: directory,
	loadConfig: () => loaded,
	now: Date.now,
	environment,
	cwd: process.cwd(),
	piWebDirectory: process.cwd(),
	execPath: process.execPath,
	sinkPath: fileURLToPath(new URL("./providers/statusline-sink.mjs", import.meta.url)),
	names: displayNames(),
	collector,
	timers: { setTimeout: (callback, milliseconds) => setTimeout(callback, milliseconds), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
});
