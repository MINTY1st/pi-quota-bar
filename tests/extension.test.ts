import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import vm from "node:vm";
import { run as runCli } from "../src/cli.ts";
import { buildBarScript } from "../src/pi-web/bar.ts";
import { MARKER_END, MARKER_START } from "../src/pi-web/patch.ts";
import { configWith, HOME, STATE } from "./support/fixtures.ts";
import { FakeDom } from "./support/fake-dom.ts";
import { CHUNK, command, fakeSession, harness, LAYOUT, okResult, PI_WEB, settle, staticAdapter } from "./support/extension-harness.ts";
import { TIMELINE_END, TIMELINE_START, timelinePatchText } from "./support/timeline-patch.ts";

// Pi Web はキーが command:/… のステータスを、その命令を送るボタンにする。拡張がカスタムフッターを持つ画面でも、残るのはこのボタンだけ
const KEY = "command:/quota";
const lastStatus = (session: ReturnType<typeof fakeSession>) => session.statuses[session.statuses.length - 1];

test("T205 読み込みで /quota を登録し、session_start・turn_end・session_shutdown を購読する", () => {
	const { host } = harness();
	assert.deepEqual([...host.commands.keys()], ["quota"]);
	assert.deepEqual([...host.handlers.keys()].sort(), ["session_shutdown", "session_start", "turn_end"]);
});

test("T206 enabled が偽なら、イベントを購読せず、statusLine を用意せず、/quota は無効である旨を返す", async () => {
	const { host, environment } = harness({ config: configWith({ enabled: false }) });
	assert.deepEqual([...host.handlers.keys()], []);
	assert.deepEqual(environment, {});
	const session = fakeSession();
	await command(host, "", session.context);
	assert.match(session.notices[0]![0], /disabled/);
});

test("T207 読み込みで、条件を満たせば PI_CLAUDE_CODE_STATUS_LINE_COMMAND を書く", () => {
	const { environment } = harness();
	assert.equal(environment.PI_CLAUDE_CODE_STATUS_LINE_COMMAND, '"/usr/bin/node" "/opt/pi-quota-bar/src/providers/statusline-sink.mjs"');
	assert.equal(harness({ environment: { PI_CLAUDE_CODE_STATUS_LINE_COMMAND: "mine" } }).environment.PI_CLAUDE_CODE_STATUS_LINE_COMMAND, "mine");
});

test("T208 hasUI が偽の session_start では、ステータスも Pi Web への適用も行わない", async () => {
	const { host, files } = harness({ piWeb: true });
	const session = fakeSession({ hasUI: false });
	await host.emit("session_start", session.context);
	await settle();
	assert.deepEqual(session.statuses, []);
	assert.deepEqual(files.writes, []);
});

test("T209 Pi Web の中で適用が ready のとき、ステータスに短い要約を出す", async () => {
	const { host, files } = harness({ piWeb: true });
	const session = fakeSession();
	await host.emit("session_start", session.context);
	await settle();
	assert.ok(files.stored.get(LAYOUT)!.includes(MARKER_START));
	const [key, text] = lastStatus(session)!;
	assert.equal(key, KEY);
	assert.equal(text, "Quota: Claude 46% · Gemini 60% · Antigravity 23%");
});

test("T281 ステータスのキーは command:/quota（Pi Web が /quota を送るボタンにし、カスタムフッターの下でも消さない）", async () => {
	const { host } = harness({ piWeb: true });
	const session = fakeSession();
	await host.emit("session_start", session.context);
	await settle();
	assert.ok(session.statuses.length > 0);
	assert.ok(session.statuses.every(([key]) => key === "command:/quota"));
	assert.deepEqual([...host.commands.keys()], ["quota"]);
});

test("T210 ターミナル（Pi Web でない）では、ステータスに要約の 1 行を出す", async () => {
	const { host } = harness();
	const session = fakeSession();
	await host.emit("session_start", session.context);
	await settle();
	assert.deepEqual(lastStatus(session), [KEY, "Quota: Claude 46% · Gemini 60% · Antigravity 23%"]);
});

