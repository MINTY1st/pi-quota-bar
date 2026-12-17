import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { claudeCodeAdapter } from "../src/providers/claude-code.ts";
import { fakeSession, harness, settle } from "./support/extension-harness.ts";
import { configWith, STATE } from "./support/fixtures.ts";
import { fable, now, response, saved, sink, sinkPath, valid } from "./support/scoped.ts";

const path = join(STATE, "claude-code-scoped.json");

async function start(hasUI = true, options: Parameters<typeof harness>[0] = {}) {
	const setup = harness(options);
	setup.clock.now = now;
	const session = fakeSession({ hasUI });
	await setup.host.emit("session_start", session.context);
	await settle();
	const turn = (message: unknown) => setup.host.emit("turn_end", session.context, { message });
	return { ...setup, session, turn };
}

test("T325 turn_end で状態の場所に観測時刻・使用率・リセット・識別用のハッシュだけを書く", async () => {
	const { turn, files } = await start();
	await turn(response);
	assert.deepEqual(files.writes, [path]);
	assert.deepEqual(JSON.parse(files.read(path)!), saved);
});

test("T326 画面のないセッションも記録し、読み直しを予約しない", async () => {
	const { turn, timers, files } = await start(false);
	await turn(response);
	assert.deepEqual(files.writes, [path]);
	assert.deepEqual(JSON.parse(files.read(path)!), saved);
	assert.deepEqual(timers, []);
});

test("T327 Fable で欠測なら自分の値を現在時刻の null に直す。値が無ければ書かない", async () => {
	const { turn, files } = await start();
	await turn(fable);
	files.stored.set(path, "{");
	await turn(fable);
	assert.deepEqual(files.writes, []);
	files.stored.set(path, JSON.stringify(saved));
	await turn(fable);
	assert.deepEqual(JSON.parse(files.read(path)!), { ...saved, limit: null, observedAt: now });
	await turn(fable);
	files.read = () => { throw new Error("read failed"); };
	await turn(fable);
	assert.deepEqual(files.writes, [path]);
});

test("T328 他モデル・他プロバイダ・失敗・メッセージなしでは書かない", async () => {
	const { turn, host, files, session } = await start();
	files.stored.set(path, JSON.stringify(saved));
	for (const message of [{ ...fable, model: "claude-opus-5-5" }, { ...response, provider: "other" }, { ...response, stopReason: "error" }]) await turn(message);
	await host.emit("turn_end", session.context);
	assert.deepEqual(files.writes, []);
	assert.equal(files.read(path), JSON.stringify(saved));
});

test("T329 控えの読み書きに失敗しても turn_end は読み直しを 1.5 秒後に 1 回だけ予約する", async () => {
	for (const operation of ["read", "write"]) {
		const { turn, files, timers } = await start();
		if (operation === "read") files.read = () => { throw new Error("read failed"); };
		else files.state.failure = new Error("write failed");
		await assert.doesNotReject(turn(response));
		assert.deepEqual(timers.map(({ due, cleared }) => ({ due, cleared })), [{ due: now + 1500, cleared: false }]);
	}
});

test("T330 無効な拡張や Claude を含まない構成では控えを作らない", async () => {
	for (const config of [configWith({ enabled: false }), configWith({ providers: ["gemini-app"] })]) {
		const { turn, files } = await start(true, { config });
		await turn(response);
		assert.deepEqual(files.writes, []);
	}
});

test("T366 同じ設定の新しい観測や欠測を古い応答で上書きせず、同時刻以下なら書く", async () => {
	for (const limit of [saved.limit, null]) {
		for (const delta of [1, 0, -1]) {
			const { turn, files } = await start();
			const existing = { ...saved, observedAt: saved.observedAt + delta, limit };
			files.stored.set(path, JSON.stringify(existing));
			await turn(response);
			assert.deepEqual(files.writes, delta > 0 ? [] : [path]);
			assert.deepEqual(JSON.parse(files.read(path)!), delta > 0 ? existing : saved);
		}
	}
});

test("T367 別の設定・読めない・形式や時刻が不正な控えは新しい観測で置き換える", async () => {
	const later = { ...saved, observedAt: now };
	for (const previous of [{ ...later, profile: "other" }, { ...later, v: 2 }, { ...later, observedAt: now + 60_001 }, { ...later, observedAt: now + 0.5 }, "{", undefined]) {
		const { files, turn } = await start();
		if (previous === undefined) files.read = () => { throw new Error("read failed"); };
		else files.stored.set(path, typeof previous === "string" ? previous : JSON.stringify(previous));
		await turn(response);
		assert.deepEqual(files.writes, [path]);
		assert.deepEqual(JSON.parse(files.stored.get(path)!), saved);
	}
});

test("T368 欠測で別の設定の控えは消さず、保持の判定では控えを読まない", async () => {
	const { files, turn } = await start();
	const previous = JSON.stringify({ ...saved, profile: "other" });
	files.stored.set(path, previous);
	await turn(fable);
	assert.equal(files.read(path), previous);
	const reads: string[] = [];
	files.read = (name) => { reads.push(name); return undefined; };
	await turn({ ...fable, model: "claude-opus-5-5" });
	assert.deepEqual(reads, []);
	assert.deepEqual(files.writes, []);
});

test("T341 turn_end の 1.5 秒後に内訳表に現れ、次の Fable の応答で欠測なら消える", async () => {
	const { turn, files, session, advance } = await start(true, { piWeb: true, adapters: [claudeCodeAdapter] });
	files.stored.set(sinkPath, sink);
	const lines = () => session.widgets.at(-1)?.[1] ?? [];
	const row = `  ${valid.display.labelEn} | 58% | ${valid.display.resetUtc}`;
	await turn(response);
	await advance(1499);
	assert.ok(!lines().includes(row));
	await advance(1);
	assert.ok(lines().includes(row));
	await turn(fable);
	await advance(1500);
	assert.ok(!lines().includes(row));
	assert.ok(lines().some((line) => line.startsWith("  Week | 46% |")));
});
