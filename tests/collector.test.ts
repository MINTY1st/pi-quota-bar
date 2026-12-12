import { test } from "node:test";
import assert from "node:assert/strict";
import { createCollector, sharedCollector } from "../src/core/collector.ts";
import type { Collector } from "../src/core/collector.ts";
import type { Snapshot } from "../src/core/model.ts";
import type { AdapterResult, QuotaAdapter } from "../src/providers/adapter.ts";
import { configWith, HOME, NOW, STATE } from "./support/fixtures.ts";
import type { QuotaConfig } from "../src/core/config.ts";

const WINDOW = { kind: "5h" as const, scope: undefined, remainingPercent: 80, resetsAt: NOW + 3_600_000, active: true };
const OK = (observedAt = NOW, remainingPercent = 80): AdapterResult => ({ kind: "ok", observedAt, windows: [{ ...WINDOW, remainingPercent }] });

/** 結果を順に返す偽のアダプタ。結果が尽きたら最後の結果を返し続ける */
function fakeAdapter(id: string, results: Array<AdapterResult | Error | (() => Promise<AdapterResult>)>, cheap = false) {
	let calls = 0;
	const adapter: QuotaAdapter & { calls(): number } = {
		id,
		displayName: id,
		cheap,
		calls: () => calls,
		fetch: async () => {
			const result = results[Math.min(calls, results.length - 1)]!;
			calls += 1;
			if (result instanceof Error) throw result;
			return typeof result === "function" ? result() : result;
		},
	};
	return adapter;
}

function harness(adapters: QuotaAdapter[], overrides: { config?: QuotaConfig; disk?: Snapshot } = {}) {
	const clock = { now: NOW };
	const disk = { value: overrides.disk ?? ({ v: 1, providers: {} } as Snapshot), writes: 0, failure: undefined as Error | undefined };
	const timers = { started: 0, stopped: 0, active: false };
	const collector = createCollector({
		adapters,
		config: () => overrides.config ?? configWith({ providers: adapters.map((adapter) => adapter.id).filter((id) => ["claude-code", "gemini-app", "antigravity"].includes(id)) }),
		now: () => clock.now,
		store: {
			read: () => structuredClone(disk.value),
			write: (snapshot) => {
				if (disk.failure) throw disk.failure;
				disk.writes += 1;
				disk.value = structuredClone(snapshot);
			},
		},
		context: { environment: {}, homeDirectory: HOME, stateDirectory: STATE, readFile: () => undefined, run: async () => ({ stdout: "" }), importModule: async () => ({}), request: async () => ({ status: 200, body: "" }) },
		timers: {
			setInterval: () => {
				timers.started += 1;
				timers.active = true;
				return { unref() {} };
			},
			clearInterval: () => {
				timers.stopped += 1;
				timers.active = false;
			},
		},
	});
	return { collector, clock, disk, timers };
}

const stateOf = (collector: Collector, id: string) => collector.snapshot().providers[id];

test("T090 ok の結果で status・fetchedAt・windows を置き換え、failures を 0、errorCode を null にする", async () => {
	const adapter = fakeAdapter("gemini-app", [{ kind: "error", code: "QUOTA_TIMEOUT" }, OK(NOW - 5000)]);
	const { collector, clock } = harness([adapter]);
	await collector.refresh();
	clock.now += 600_000;
	await collector.refresh();
	assert.deepEqual(stateOf(collector, "gemini-app"), { status: "ok", fetchedAt: NOW - 5000, attemptAt: NOW, failures: 0, errorCode: null, windows: [WINDOW] });
});

test("T091 error の結果で、前の windows と fetchedAt を残し、errorCode を入れ、failures を 1 増やす", async () => {
	const adapter = fakeAdapter("gemini-app", [OK(NOW), { kind: "error", code: "QUOTA_TIMEOUT" }, { kind: "error", code: "bad code" }]);
	const { collector, clock } = harness([adapter]);
	await collector.refresh();
	clock.now += 300_000;
	await collector.refresh();
	assert.deepEqual(stateOf(collector, "gemini-app"), { status: "error", fetchedAt: NOW, attemptAt: NOW + 300_000, failures: 1, errorCode: "QUOTA_TIMEOUT", windows: [WINDOW] });
	clock.now += 600_000;
	await collector.refresh();
	assert.equal(stateOf(collector, "gemini-app")!.failures, 2);
	assert.equal(stateOf(collector, "gemini-app")!.errorCode, "UNKNOWN");
});