test("T211 Pi Web の中で適用が failed か disabled のとき、要約の 1 行を出す", async () => {
	const disabled = harness({ piWeb: true, config: configWith({ webPatch: false }) });
	const first = fakeSession();
	await disabled.host.emit("session_start", first.context);
	await settle();
	assert.match(lastStatus(first)![1]!, /^Quota: /);
	const failing = harness({ piWeb: true });
	failing.files.stored.set(LAYOUT, "console.log(1)");
	const second = fakeSession();
	await failing.host.emit("session_start", second.context);
	await settle();
	assert.match(lastStatus(second)![1]!, /^Quota: /);
	assert.ok(second.notices.some(([, type]) => type === "warning"));
});

test("T212 statusText が偽で、Pi Web のリング表示元も不要なとき、ステータスを出さない", async () => {
	const { host } = harness({ config: configWith({ statusText: false }) });
	const session = fakeSession();
	await host.emit("session_start", session.context);
	await settle();
	assert.ok(session.statuses.every(([, text]) => text === undefined));
});

test("T213 表示するプロバイダが 0 個のとき、setStatus(command:/quota, undefined) を呼ぶ", async () => {
	const { host } = harness({ config: configWith({ providers: [] }) });
	const session = fakeSession();
	await host.emit("session_start", session.context);
	await settle();
	assert.deepEqual(session.statuses, [[KEY, undefined]]);
});

test("T214 スナップショットが変わるとステータスを出し直し、文字列が同じなら setStatus を呼ばない", async () => {
	const claude = staticAdapter("claude-code", "Claude", [okResult(46), okResult(46), okResult(30)], true);
	const { host, collector } = harness({ adapters: [claude], config: configWith({ providers: ["claude-code"] }) });
	const session = fakeSession();
	await host.emit("session_start", session.context);
	await settle();
	const before = session.statuses.length;
	await collector.refresh();
	assert.equal(session.statuses.length, before);
	await collector.refresh();
	assert.equal(session.statuses.length, before + 1);
	assert.equal(lastStatus(session)![1], "Quota: Claude 30%");
});

test("T215 turn_end の 1.5 秒後に取得を始め、その前には始めない", async () => {
	const claude = staticAdapter("claude-code", "Claude", [okResult(46)], true);
	const { host, advance } = harness({ adapters: [claude], config: configWith({ providers: ["claude-code"] }) });
	const session = fakeSession();
	await host.emit("session_start", session.context);
	await settle();
	const afterStart = claude.calls();
	await host.emit("turn_end", session.context);
	await advance(1499);
	assert.equal(claude.calls(), afterStart);
	await advance(1);
	assert.equal(claude.calls(), afterStart + 1);
});

test("T216 session_shutdown で購読をやめ、ステータスを消し、その後の通知で setStatus を呼ばない", async () => {
	const claude = staticAdapter("claude-code", "Claude", [okResult(46), okResult(10)], true);
	const { host, collector } = harness({ adapters: [claude], config: configWith({ providers: ["claude-code"] }) });
	const session = fakeSession();
	await host.emit("session_start", session.context);
	await settle();
	await host.emit("turn_end", session.context);
	await host.emit("session_shutdown", session.context);
	assert.deepEqual(lastStatus(session), [KEY, undefined]);
	const count = session.statuses.length;
	await collector.refresh();
	assert.equal(session.statuses.length, count);
});

test("T217 session_shutdown で setStatus が例外を投げても、外へ投げない", async () => {
	const { host } = harness();
	await host.emit("session_start", fakeSession().context);
	await assert.doesNotReject(host.emit("session_shutdown", fakeSession({ failStatus: true }).context));
});

test("T218 2 つのセッションが同じ collector を使い、片方の終了でもう片方の更新が止まらない", async () => {
	// 2 つの session_start の取得は、進行中のものに合流するので 1 回になる
	const claude = staticAdapter("claude-code", "Claude", [okResult(46), okResult(20)], true);
	const first = harness({ adapters: [claude], config: configWith({ providers: ["claude-code"] }) });
	const second = harness({ adapters: [claude], config: configWith({ providers: ["claude-code"] }), collector: first.collector });
	const one = fakeSession();
	const two = fakeSession();
	await first.host.emit("session_start", one.context);
	await second.host.emit("session_start", two.context);
	await settle();
	await first.host.emit("session_shutdown", one.context);
	await first.collector.refresh();
	assert.equal(lastStatus(two)![1], "Quota: Claude 20%");
});

