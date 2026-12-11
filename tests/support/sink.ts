// sink を子プロセスで起動する。状態のディレクトリなどは environment で渡す
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const SINK_PATH = fileURLToPath(new URL("../../src/providers/statusline-sink.mjs", import.meta.url));

export interface SinkRun {
	status: number | null;
	stdout: string;
	stderr: string;
}

export function runSink(input: string | Buffer, environment: Record<string, string | undefined>): SinkRun {
	// Windows の node は SystemRoot が無いと起動に失敗することがあるので、あれば引き継ぐ
	const system = process.env.SystemRoot === undefined ? {} : { SystemRoot: process.env.SystemRoot };
	const result = spawnSync(process.execPath, [SINK_PATH], { input, env: { ...system, ...environment }, encoding: "utf8", timeout: 20_000, maxBuffer: 4 * 1024 * 1024 });
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Claude Code が statusLine のコマンドに渡す JSON の形。rate_limits のほかに、書き出してはいけない項目を含める */
export function statusLineInput(rateLimits: unknown, decoys: { sessionId?: string; transcriptPath?: string; cwd?: string } = {}): string {
	return JSON.stringify({
		session_id: decoys.sessionId ?? "session-0000",
		transcript_path: decoys.transcriptPath ?? "/tmp/transcript.jsonl",
		cwd: decoys.cwd ?? "/tmp/project",
		model: { id: "claude-opus", display_name: "Opus" },
		cost: { total_cost_usd: 1.23 },
		...(rateLimits === undefined ? {} : { rate_limits: rateLimits }),
	});
}