test("T092 pending の結果で、status: pending・枠なしにする", async () => {
	const { collector } = harness([fakeAdapter("claude-code", [{ kind: "pending" }], true)]);
	await collector.refresh();
	assert.deepEqual(stateOf(collector, "claude-code"), { status: "pending", fetchedAt: null, attemptAt: null, failures: 0, errorCode: null, windows: [] });
});

test("T093 unavailable の結果で、そのプロバイダを除き、理由を持つ", async () => {
	const adapter = fakeAdapter("antigravity", [OK(), { kind: "unavailable", reason: "NOT_INSTALLED" }]);
	const { collector, clock } = harness([adapter]);
	await collector.refresh();
	assert.ok(stateOf(collector, "antigravity"));
	clock.now += 300_000;
	await collector.refresh();
	assert.equal(stateOf(collector, "antigravity"), undefined);
	assert.deepEqual([...collector.unavailable()], [["antigravity", "NOT_INSTALLED"]]);
});

test("T093 NEEDS_HOST の unavailable では、残っている値を消さない（host の無い CLI の取得）", async () => {
	const adapter = fakeAdapter("gemini-app", [OK(), { kind: "unavailable", reason: "NEEDS_HOST" }]);
	const { collector, clock } = harness([adapter]);
	await collector.refresh();
	clock.now += 300_000;
	await collector.refresh();
	assert.equal(stateOf(collector, "gemini-app")!.status, "ok");
	assert.deepEqual([...collector.unavailable()], [["gemini-app", "NEEDS_HOST"]]);
});

test("T094 fetch が例外を投げたアダプタを error ADAPTER_FAILED として扱い、ほかの結果を反映する", async () => {
	const { collector } = harness([fakeAdapter("claude-code", [new Error("boom")], true), fakeAdapter("gemini-app", [OK()])]);
	await collector.refresh();
	assert.equal(stateOf(collector, "claude-code")!.errorCode, "ADAPTER_FAILED");
	assert.equal(stateOf(collector, "gemini-app")!.status, "ok");
});

test("T095 cheap でないアダプタは、前の取得から refreshIntervalSec が過ぎるまで取得しない", async () => {
	const adapter = fakeAdapter("gemini-app", [OK()]);
	const { collector, clock } = harness([adapter]);
	await collector.refresh();
	clock.now = NOW + 299_000;
	await collector.refresh();
	assert.equal(adapter.calls(), 1);
	clock.now = NOW + 300_000;
	await collector.refresh();
	assert.equal(adapter.calls(), 2);
});

test("T096 cheap なアダプタは、確認のたびに取得する", async () => {
	const adapter = fakeAdapter("claude-code", [OK()], true);
	const { collector, clock } = harness([adapter]);
	await collector.refresh();
	clock.now += 1000;
	await collector.refresh();
	await collector.refresh();
	assert.equal(adapter.calls(), 3);
});

test("T097 失敗の後の間隔は 2 倍ずつ伸び、1800 秒を超えない", async () => {
	const adapter = fakeAdapter("gemini-app", [{ kind: "error", code: "QUOTA_TIMEOUT" }]);
	const { collector, clock } = harness([adapter]);
	await collector.refresh();
	const gaps: number[] = [];
	let last = clock.now;
	for (let step = 0; step < 6; step += 1) {
		const before = adapter.calls();
		// 取得が起きないまま回り続けないよう、待つ回数に上限を置く
		for (let tick = 0; tick < 400 && adapter.calls() === before; tick += 1) {
			clock.now += 10_000;
			await collector.refresh();
		}
		gaps.push((clock.now - last) / 1000);
		last = clock.now;
	}
	assert.deepEqual(gaps, [600, 1200, 1800, 1800, 1800, 1800]);
});