test("T225 /quota refresh は取得が終わるのを待ってから表示する", async () => {
	let release: () => void = () => {};
	const slow = { id: "gemini-app", displayName: "Gemini", cheap: false, fetch: () => new Promise<ReturnType<typeof okResult>>((resolve) => (release = () => resolve(okResult(77)))) };
	const { host } = harness({ adapters: [slow], config: configWith({ providers: ["gemini-app"] }) });
	const session = fakeSession();
	const pending = command(host, "refresh", session.context);
	await settle();
	assert.equal(session.notices.length, 0);
	release();
	await pending;
	assert.match(session.notices[0]![0], /77%/);
});

test("T226 /quota web apply・web remove・web status は、CLI と同じ結果の行を通知する", async () => {
	const { host, files } = harness({ piWeb: true });
	const session = fakeSession();
	await command(host, "web apply", session.context);
	assert.equal(session.notices[0]![0], "Added the quota bar script: layout-abc.js\nReload the page without cache (Ctrl+Shift+R) to see it.");
	await command(host, "web status", session.context);
	assert.equal(session.notices[1]![0], "The quota bar script is installed: layout-abc.js");
	await command(host, "web remove", session.context);
	assert.equal(session.notices[2]![0], "Removed the quota bar script: layout-abc.js");
	assert.ok(!files.stored.get(LAYOUT)!.includes(MARKER_START));
	assert.equal(join(PI_WEB), PI_WEB);
});

test("T227 /quota の知らない引数は、使い方を通知する", async () => {
	const { host } = harness();
	const session = fakeSession();
	await command(host, "bogus", session.context);
	assert.match(session.notices[0]![0], /^Usage: \/quota \[refresh\|web apply\|web remove\|web status\]/);
});

test("T224 /quota の Notes に、設定の problems と statusLine が foreign のときの案内を出す", async () => {
	const { host } = harness({ problems: ["config: ring must be \"lowest\" or \"first\"; using \"lowest\""], environment: { PI_CLAUDE_CODE_STATUS_LINE_COMMAND: "my-status" } });
	const session = fakeSession();
	await command(host, "", session.context);
	const text = session.notices[0]![0];
	assert.match(text, /Notes:\n {2}- config: ring must be/);
	assert.match(text, /- Claude Code: PI_CLAUDE_CODE_STATUS_LINE_COMMAND already runs another command/);
});

test("T304 書き足す前の layout を持つ画面で session_start の全送信を時系列に描くと、最初から最後までボタン・親の属性・全件フッターの残量欄が短い要約と一致し、内訳もワイヤも混ざらない", async () => {
	const { host, files, clock } = harness({ piWeb: true });
	const cachedLayout = files.read(LAYOUT)!;
	assert.equal(cachedLayout.includes(MARKER_START), false);
	const session = fakeSession();
	await host.emit("session_start", session.context);
	await settle();
	assert.equal(files.read(LAYOUT)!.includes(MARKER_START), true);
	assert.equal(cachedLayout.includes(MARKER_START), false);
	const dom = new FakeDom(clock.now);
	vm.runInNewContext(cachedLayout, { self: dom.window, window: dom.window, document: dom.document });
	const activeStatuses = new Map<string, string>();
	const expectedSteps = ["Quota: Claude 46%", "Quota: Claude 46% · Gemini 60%", "Quota: Claude 46% · Gemini 60% · Antigravity 23%"];
	let shownCount = 0;
	for (const [key, text] of session.statuses) {
		if (text === undefined) activeStatuses.delete(key);
		else activeStatuses.set(key, text);
		const shelf = dom.renderStatusShelf(activeStatuses, { withFooter: true });
		dom.mutate();
		dom.advance(100);
		assert.equal(dom.document.querySelector(".pi-quota-bar"), null);
		if (activeStatuses.size === 0) continue;
		const expected = expectedSteps[shownCount];
		shownCount += 1;
		const button = shelf.querySelector(".extension-status-command")!;
		const statusLine = shelf.querySelector(".extension-status-line")!;
		const footer = shelf.querySelector("pre.extension-footer")!;
		assert.equal(text, expected);
		assert.equal(button.textContent, expected);
		assert.equal(button.getAttribute("title"), `${expected} · /quota`);
		assert.equal(button.getAttribute("aria-label"), `${expected} (/quota)`);
		assert.equal(statusLine.getAttribute("title"), expected);
		assert.equal(statusLine.getAttribute("aria-label"), expected);
		assert.equal(footer.textContent, expected);
	}
	assert.equal(shownCount, expectedSteps.length);
});

