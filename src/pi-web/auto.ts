// Pi Web の中で動いているとき、セッションの開始で残量のリングのスクリプトを当てる（利用者がコマンドを打たなくて済むように）
import type { QuotaConfig } from "../core/config.ts";
import { safeCode } from "../core/safety.ts";
import type { PatchFiles } from "./patch.ts";
import { isPiWeb, patchPiWeb } from "./sync.ts";

export type SyncResult = "ready" | "failed" | "disabled" | "not-pi-web";

export interface SyncContext {
	files: PatchFiles;
	piWebDirectory: string | undefined;
	config: QuotaConfig;
	notify(message: string, type: "info" | "warning"): void;
	/** 知らせた失敗の理由。同じ理由を 2 回目から知らせない */
	warned: Set<string>;
}

const UPDATED = "pi-quota-bar: added the quota bar to Pi Web. Reload the page without cache (Ctrl+Shift+R) to see it.";

function warnOnce(context: SyncContext, reason: string): SyncResult {
	if (!context.warned.has(reason)) {
		context.warned.add(reason);
		context.notify(`pi-quota-bar: could not add the quota bar to Pi Web (${reason}). The status line shows a summary instead; see /quota.`, "warning");
	}
	return "failed";
}

/** Pi Web の外では何もしない。失敗しても、セッションの開始は止めない。webPatch が偽でも、入っているものは外さない（外すのは web remove だけ） */
export function syncPiWeb(context: SyncContext): SyncResult {
	const directory = context.piWebDirectory;
	if (directory === undefined || !isPiWeb(directory, context.files)) return "not-pi-web";
	if (!context.config.webPatch) return "disabled";
	try {
		const result = patchPiWeb(directory, "apply", { files: context.files });
		if (result.failure !== undefined) return warnOnce(context, result.failure);
		if (result.changed) context.notify(UPDATED, "info");
		return "ready";
	} catch (error) {
		// 例外の message はパスを含むので、コードだけを知らせる
		return warnOnce(context, `cannot write the chunk: ${safeCode((error as { code?: unknown }).code, "UNKNOWN")}`);
	}
}