test("T098 ほかのプロセスが間隔の内に書いた snapshot.json があれば、その値を採って取得しない", async () => {
	const adapter = fakeAdapter("gemini-app", [OK(NOW, 80)]);
	const { collector, clock, disk } = harness([adapter]);
	await collector.refresh();
	clock.now = NOW + 400_000;
	disk.value = { v: 1, providers: { "gemini-app": { status: "ok", fetchedAt: NOW + 350_000, attemptAt: null, failures: 0, errorCode: null, windows: [{ ...WINDOW, remainingPercent: 12 }] } } };
	await collector.refresh();
	assert.equal(adapter.calls(), 1);
	assert.equal(stateOf(collector, "gemini-app")!.windows[0]!.remainingPercent, 12);
});

test("T099 同じアダプタの取得が進行中なら、重ねて始めない", async () => {
	let release: (result: AdapterResult) => void = () => {};
	const adapter = fakeAdapter("gemini-app", [() => new Promise<AdapterResult>((resolve) => (release = resolve))]);
	const { collector } = harness([adapter]);
	const first = collector.refresh();
	const second = collector.refresh({ force: true });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(adapter.calls(), 1);
	release(OK());
	await Promise.all([first, second]);
	assert.equal(stateOf(collector, "gemini-app")!.status, "ok");
});

test("T100 refresh({ force: true }) は間隔を無視するが、10 秒以内の 2 回目は取得しない", async () => {
	const adapter = fakeAdapter("gemini-app", [OK()]);
	const { collector, clock } = harness([adapter]);
	await collector.refresh();
	clock.now += 9_999;
	await collector.refresh({ force: true });
	assert.equal(adapter.calls(), 1);
	clock.now += 1;
	await collector.refresh({ force: true });
	assert.equal(adapter.calls(), 2);
});

test("T101 スナップショットが変わったときだけ購読者に知らせる", async () => {
	const adapter = fakeAdapter("claude-code", [OK(NOW, 80), OK(NOW, 80), OK(NOW, 60)], true);
	const { collector, disk } = harness([adapter]);
	const seen: number[] = [];
	collector.subscribe((snapshot) => seen.push(snapshot.providers["claude-code"]!.windows[0]!.remainingPercent!));
	await collector.refresh();
	await collector.refresh();
	await collector.refresh();
	assert.deepEqual(seen, [80, 60]);
	assert.equal(disk.writes, 2);
});

test("T102 最初の購読でタイマーを始め、最後の購読の解除で止める", () => {
	const { collector, timers } = harness([fakeAdapter("claude-code", [OK()], true)]);
	const first = collector.subscribe(() => {});
	const second = collector.subscribe(() => {});
	assert.equal(timers.started, 1);
	first();
	assert.equal(timers.stopped, 0);
	second();
	second();
	assert.equal(timers.stopped, 1);
	assert.equal(timers.active, false);
	collector.subscribe(() => {});
	assert.equal(timers.started, 2);
});

test("T103 snapshot.json の書き込みが失敗しても、購読者にはメモリの値を知らせる", async () => {
	const { collector, disk } = harness([fakeAdapter("claude-code", [OK()], true)]);
	disk.failure = Object.assign(new Error("read-only"), { code: "EACCES" });
	const seen: Snapshot[] = [];
	collector.subscribe((snapshot) => seen.push(snapshot));
	await collector.refresh();
	assert.equal(seen.length, 1);
	assert.equal(seen[0]!.providers["claude-code"]!.status, "ok");
});

test("T104 設定の providers に無いアダプタを呼ばず、結果の順序は設定の順である", async () => {
	const claude = fakeAdapter("claude-code", [OK()], true);
	const gemini = fakeAdapter("gemini-app", [OK()]);
	const antigravity = fakeAdapter("antigravity", [OK()]);
	const { collector } = harness([claude, gemini, antigravity], { config: configWith({ providers: ["antigravity", "claude-code"] }) });
	await collector.refresh();
	assert.equal(gemini.calls(), 0);
	assert.deepEqual(Object.keys(collector.snapshot().providers), ["antigravity", "claude-code"]);
});

test("T105 同じプロセスで 2 回取り出した collector は同じものである", () => {
	let created = 0;
	const make = () => {
		created += 1;
		return harness([]).collector;
	};
	const first = sharedCollector(make);
	const second = sharedCollector(make);
	assert.equal(first, second);
	assert.equal(created <= 1, true);
});