test("T306 適用済みで書き換えなしの再開始でも、新しいセッションへ同じ要約と同じ内訳をそれぞれ初回送出し、旧タブと全件フッターには要約だけが残る", async () => {
	const resetAt = Date.UTC(2026, 11, 18, 0, 0, 0);
	const observedAt = Date.UTC(2026, 11, 14, 9, 0, 0);
	const firstClaude = {
		kind: "ok" as const,
		observedAt,
		windows: [
			{ kind: "5h" as const, scope: undefined, remainingPercent: 95, resetsAt: resetAt, active: true },
			{ kind: "wk" as const, scope: undefined, remainingPercent: 46, resetsAt: resetAt, active: true },
			{ kind: "wk" as const, scope: "Fable", remainingPercent: 72, resetsAt: resetAt, active: true },
		],
	};
	const updatedClaude = {
		kind: "ok" as const,
		observedAt,
		windows: [
			{ kind: "5h" as const, scope: undefined, remainingPercent: 95, resetsAt: resetAt, active: true },
			{ kind: "wk" as const, scope: undefined, remainingPercent: 46, resetsAt: resetAt, active: true },
			{ kind: "wk" as const, scope: "Fable", remainingPercent: 80, resetsAt: resetAt, active: true },
		],
	};
	const claude = staticAdapter("claude-code", "Claude", [firstClaude, firstClaude, updatedClaude], true);
	const gemini = staticAdapter("gemini-app", "Gemini", [okResult(60)]);
	const { host, files, collector, clock } = harness({ piWeb: true, adapters: [claude, gemini], config: configWith({ providers: ["claude-code", "gemini-app"] }) });
	const cachedLayout = files.read(LAYOUT)!;
	const first = fakeSession();
	await host.emit("session_start", first.context);
	await settle();
	assert.equal(files.writes.length, 1);
	const expectedSummary = "Quota: Claude 46% · Gemini 60%";
	assert.deepEqual(lastStatus(first), [KEY, expectedSummary]);
	assert.ok(first.widgets.length > 0);
	const firstWidget = first.widgets[first.widgets.length - 1]!;
	assert.equal(firstWidget[0], "Quota details");
	assert.equal(firstWidget[1]?.[0], expectedSummary);

	const second = fakeSession();
	await host.emit("session_start", second.context);
	await settle();
	assert.equal(files.writes.length, 1);
	assert.equal(second.notices.length, 0);
	assert.equal(second.statuses[0]?.[1], expectedSummary);
	assert.equal(second.widgets[0]?.[0], "Quota details");
	assert.deepEqual(second.widgets[0]?.[1], firstWidget[1]);

	const statusCountBefore = second.statuses.length;
	const widgetCountBefore = second.widgets.length;
	await collector.refresh();
	assert.equal(second.statuses.length, statusCountBefore);
	assert.equal(second.widgets.length, widgetCountBefore + 1);
	assert.ok(second.widgets[second.widgets.length - 1]?.[1]?.some((line) => line.includes("Week [Fable] | 80%")));

	const dom = new FakeDom(clock.now);
	vm.runInNewContext(cachedLayout, { self: dom.window, window: dom.window, document: dom.document });
	const activeStatuses = new Map<string, string>();
	for (const [statusKey, statusValue] of second.statuses) {
		if (statusValue === undefined) activeStatuses.delete(statusKey);
		else activeStatuses.set(statusKey, statusValue);
	}
	const shelf = dom.renderStatusShelf(activeStatuses, { withFooter: true });
	assert.equal(shelf.querySelector(".extension-status-command")?.textContent, expectedSummary);
	assert.equal(shelf.querySelector("pre.extension-footer")?.textContent, expectedSummary);
});

