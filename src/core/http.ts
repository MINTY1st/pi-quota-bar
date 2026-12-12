// HTTPS の GET。index.ts と cli.ts がアダプタに渡す request の実装で、src の中で通信するのはここだけである
import type { RequestOptions } from "./adapter.ts";

type Code = "ETIMEDOUT" | "TOO_LARGE" | "EFAILED";

/** 例外は code だけを持つ。元の message は URL や頭の値を含みうるので捨てる */
const failure = (code: Code): Error => Object.assign(new Error(code), { code });

async function readLimited(response: Response, maxBytes: number): Promise<string> {
	const chunks: Uint8Array[] = [];
	let total = 0;
	for await (const chunk of response.body ?? []) {
		total += chunk.byteLength;
		if (total > maxBytes) {
			await response.body?.cancel().catch(() => undefined);
			throw failure("TOO_LARGE");
		}
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}

export async function httpGet(url: string, options: RequestOptions): Promise<{ status: number; body: string }> {
	const deadline = AbortSignal.timeout(options.timeoutMs);
	const signal = AbortSignal.any([options.signal, deadline]);
	try {
		// 転送先へ Authorization を持ち越さないよう、転送には付いて行かない
		const response = await fetch(url, { method: "GET", headers: options.headers, redirect: "error", signal });
		return { status: response.status, body: await readLimited(response, options.maxBytes) };
	} catch (error) {
		if ((error as { code?: unknown } | null)?.code === "TOO_LARGE") throw error;
		throw failure(deadline.aborted && !options.signal.aborted ? "ETIMEDOUT" : "EFAILED");
	}
}
