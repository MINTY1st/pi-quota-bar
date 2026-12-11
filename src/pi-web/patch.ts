// Pi Web の layout-*.js に、目印つきでスクリプトを足す・置き換える・外す。
// pi-todo-timeline も同じファイルの末尾に足す。あちらは毎回自分を末尾へ付け直すので、こちらは自分のブロックを
// その場で置き換え、位置を動かさない（両者が末尾を取り合うと、セッションの開始のたびに書き換え合う）
import { join } from "node:path";
import type { FileAccess } from "../core/files.ts";

export const MARKER_START = "/* pi-quota-bar:start */";
export const MARKER_END = "/* pi-quota-bar:end */";
const CHUNK_PREFIX = "(self.webpackChunk_N_E";
const LAYOUT_NAME = /^layout-[^./\\]+\.js$/;
const ANY_START = /\/\* [a-z0-9-]+:start \*\//g;

export type PatchFiles = Pick<FileAccess, "read" | "write" | "list" | "isFile">;

export interface PatchOutcome {
	ok: boolean;
	changed: string[];
	unchanged: string[];
	/** 失敗の理由。成功なら空 */
	message: string;
}

interface Range {
	/** 取り除く範囲（前の改行 1 つを含む） */
	from: number;
	to: number;
	closed: boolean;
}

/** 最初の自分のブロックの範囲。終わりの目印が無ければ、次の他者の始まりの目印の手前か、末尾まで */
function firstRange(current: string): Range | undefined {
	const start = current.indexOf(MARKER_START);
	if (start < 0) return undefined;
	const from = start > 0 && current[start - 1] === "\n" ? start - 1 : start;
	const end = current.indexOf(MARKER_END, start + MARKER_START.length);
	if (end >= 0) {
		const after = end + MARKER_END.length;
		return { from, to: current[after] === "\n" ? after + 1 : after, closed: true };
	}
	ANY_START.lastIndex = start + MARKER_START.length;
	const foreign = ANY_START.exec(current);
	if (foreign === null) return { from, to: current.length, closed: false };
	// 他者のブロックの前の改行は、他者の側の改行として残す
	return { from, to: current[foreign.index - 1] === "\n" ? foreign.index - 1 : foreign.index, closed: false };
}

/** 自分のブロックをすべて、前後に入れた改行 1 つずつと一緒に取り除く */
export function withoutBlock(current: string): string {
	let result = current;
	for (let range = firstRange(result); range !== undefined; range = firstRange(result)) result = result.slice(0, range.from) + result.slice(range.to);
	return result;
}

const wrapped = (block: string): string => `${MARKER_START}${block}${MARKER_END}`;

/** block を入れた中身（有ればその場で置き換え、無ければ末尾に足す）。undefined なら外す。変わらなければ null */
export function patchText(current: string, block: string | undefined): string | null {
	const range = firstRange(current);
	let next: string;
	if (block === undefined) next = withoutBlock(current);
	else if (range === undefined || !range.closed) next = `${withoutBlock(current)}\n${wrapped(block)}\n`;
	else {
		const start = current.indexOf(MARKER_START);
		const end = current.indexOf(MARKER_END, start) + MARKER_END.length;
		next = current.slice(0, start) + wrapped(block) + withoutBlock(current.slice(end));
	}
	return next === current ? null : next;
}

/** 足す先のチャンクか。自分のブロックを除いた中身で判定する */
export function isTargetContent(content: string): boolean {
	return withoutBlock(content).startsWith(CHUNK_PREFIX);
}

const failure = (message: string): PatchOutcome => ({ ok: false, changed: [], unchanged: [], message });

/** 足す先のチャンクの名前。名前は readdir の結果を正規表現で絞ったものだけを継ぐ。ディレクトリが無ければ undefined */
export function findChunks(files: PatchFiles, directory: string): Array<{ name: string; path: string; content: string }> | undefined {
	const names = files.list(directory);
	if (names === undefined) return undefined;
	return names.filter((name) => LAYOUT_NAME.test(name)).flatMap((name) => {
		const path = join(directory, name);
		const content = files.isFile(path) ? files.read(path) : undefined;
		return content !== undefined && isTargetContent(content) ? [{ name, path, content }] : [];
	});
}

/** ディレクトリの直下の layout-*.js に block を当てる（undefined なら外す） */
export function applyPatch(files: PatchFiles, directory: string, block: string | undefined): PatchOutcome {
	const chunks = findChunks(files, directory) ?? [];
	if (chunks.length === 0) return failure(`No layout chunk found in ${directory}.`);
	const outcome: PatchOutcome = { ok: true, changed: [], unchanged: [], message: "" };
	for (const chunk of chunks) {
		const next = patchText(chunk.content, block);
		if (next === null) outcome.unchanged.push(chunk.name);
		else {
			files.write(chunk.path, next);
			outcome.changed.push(chunk.name);
		}
	}
	return outcome;
}