async function checkNonWebModes(): Promise<void> {
	const terminal = harness();
	const terminalSession = fakeSession();
	await terminal.host.emit("session_start", terminalSession.context);
	await settle();
	assert.deepEqual(lastStatus(terminalSession), [KEY, "Quota: Claude 46% · Gemini 60% · Antigravity 23%"]);
	assert.deepEqual(terminalSession.widgets, []);

	const patchOff = harness({ piWeb: true, config: configWith({ webPatch: false }) });
	const patchOffSession = fakeSession();
	await patchOff.host.emit("session_start", patchOffSession.context);
	await settle();
	assert.equal(lastStatus(patchOffSession)?.[1], "Quota: Claude 46% · Gemini 60% · Antigravity 23%");
	assert.deepEqual(patchOffSession.widgets, []);

	const brokenPatch = harness({ piWeb: true });
	brokenPatch.files.stored.set(LAYOUT, "console.log(0)");
	const brokenSession = fakeSession();
	await brokenPatch.host.emit("session_start", brokenSession.context);
	await settle();
	assert.equal(lastStatus(brokenSession)?.[1], "Quota: Claude 46% · Gemini 60% · Antigravity 23%");
	assert.deepEqual(brokenSession.widgets, []);

	const noUi = harness({ piWeb: true });
	const noUiSession = fakeSession({ hasUI: false });
	await noUi.host.emit("session_start", noUiSession.context);
	await settle();
	assert.deepEqual(noUiSession.statuses, []);
	assert.deepEqual(noUiSession.widgets, []);
}

async function checkWebEdgeModes(): Promise<void> {
	const statusOffReady = harness({ piWeb: true, config: configWith({ statusText: false }) });
	const statusOffSession = fakeSession();
	await statusOffReady.host.emit("session_start", statusOffSession.context);
	await settle();
	assert.equal(lastStatus(statusOffSession)?.[1], "Quota: Claude 46% · Gemini 60% · Antigravity 23%");
	assert.equal(statusOffSession.widgets[statusOffSession.widgets.length - 1]?.[0], "Quota details");

	const withoutWidgetHost = harness({ piWeb: true });
	const noWidgetSession = fakeSession({ withoutWidget: true });
	await withoutWidgetHost.host.emit("session_start", noWidgetSession.context);
	await settle();
	assert.equal(lastStatus(noWidgetSession)?.[1], "Quota: Claude 46% · Gemini 60% · Antigravity 23%");
	await command(withoutWidgetHost.host, "", noWidgetSession.context);
	assert.match(noWidgetSession.notices[noWidgetSession.notices.length - 1]![0], /Quota \(remaining\)/);

	const failingWidgetHost = harness({ piWeb: true });
	const failingWidgetSession = fakeSession({ failWidget: true });
	await failingWidgetHost.host.emit("session_start", failingWidgetSession.context);
	await settle();
	assert.equal(lastStatus(failingWidgetSession)?.[1], "Quota: Claude 46% · Gemini 60% · Antigravity 23%");
	await assert.doesNotReject(failingWidgetHost.host.emit("session_shutdown", failingWidgetSession.context));

	await checkWidgetUpdateFailureClearsStale();
}

