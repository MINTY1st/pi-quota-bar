import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { httpGet } from "../src/core/http.ts";

/** ループバックだけで待つ偽のサーバー。受けた要求の頭を記録する */
async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void) {
	const received: IncomingMessage[] = [];
	const server = createServer((request, response) => {
		received.push(request);
		handler(request, response);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return { url: `http://127.0.0.1:${port}/usage`, received, close: () => new Promise<void>((resolve) => {
			server.close(() => resolve());
			server.closeAllConnections();
		}) };
}

const options = (overrides: Partial<Parameters<typeof httpGet>[1]> = {}) => ({ headers: {}, timeoutMs: 2000, maxBytes: 1024, signal: new AbortController().signal, ...overrides });

test("T294 httpGet は GET で頭を送り、2xx でもそれ以外でも状態と本文を返す", async () => {
	const server = await serve((request, response) => {
		response.statusCode = request.headers["x-probe"] === "yes" ? 200 : 404;
		response.end('{"ok":true}');
	});
	try {
		assert.deepEqual(await httpGet(server.url, options({ headers: { "x-probe": "yes" } })), { status: 200, body: '{"ok":true}' });
		assert.deepEqual(await httpGet(server.url, options()), { status: 404, body: '{"ok":true}' });
		assert.equal(server.received[0]!.method, "GET");
	} finally {
		await server.close();
	}
});

const codeOf = async (promise: Promise<unknown>): Promise<unknown> => {
	try {
		await promise;
		return "resolved";
	} catch (error) {
		assert.deepEqual(Object.keys(error as object), ["code"], "例外は code だけを持つ");
		assert.doesNotMatch(String((error as Error).message), /secret-header-value/);
		return (error as { code?: unknown }).code;
	}
};

test("T295 本文が maxBytes を超えたら、読むのをやめて code TOO_LARGE の例外にする", async () => {
	const server = await serve((_request, response) => response.end("x".repeat(5000)));
	try {
		assert.equal(await codeOf(httpGet(server.url, options({ maxBytes: 1000, headers: { authorization: "secret-header-value" } }))), "TOO_LARGE");
		assert.deepEqual(await httpGet(server.url, options({ maxBytes: 5000 })), { status: 200, body: "x".repeat(5000) });
	} finally {
		await server.close();
	}
});

test("T296 timeoutMs までに終わらなければ ETIMEDOUT、つながらなければ EFAILED の例外にする", async () => {
	const server = await serve(() => undefined);
	try {
		const started = Date.now();
		assert.equal(await codeOf(httpGet(server.url, options({ timeoutMs: 200, headers: { authorization: "secret-header-value" } }))), "ETIMEDOUT");
		assert.ok(Date.now() - started < 1500);
	} finally {
		await server.close();
	}
	const closed = await serve(() => undefined);
	await closed.close();
	assert.equal(await codeOf(httpGet(closed.url, options())), "EFAILED");
});

test("T297 転送（3xx）には付いて行かず EFAILED にする。頭のトークンをほかの宛先へ送らないため", async () => {
	const target = await serve((_request, response) => response.end("moved here"));
	const server = await serve((_request, response) => {
		response.statusCode = 302;
		response.setHeader("location", target.url);
		response.end();
	});
	try {
		assert.equal(await codeOf(httpGet(server.url, options({ headers: { authorization: "secret-header-value" } }))), "EFAILED");
		assert.equal(target.received.length, 0);
	} finally {
		await server.close();
		await target.close();
	}
});

test("T298 呼び手の signal が止まれば、ETIMEDOUT でなく EFAILED の例外にする", async () => {
	const server = await serve(() => undefined);
	const controller = new AbortController();
	try {
		const pending = httpGet(server.url, options({ signal: controller.signal, timeoutMs: 5000 }));
		controller.abort();
		assert.equal(await codeOf(pending), "EFAILED");
	} finally {
		await server.close();
	}
});
