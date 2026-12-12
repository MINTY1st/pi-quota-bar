// 残量の取得元（アダプタ）の型。collector（core）も使うので core に置き、providers/adapter.ts から再び公開する
import type { QuotaConfig } from "./config.ts";
import type { QuotaWindow } from "./model.ts";

export interface RunOptions {
	timeoutMs: number;
	maxBytes: number;
}

export interface RequestOptions {
	headers: Record<string, string>;
	timeoutMs: number;
	maxBytes: number;
	signal: AbortSignal;
}

export interface HostAccess {
	hasProvider(id: string): boolean;
	apiKey(id: string): Promise<string | undefined>;
}

export interface AdapterContext {
	now(): number;
	environment: Record<string, string | undefined>;
	homeDirectory: string;
	stateDirectory: string;
	config: QuotaConfig;
	/** ファイルの中身。無ければ undefined。maxBytes を超えるものは code が "TOO_LARGE" の例外 */
	readFile(path: string, maxBytes: number): string | undefined;
	/** シェルを介さずに実行する。失敗は code（"ENOENT" | "ETIMEDOUT" | "EFAILED"）を持つ例外 */
	run(command: string, commandArguments: readonly string[], options: RunOptions): Promise<{ stdout: string }>;
	importModule(path: string): Promise<unknown>;
	/** HTTPS の GET。失敗は code（"ETIMEDOUT" | "TOO_LARGE" | "EFAILED"）だけを持つ例外 */
	request(url: string, options: RequestOptions): Promise<{ status: number; body: string }>;
	/** Pi の中で動いているときだけある */
	host: HostAccess | undefined;
	signal: AbortSignal;
}

export type UnavailableReason = "NOT_INSTALLED" | "NOT_SIGNED_IN" | "NEEDS_HOST";

export type AdapterResult =
	| { kind: "ok"; observedAt: number; windows: QuotaWindow[] }
	| { kind: "pending" }
	| { kind: "unavailable"; reason: UnavailableReason }
	| { kind: "error"; code: string };

export interface QuotaAdapter {
	readonly id: string;
	readonly displayName: string;
	/** true なら refreshIntervalSec を待たず、確認のたびに読む（手元のファイルを読むだけの取得元） */
	readonly cheap: boolean;
	fetch(context: AdapterContext): Promise<AdapterResult>;
}