async function checkWidgetUpdateFailureClearsStale(): Promise<void> {
	const observedAt = Date.UTC(2026, 11, 14, 9, 0, 0);
	const resetAt = Date.UTC(2026, 11, 18, 0, 0, 0);
	const claudeWithFable = (fablePercent: number) => ({
		kind: "ok" as const,
		observedAt,
		windows: [
			{ kind: "5h" as const, scope: undefined, remainingPercent: 95, resetsAt: resetAt, active: true },
			{ kind: "wk" as const, scope: undefined, remainingPercent: 46, resetsAt: resetAt, active: true },
			{ kind: "wk" as const, scope: "Fable", remainingPercent: fablePercent, resetsAt: resetAt, active: true },
		],
	});
	const adapter = staticAdapter("claude-code", "Claude", [claudeWithFable(72), claudeWithFable(74), claudeWithFable(72), claudeWithFable(76)], true);
	const { host, collector } = harness({ piWeb: true, adapters: [adapter], config: configWith({ providers: ["claude-code"] }) });
	const session = fakeSession();
	await host.emit("session_start", session.context);
	await settle();
	assert.equal(lastStatus(session)?.[1], "Quota: Claude 46%");
	assert.ok(session.widgets[session.widgets.length - 1]?.[1]?.some((line) => line.includes("Week [Fable] | 72%")));

	const originalSetWidget = session.context.ui.setWidget!;
	let failUpdatesOnly = true;
	let failedUpdateAttempts = 0;
	session.context.ui.setWidget = (key, lines) => {
		if (failUpdatesOnly && lines !== undefined) {
			failedUpdateAttempts += 1;
			throw new Error("widget update failed");
		}
		originalSetWidget(key, lines);
	};
	await assert.doesNotReject(collector.refresh());
	assert.equal(failedUpdateAttempts, 1);
	assert.equal(lastStatus(session)?.[1], "Quota: Claude 46%");
	assert.deepEqual(session.widgets[session.widgets.length - 1], ["Quota details", undefined]);

	failUpdatesOnly = false;
	await collector.refresh();
	assert.ok(session.widgets[session.widgets.length - 1]?.[1]?.some((line) => line.includes("Week [Fable] | 72%")));

	Object.defineProperty(session.context.ui, "setWidget", {
		get() {
			throw new Error("setWidget getter failed");
		},
		configurable: true,
	});
	await assert.doesNotReject(collector.refresh());
	Object.defineProperty(session.context.ui, "setWidget", { value: originalSetWidget, writable: true, configurable: true });
	await host.emit("session_shutdown", session.context);
	assert.deepEqual(session.widgets[session.widgets.length - 1], ["Quota details", undefined]);
}

async function checkZeroAndShutdown(): Promise<void> {
	const zeroTargets = harness({ piWeb: true, config: configWith({ providers: [] }) });
	const zeroSession = fakeSession();
	await zeroTargets.host.emit("session_start", zeroSession.context);
	await settle();
	await zeroTargets.host.emit("session_shutdown", zeroSession.context);
	assert.deepEqual(zeroSession.widgets, []);

	const shrinkingAdapter = staticAdapter("claude-code", "Claude", [okResult(46), { kind: "unavailable", reason: "NOT_SIGNED_IN" }], true);
	const shrinking = harness({ piWeb: true, adapters: [shrinkingAdapter], config: configWith({ providers: ["claude-code"] }) });
	const shrinkSession = fakeSession();
	await shrinking.host.emit("session_start", shrinkSession.context);
	await settle();
	assert.equal(shrinkSession.widgets.length, 1);
	const originalShrinkSetWidget = shrinkSession.context.ui.setWidget!;
	let failClearOnce = true;
	let clearFailureCount = 0;
	shrinkSession.context.ui.setWidget = (key, lines) => {
		if (failClearOnce && lines === undefined) {
			failClearOnce = false;
			clearFailureCount += 1;
			throw new Error("temporary clear failure");
		}
		originalShrinkSetWidget(key, lines);
	};
	await shrinking.collector.refresh();
	assert.equal(clearFailureCount, 1);
	assert.deepEqual(lastStatus(shrinkSession), [KEY, undefined]);
	assert.equal(shrinkSession.widgets.length, 1);
	await shrinking.host.emit("session_shutdown", shrinkSession.context);
	assert.deepEqual(shrinkSession.widgets[shrinkSession.widgets.length - 1], ["Quota details", undefined]);

	let finishSlow: () => void = () => {};
	const slow = { id: "gemini-app", displayName: "Gemini", cheap: false, fetch: () => new Promise<ReturnType<typeof okResult>>((resolve) => (finishSlow = () => resolve(okResult(55)))) };
	const shutdownHost = harness({ piWeb: true, adapters: [staticAdapter("claude-code", "Claude", [okResult(46)], true), slow], config: configWith({ providers: ["claude-code", "gemini-app"] }) });
	const activeSession = fakeSession();
	await shutdownHost.host.emit("session_start", activeSession.context);
	await settle();
	let failStatusNow = true;
	const originalSetStatus = activeSession.context.ui.setStatus;
	activeSession.context.ui.setStatus = (key, text) => {
		if (failStatusNow) throw new Error("status closed");
		originalSetStatus(key, text);
	};
	await assert.doesNotReject(shutdownHost.host.emit("session_shutdown", activeSession.context));
	assert.deepEqual(activeSession.widgets[activeSession.widgets.length - 1], ["Quota details", undefined]);
	failStatusNow = false;
	const statusesAfterShutdown = activeSession.statuses.length;
	const widgetsAfterShutdown = activeSession.widgets.length;
	finishSlow();
	await settle();
	assert.equal(activeSession.statuses.length, statusesAfterShutdown);
	assert.equal(activeSession.widgets.length, widgetsAfterShutdown);
}

