// 実際のファイルの読み書き。状態のファイルは本人だけが読めるように作る
import { chmodSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface FileAccess {
	/** ファイルの中身。無ければ undefined。maxBytes を超えるものは code が "TOO_LARGE" の例外 */
	read(path: string, maxBytes?: number): string | undefined;
	/** 別名に書いてから置き換える。ディレクトリは 0700、新しいファイルは 0600 で作り、今あるファイルは権限を保つ */
	write(path: string, content: string): void;
	/** ディレクトリの直下の名前。ディレクトリが無ければ undefined */
	list(directory: string): string[] | undefined;
	/** 通常のファイル（シンボリックリンクでない）か */
	isFile(path: string): boolean;
}

const isMissing = (error: unknown): boolean => {
	// ENOTDIR は、途中がファイルで辿れないとき
	const code = (error as { code?: string }).code;
	return code === "ENOENT" || code === "ENOTDIR";
};

function readLimited(path: string, maxBytes: number | undefined): string {
	if (maxBytes === undefined) return readFileSync(path, "utf8");
	const descriptor = openSync(path, "r");
	try {
		if (fstatSync(descriptor).size > maxBytes) throw Object.assign(new Error(`${path} is too large`), { code: "TOO_LARGE" });
		return readFileSync(descriptor, "utf8");
	} finally {
		closeSync(descriptor);
	}
}

/** 置き換えるファイルの権限。今あるファイル（Pi Web のチャンクなど）は元の権限を保ち、新しいファイルは本人だけが読める */
function modeOf(path: string): number {
	try {
		return statSync(path).mode & 0o777;
	} catch {
		return 0o600;
	}
}

function writeAtomically(path: string, content: string): void {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const mode = modeOf(path);
	const temporaryPath = `${path}.${process.pid}.tmp`;
	try {
		writeFileSync(temporaryPath, content, { encoding: "utf8", mode });
		chmodSync(temporaryPath, mode);
		renameSync(temporaryPath, path);
	} finally {
		rmSync(temporaryPath, { force: true });
	}
}

export function createFileAccess(): FileAccess {
	return {
		read(path, maxBytes) {
			try {
				return readLimited(path, maxBytes);
			} catch (error) {
				if (isMissing(error)) return undefined;
				throw error;
			}
		},
		write: writeAtomically,
		list(directory) {
			try {
				return readdirSync(directory).sort();
			} catch (error) {
				if (isMissing(error)) return undefined;
				throw error;
			}
		},
		isFile(path) {
			try {
				return lstatSync(path).isFile();
			} catch {
				return false;
			}
		},
	};
}
