import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import vm from "node:vm";
import { MARKER_START } from "../src/pi-web/patch.ts";
import { configWith } from "./support/fixtures.ts";
import { FakeDom } from "./support/fake-dom.ts";
import { command, fakeSession, harness, LAYOUT, okResult, PI_WEB, settle, staticAdapter } from "./support/extension-harness.ts";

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

test("T209 Pi Web の中で適用が ready のとき、ステータスにワイヤ文字列を出す", async () => {
	const { host, files } = harness({ piWeb: true });
	const session = fakeSession();
	await host.emit("session_start", session.context);
	await settle();
	assert.ok(files.stored.get(LAYOUT)!.includes(MARKER_START));
	const [key, text] = lastStatus(session)!;
	assert.equal(key, KEY);
	assert.match(text!, /^qb1 lang=en ring=lowest stale=1800 \| claude-code n=Claude s=ok t=\d+ 5h=46@\d+ \| gemini-app n=Gemini s=ok .* \| antigravity /);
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

test("T212 statusText が偽で、ワイヤ文字列も出せないとき、ステータスを出さない", async () => {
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