test("T314 端末・適用失敗・webPatch 無効・statusText 無効・表示対象ゼロ・UI 不在・終了時は各表示条件を守り、ウィジェットがなくても要約やコマンドを損なわない", async () => {
	await checkNonWebModes();
	await checkWebEdgeModes();
	await checkZeroAndShutdown();
});

test("T315 timeline 同居のチャンクで自分のブロックだけをその場で更新し、再適用で変わらず、/quota と web apply・status・remove の結果と他方のブロックを保つ", async () => {
	const timelineBody = "\n;(function(){window.__piTodoTimeline=1;})();\n";
	const timelineBlock = `\n${TIMELINE_START}${timelineBody}${TIMELINE_END}\n`;
	const legacyQuotaBlock = `\n${MARKER_START}\n;(function(){/* legacy v0.2.0 */})();\n${MARKER_END}\n`;
	const { host, files, clock } = harness({ piWeb: true });
	files.stored.set(LAYOUT, `${CHUNK}${legacyQuotaBlock}${timelineBlock}`);

	const session = fakeSession();
	await host.emit("session_start", session.context);
	await settle();

	const expectedInPlace = `${CHUNK}\n${MARKER_START}${buildBarScript()}${MARKER_END}\n${timelineBlock}`;
	assert.equal(files.read(LAYOUT), expectedInPlace);
	assert.equal(timelinePatchText(expectedInPlace, timelineBody), null);
	const writesAfterStart = files.writes.length;

	await command(host, "web apply", session.context);
	assert.equal(files.writes.length, writesAfterStart);
	assert.equal(files.read(LAYOUT), expectedInPlace);
	assert.equal(session.notices[session.notices.length - 1]?.[0], "The quota bar script is already in place: layout-abc.js");

	await command(host, "", session.context);
	const quotaReport = session.notices[session.notices.length - 1]![0];
	assert.match(quotaReport, /^Quota \(remaining\)\nClaude · [\s\S]*Gemini · [\s\S]*Antigravity · /);
	assert.doesNotMatch(quotaReport, /Limit \[group\] \| Left \| Reset \(UTC\)|Fade after/);

	await command(host, "web status", session.context);
	assert.equal(session.notices[session.notices.length - 1]?.[0], "The quota bar script is installed: layout-abc.js");

	await command(host, "web remove", session.context);
	assert.equal(session.notices[session.notices.length - 1]?.[0], "Removed the quota bar script: layout-abc.js");
	assert.equal(files.read(LAYOUT), `${CHUNK}${timelineBlock}`);

	const cliContext = {
		files,
		environment: { PI_QUOTA_BAR_STATE_DIR: STATE },
		cwd: PI_WEB,
		execPath: "/usr/bin/node",
		homeDirectory: HOME,
		now: () => clock.now,
		run: async () => ({ stdout: "" }),
		importModule: async () => ({}),
	};
	assert.deepEqual(await runCli(["web", "status", "--dir", PI_WEB], cliContext), { exitCode: 0, lines: ["The quota bar script is not installed."] });
	const reapplied = await runCli(["web", "apply", "--dir", PI_WEB], cliContext);
	assert.equal(reapplied.exitCode, 0);
	assert.equal(files.read(LAYOUT), `${CHUNK}${timelineBlock}\n${MARKER_START}${buildBarScript()}${MARKER_END}\n`);
});

