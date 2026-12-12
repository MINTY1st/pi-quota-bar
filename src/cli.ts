// 単体の CLI。Pi Web にリングのスクリプトを当てる・外す・状態を見る、残量を表示する。使い方は README.md
// npm から入れた場合は node_modules の下の .ts を node が実行できないので、同じ操作を /quota web … でもできる
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { createCollector } from "./core/collector.ts";
import { configPath, loadConfig, stateDirectory } from "./core/config.ts";
import type { QuotaConfig } from "./core/config.ts";
import { createFileAccess } from "./core/files.ts";
import { httpGet } from "./core/http.ts";
import type { FileAccess } from "./core/files.ts";
import type { Snapshot } from "./core/model.ts";
import { runCommand } from "./core/run.ts";
import { redact } from "./core/safety.ts";
import { readSnapshot, writeSnapshot } from "./core/store.ts";
import type { AdapterContext, UnavailableReason } from "./providers/adapter.ts";
import { ADAPTERS, displayNames } from "./providers/registry.ts";
import { locatePiWeb, notFoundLines, patchPiWeb } from "./pi-web/sync.ts";
import type { Action } from "./pi-web/sync.ts";
import { renderReport } from "./view/summary.ts";

export interface CliContext {
	files: Pick<FileAccess, "read" | "write" | "list" | "isFile">;
	environment: Record<string, string | undefined>;
	cwd: string;
	/** 実行している node の場所。Pi Web の既定の場所を決めるのに使う */
	execPath: string;
	homeDirectory: string;
	now(): number;
	run: AdapterContext["run"];
	importModule: AdapterContext["importModule"];
}

export interface CliResult {
	exitCode: number;
	lines: string[];
}

const USAGE = [
	"Usage: node src/cli.ts <command>",
	"  web apply [--dir <Pi Web directory>]   add the quota ring script to Pi Web",
	"  web remove [--dir <Pi Web directory>]  remove it",
	"  web status [--dir <Pi Web directory>]  tell whether it is installed",
	"  show [--json] [--refresh]              show the remaining quota (--refresh fetches first, without Pi)",
	"  help                                   show this help",
	"  Pi Web is found from --dir, then PI_WEB_DIR, then the global npm folders.",
];
const usage = (exitCode: number): CliResult => ({ exitCode, lines: USAGE });

type Parsed = { command: "web"; action: Action; directory: string | undefined } | { command: "show"; json: boolean; refresh: boolean } | { command: "help" };

function parseWeb(rest: readonly string[]): Parsed | undefined {
	const [action, flag, directory, ...extra] = rest;
	if (action !== "apply" && action !== "remove" && action !== "status") return undefined;
	if (flag === undefined) return { command: "web", action, directory: undefined };
	if (flag !== "--dir" || !directory || extra.length > 0) return undefined;
	return { command: "web", action, directory };
}

function parseShow(rest: readonly string[]): Parsed | undefined {
	const known = rest.every((flag) => flag === "--json" || flag === "--refresh");
	if (!known || new Set(rest).size !== rest.length) return undefined;
	return { command: "show", json: rest.includes("--json"), refresh: rest.includes("--refresh") };
}

function parse(argv: readonly string[]): Parsed | undefined {
	const [command, ...rest] = argv;
	if (command === "web") return parseWeb(rest);
	if (command === "show") return parseShow(rest);
	return command === "help" && rest.length === 0 ? { command: "help" } : undefined;
}

function web(action: Action, directory: string | undefined, context: CliContext): CliResult {
	const piWeb = locatePiWeb({ directory, environment: context.environment, cwd: context.cwd, execPath: context.execPath, files: context.files, includeCwd: false });
	if (typeof piWeb !== "string") return { exitCode: 1, lines: notFoundLines(piWeb) };
	const result = patchPiWeb(piWeb, action, { files: context.files });
	return { exitCode: result.exitCode, lines: result.lines };
}

/** host の無い取得。gemini-app と openai-codex は NEEDS_HOST になり（通信しない）、snapshot.json に残っている値を使う */
async function refreshed(context: CliContext, config: QuotaConfig, directory: string): Promise<{ snapshot: Snapshot; unavailable: ReadonlyMap<string, UnavailableReason> }> {
	const store = { read: () => readSnapshot(context.files, directory), write: (snapshot: Snapshot) => writeSnapshot(context.files, directory, snapshot) };
	const readFile = (path: string, maxBytes: number) => context.files.read(path, maxBytes);
	const adapterContext = { environment: context.environment, homeDirectory: context.homeDirectory, stateDirectory: directory, readFile, run: context.run, importModule: context.importModule, request: httpGet };
	const collector = createCollector({ adapters: ADAPTERS, config: () => config, now: context.now, store, context: adapterContext });
	await collector.refresh({ force: true });
	return { snapshot: collector.snapshot(), unavailable: collector.unavailable() };
}

async function show(json: boolean, refresh: boolean, context: CliContext): Promise<CliResult> {
	const { config, problems } = loadConfig(configPath(context.environment, context.homeDirectory), (path) => context.files.read(path, 256 * 1024));
	const directory = stateDirectory(context.environment, context.homeDirectory);
	const { snapshot, unavailable } = refresh ? await refreshed(context, config, directory) : { snapshot: readSnapshot(context.files, directory), unavailable: new Map() };
	if (json) return { exitCode: 0, lines: redact(JSON.stringify(snapshot, null, 2)).split("\n") };
	const text = renderReport({ snapshot, config, names: displayNames(), unavailable, notes: problems, now: context.now() });
	return { exitCode: 0, lines: text.split("\n") };
}

export async function run(argv: readonly string[], context: CliContext): Promise<CliResult> {
	const parsed = parse(argv);
	if (parsed === undefined) return usage(2);
	if (parsed.command === "help") return usage(0);
	if (parsed.command === "web") return web(parsed.action, parsed.directory, context);
	return show(parsed.json, parsed.refresh, context);
}

if (import.meta.main) {
	const context: CliContext = {
		files: createFileAccess(),
		environment: process.env,
		cwd: process.cwd(),
		execPath: process.execPath,
		homeDirectory: homedir(),
		now: Date.now,
		run: runCommand,
		importModule: (path) => import(pathToFileURL(path).href),
	};
	const result = await run(process.argv.slice(2), context);
	for (const line of result.lines) console.log(line);
	process.exitCode = result.exitCode;
}
