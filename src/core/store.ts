// snapshot.json（プロセス間のキャッシュ）の読み書き。読むたびに正規化する（ほかのプロセスが書き換えた値をそのまま使わない）
import { join } from "node:path";
import type { FileAccess } from "./files.ts";
import { emptySnapshot, normalizeSnapshot, withoutEstimates } from "./model.ts";
import type { Snapshot } from "./model.ts";

export const SNAPSHOT_FILE = "snapshot.json";
const MAX_SNAPSHOT_BYTES = 256 * 1024;

export function readSnapshot(files: Pick<FileAccess, "read">, directory: string): Snapshot {
	try {
		const text = files.read(join(directory, SNAPSHOT_FILE), MAX_SNAPSHOT_BYTES);
		return text === undefined ? emptySnapshot() : withoutEstimates(normalizeSnapshot(JSON.parse(text)));
	} catch {
		return emptySnapshot();
	}
}

export function writeSnapshot(files: Pick<FileAccess, "write">, directory: string, snapshot: Snapshot): void {
	files.write(join(directory, SNAPSHOT_FILE), `${JSON.stringify(withoutEstimates(snapshot))}\n`);
}