test("T378 未適用タブは要約と手で開閉できる内訳を残し、印も内訳の語・日時・コード・旧形式も露出しない", async () => {
	const adapters = [staticAdapter("claude-code", "Claude", [okResult(46)]), staticAdapter("gemini-app", "Gemini", [{ kind: "error", code: "GEMINI_TEST" }])];
	const { host, files, clock } = harness({ piWeb: true, adapters });
	const cached = files.read(LAYOUT)!;
	const session = fakeSession();
	await host.emit("session_start", session.context);
	await settle();
	const dom = new FakeDom(clock.now);
	const controller = dom.createPiWebShelf({ version: "0.22.1", withFooter: true });
	const { shelf } = controller;
	vm.runInNewContext(cached, { self: dom.window, window: dom.window, document: dom.document });
	for (const event of session.events) {
		if (event.method === "setWidget") controller.setWidget(event.key, event.lines);
		else controller.setStatus(event.key, event.text);
		dom.advance(60);
		assert.doesNotMatch(shelf.outerHTML, /qb1|Checked|Fade after|Reset \(UTC\)|GEMINI_TEST|\d{4}-\d\d-\d\d|data-pi-quota-bar/);
	}
	const summary = "Quota: Claude 46% · Gemini !";
	assert.equal(shelf.querySelector(".extension-status-command")?.textContent, summary);
	assert.equal(shelf.querySelector("pre.extension-footer")?.textContent, summary);
	const trigger = shelf.querySelector(".extension-widget-trigger")!;
	assert.equal(trigger.textContent, "Quota details");
	assert.equal(trigger.getAttribute("aria-expanded"), "false");
	controller.toggleWidget("Quota details");
	assert.equal(trigger.getAttribute("aria-expanded"), "true");
	assert.match(shelf.querySelector(".extension-widget-content")!.textContent, /Checked [\s\S]+GEMINI_TEST/);
	controller.toggleWidget("Quota details");
	assert.equal(trigger.getAttribute("aria-expanded"), "false");
	assert.equal(shelf.querySelector(".extension-widget-panel"), null);
	assert.equal(dom.document.querySelectorAll("[data-pi-quota-bar-hidden]").length, 0);
});

test("T379 v0.2.1 の英日両方の要約・内訳キー・行・送信順・終了時の消去を保つ", async () => {
	const samples = [
		{
			locale: "en", key: "Quota details", lines: [
				"Quota: Claude 46%",
				"Ring: lowest remaining · Fade after 1800 seconds",
				"Limit [group] | Left | Reset (UTC)",
				"Claude · Checked 2025-12-11 05:13:20 UTC",
				"  5h | 46% | 2025-12-11 06:13:20",
			],
		},
		{
			locale: "ja", key: "残量の内訳", lines: [
				"残量: Claude 46%",
				"リング: 最小残量 · 薄くなるまで 1800秒",
				"枠 [グループ] | 残量 | リセット (UTC)",
				"Claude · 取得 2025-12-11 05:13:20 UTC",
				"  5時間 | 46% | 2025-12-11 06:13:20",
			],
		},
	] as const;
	for (const { locale, key, lines } of samples) {
		const config = configWith({ providers: ["claude-code"], locale });
		const { host } = harness({ piWeb: true, adapters: [staticAdapter("claude-code", "Claude", [okResult(46)], true)], config });
		const session = fakeSession();
		await host.emit("session_start", session.context);
		await settle();
		await host.emit("session_shutdown", session.context);
		assert.deepEqual(session.events, [
			{ method: "setStatus", key: "command:/quota", text: undefined },
			{ method: "setStatus", key: "command:/quota", text: lines[0] },
			{ method: "setWidget", key, lines },
			{ method: "setStatus", key: "command:/quota", text: undefined },
			{ method: "setWidget", key, lines: undefined },
		]);
	}
});
