// Pi Web の判定と場所、適用・取り外し・状態の結果の文。CLI（src/cli.ts）と /quota web と自動の適用が使う
import { dirname, join, resolve } from "node:path";
import { buildBarScript } from "./bar.ts";
import { applyPatch, findChunks, MARKER_START } from "./patch.ts";
import type { PatchFiles } from "./patch.ts";

export type Action = "apply" | "remove" | "status";

export interface PatchResult {
	exitCode: number;
	lines: string[];
	changed: boolean;
	/** 失敗の理由だけ（同じ理由を何度も知らせないための鍵にもなる） */
	failure?: string;
}

const PI_WEB_PACKAGE = "@agegr/pi-web";
export const RELOAD_HINT = "Reload the page without cache (Ctrl+Shift+R) to see it.";
const NOT_INSTALLED = "The quota bar script is not installed.";

export const chunkDirectoryOf = (piWeb: string): string => join(piWeb, ".next", "static", "chunks", "app");

/** そのディレクトリが Pi Web のパッケージか。書く前に、指定された場所にも必ずこれを確かめる */
export function isPiWeb(directory: string, files: Pick<PatchFiles, "read">): boolean {
	try {
		const manifest: unknown = JSON.parse(files.read(join(directory, "package.json")) ?? "null");
		return typeof manifest === "object" && manifest !== null && (manifest as { name?: unknown }).name === PI_WEB_PACKAGE;
	} catch {
		return false;
	}
}

const failed = (line: string): PatchResult => ({ exitCode: 1, lines: [line], changed: false, failure: line });

function statusOf(files: PatchFiles, directory: string): PatchResult {
	const chunks = findChunks(files, directory) ?? [];
	if (chunks.length === 0) return failed(`No layout chunk found in ${directory}.`);
	const installed = chunks.filter((chunk) => chunk.content.includes(MARKER_START)).map((chunk) => chunk.name);
	return { exitCode: 0, lines: [installed.length > 0 ? `The quota bar script is installed: ${installed.join(", ")}` : NOT_INSTALLED], changed: false };
}

function describe(action: "apply" | "remove", changed: string[], unchanged: string[]): string[] {
	if (action === "remove") return [changed.length > 0 ? `Removed the quota bar script: ${changed.join(", ")}` : NOT_INSTALLED];
	if (changed.length > 0) return [`Added the quota bar script: ${changed.join(", ")}`, RELOAD_HINT];
	return [`The quota bar script is already in place: ${unchanged.join(", ")}`];
}

export function patchPiWeb(piWeb: string, action: Action, context: { files: PatchFiles }): PatchResult {
	if (!isPiWeb(piWeb, context.files)) return failed(`${piWeb} is not a Pi Web package.`);
	const directory = chunkDirectoryOf(piWeb);
	if (action === "status") return statusOf(context.files, directory);
	const outcome = applyPatch(context.files, directory, action === "apply" ? buildBarScript() : undefined);
	if (!outcome.ok) return failed(outcome.message);
	return { exitCode: 0, lines: describe(action, outcome.changed, outcome.unchanged), changed: outcome.changed.length > 0 };
}

export interface LocateOptions {
	/** --dir の値。作業ディレクトリから絶対パスにする */
	directory?: string;
	environment: Record<string, string | undefined>;
	cwd: string;
	execPath: string;
	files: Pick<PatchFiles, "read">;
	/** 作業ディレクトリが Pi Web ならそこを使う（/quota web のとき） */
	includeCwd: boolean;
}

/** 指定が無いときに探す所。npm が全体に入れたパッケージの置き場は、OS と Node の入れ方で違う */
function defaultLocations(options: LocateOptions): string[] {
	const besideNode = dirname(options.execPath);
	const appData = options.environment.APPDATA;
	return [
		...(options.includeCwd ? [options.cwd] : []),
		join(besideNode, "..", "lib", "node_modules", "@agegr", "pi-web"),
		join(besideNode, "node_modules", "@agegr", "pi-web"),
		...(appData ? [join(appData, "npm", "node_modules", "@agegr", "pi-web")] : []),
	];
}

/** Pi Web の場所。指定があればそれを（判定は patchPiWeb で行う）、無ければ候補から Pi Web である最初の場所を返す。見つからなければ探した場所 */
export function locatePiWeb(options: LocateOptions): string | string[] {
	const chosen = options.directory ?? (options.environment.PI_WEB_DIR || undefined);
	if (chosen !== undefined) return resolve(options.cwd, chosen);
	const candidates = defaultLocations(options);
	return candidates.find((candidate) => isPiWeb(candidate, options.files)) ?? candidates;
}

export function notFoundLines(searched: string[]): string[] {
	return ["Pi Web was not found. Searched:", ...searched.map((candidate) => `  ${candidate}`), "Pass the Pi Web directory with --dir <directory> or PI_WEB_DIR."];
}
