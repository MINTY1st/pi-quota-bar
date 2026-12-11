// 実行ファイルをシェルを介さずに起動する。index.ts と cli.ts がアダプタに渡す run の実装で、src の中で child_process を使うのはここだけである
import { execFile } from "node:child_process";

export interface RunOptions {
	timeoutMs: number;
	maxBytes: number;
}

const failure = (code: "ENOENT" | "ETIMEDOUT" | "EFAILED"): Error => Object.assign(new Error(code), { code });

function codeOf(error: { code?: unknown; killed?: boolean; signal?: unknown }): "ENOENT" | "ETIMEDOUT" | "EFAILED" {
	if (error.code === "ENOENT") return "ENOENT";
	// execFile は打ち切りのとき子を止め、killed と signal を立てる
	if (error.killed === true && error.signal !== null && error.signal !== undefined) return "ETIMEDOUT";
	return "EFAILED";
}

/** 失敗は code だけを持つ例外にする。標準エラーと元の message は、秘密の値を含みうるので捨てる */
export function runCommand(command: string, commandArguments: readonly string[], options: RunOptions): Promise<{ stdout: string }> {
	return new Promise((resolve, reject) => {
		const settings = { shell: false, windowsHide: true, timeout: options.timeoutMs, maxBuffer: options.maxBytes, killSignal: "SIGKILL" as const, encoding: "utf8" as const };
		const child = execFile(command, [...commandArguments], settings, (error, stdout) => {
			if (error) reject(failure(codeOf(error)));
			else resolve({ stdout });
		});
		child.stdin?.end();
	});
}
