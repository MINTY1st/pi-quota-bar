import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { geminiAppAdapter } from "../src/providers/gemini-app.ts";
import { configWith, decoyToken, fakeContext, HOME } from "./support/fixtures.ts";
import type { FakeContextOptions } from "./support/fixtures.ts";

const AGENT_PACKAGE = join(HOME, ".pi", "agent", "npm", "node_modules", "pi-gemini-app");
const manifest = (name = "pi-gemini-app") => JSON.stringify({ name, version: "0.1.17" });
const PAYLOAD = Symbol("payload");

interface Received {
	token?: unknown;
	options?: { signal?: unknown; timeoutMs?: unknown };
	argumentCount?: number;
	decoded?: unknown;
}

/** pi-gemini-app の 2 つのモジュールの偽物 */
function modules(rows: unknown[], received: Received = {}, failure?: unknown) {
	return async (path: string) => {
		if (path.endsWith("quota-transport.mjs")) {
			return {
				fetchGoogleUsageInfo: async (...values: unknown[]) => {
					received.token = values[0];
					received.options = values[1] as Received["options"];
					received.argumentCount = values.length;
					if (failure !== undefined) throw failure;
					return { payload: PAYLOAD };
				},
			};
		}
		return {
			decodeUsageInfo: (payload: unknown) => {
				received.decoded = payload;
				return { usageRows: rows };
			},
		};
	};
}

const host = (token: string | undefined | Error) => ({
	hasProvider: () => true,
	apiKey: async () => {
		if (token instanceof Error) throw token;
		return token;
	},
});

const options = (overrides: FakeContextOptions = {}): FakeContextOptions => ({
	host: host(decoyToken()),
	files: { [join(AGENT_PACKAGE, "package.json")]: manifest() },
	importModule: modules([]),
	...overrides,
});

const fetchWith = (overrides: FakeContextOptions = {}) => {
	const fake = fakeContext(options(overrides));
	return { result: geminiAppAdapter.fetch(fake.context), calls: fake.calls };
};

const row = (groupType: number, providerPercent: number | null, providerTimestamp: string | null, label = "Usage") => ({ label, providerPercent, percentMeaning: "used", providerTimestamp, groupType });

test("T071 host が無ければ unavailable NEEDS_HOST を返し、importModule を呼ばない", async () => {
	const { result, calls } = fetchWith({ host: undefined });
	assert.deepEqual(await result, { kind: "unavailable", reason: "NEEDS_HOST" });
	assert.deepEqual(calls.imports, []);
});

test("T072 パッケージが見つからなければ unavailable NOT_INSTALLED を返す", async () => {
	assert.deepEqual(await fetchWith({ files: {} }).result, { kind: "unavailable", reason: "NOT_INSTALLED" });
});

test("T073 候補の package.json の name が pi-gemini-app でなければ採らない", async () => {
	const files = { [join(AGENT_PACKAGE, "package.json")]: manifest("something-else") };
	assert.deepEqual(await fetchWith({ files }).result, { kind: "unavailable", reason: "NOT_INSTALLED" });
	assert.deepEqual(await fetchWith({ files: { [join(AGENT_PACKAGE, "package.json")]: "{ broken" } }).result, { kind: "unavailable", reason: "NOT_INSTALLED" });
});

test("T074 場所の候補を、設定の packageDir、PI_GEMINI_APP_DIR、エージェントのディレクトリの順に試す", async () => {
	const configured = join("/", "configured");
	const fromEnvironment = join("/", "from-environment");
	const files = { [join(configured, "package.json")]: manifest(), [join(fromEnvironment, "package.json")]: manifest(), [join(AGENT_PACKAGE, "package.json")]: manifest() };
	const environment = { PI_GEMINI_APP_DIR: fromEnvironment };
	const first = fetchWith({ files, environment, config: configWith({ geminiApp: { packageDir: configured } }) });
	await first.result;
	assert.ok(first.calls.imports.every((path) => path.startsWith(configured)), String(first.calls.imports));
	const second = fetchWith({ files, environment });
	await second.result;
	assert.ok(second.calls.imports.every((path) => path.startsWith(fromEnvironment)), String(second.calls.imports));
	const relative = fetchWith({ files: { [join("relative", "package.json")]: manifest() }, environment: { PI_GEMINI_APP_DIR: "relative" } });
	assert.deepEqual(await relative.result, { kind: "unavailable", reason: "NOT_INSTALLED" });
	assert.ok(!relative.calls.read.some((path) => path.startsWith("relative")), "相対パスの候補は読まない");
});

test("T075 エージェントのディレクトリは PI_CODING_AGENT_DIR、無ければホームの .pi/agent である", async () => {
	const agent = join("/", "agent-dir");
	const files = { [join(agent, "npm", "node_modules", "pi-gemini-app", "package.json")]: manifest() };
	const custom = fetchWith({ files, environment: { PI_CODING_AGENT_DIR: agent } });
	assert.equal((await custom.result).kind, "ok");
	const fallback = fetchWith();
	assert.equal((await fallback.result).kind, "ok");
	assert.ok(fallback.calls.imports[0]!.startsWith(AGENT_PACKAGE));
});

test("T076 host.apiKey が undefined・空文字・例外なら unavailable NOT_SIGNED_IN を返す", async () => {
	for (const token of [undefined, "", new Error("no auth")]) {
		assert.deepEqual(await fetchWith({ host: host(token) }).result, { kind: "unavailable", reason: "NOT_SIGNED_IN" }, String(token));
	}
});

test("T077 groupType 1 の行を 5h、2 の行を wk にし、使用率を残量にする", async () => {
	const result = await fetchWith({ importModule: modules([row(1, 20, "2026-12-11T10:00:00Z"), row(2, 40, "2026-12-15T00:00:00Z")]) }).result;
	assert.deepEqual(result, {
		kind: "ok",
		observedAt: 1_765_430_000_000,
		windows: [
			{ kind: "5h", scope: undefined, remainingPercent: 80, resetsAt: Date.parse("2026-12-11T10:00:00Z"), active: true },
			{ kind: "wk", scope: undefined, remainingPercent: 60, resetsAt: Date.parse("2026-12-15T00:00:00Z"), active: true },
		],
	});
});

test("T078 groupType がそれ以外の行を kind: x にし、label を正規化して scope にする", async () => {
	const result = await fetchWith({ importModule: modules([row(7, 10, null, "Deep Research <beta>")]) }).result;
	assert.deepEqual(result.kind === "ok" && result.windows, [{ kind: "x", scope: "Deep-Research--beta-", remainingPercent: 90, resetsAt: null, active: true }]);
});

test("T079 providerPercent が null の行を残量 null に、providerTimestamp が null の行を resetsAt: null にする", async () => {
	const result = await fetchWith({ importModule: modules([row(1, null, null)]) }).result;
	assert.deepEqual(result.kind === "ok" && result.windows, [{ kind: "5h", scope: undefined, remainingPercent: null, resetsAt: null, active: true }]);
});

test("T080 行が 0 個なら、枠なしの ok を返す", async () => {
	assert.deepEqual(await fetchWith().result, { kind: "ok", observedAt: 1_765_430_000_000, windows: [] });
});

test("T081 fetchGoogleUsageInfo か decodeUsageInfo が関数でなければ error GEMINI_INCOMPATIBLE を返す", async () => {
	const missingDecode = async (path: string) => (path.endsWith("quota.mjs") ? { decodeUsageInfo: "nope" } : modules([])(path));
	const missingFetch = async (path: string) => (path.endsWith("quota-transport.mjs") ? {} : modules([])(path));
	const failing = async () => {
		throw new Error("cannot import");
	};
	for (const importModule of [missingDecode, missingFetch, failing]) {
		assert.deepEqual(await fetchWith({ importModule }).result, { kind: "error", code: "GEMINI_INCOMPATIBLE" });
	}
});

test("T082 取得の例外の code が形に合えばそのコードを、合わなければ GEMINI_FETCH_FAILED を返す", async () => {
	const coded = Object.assign(new Error("QUOTA_TIMEOUT"), { code: "QUOTA_TIMEOUT" });
	assert.deepEqual(await fetchWith({ importModule: modules([], {}, coded) }).result, { kind: "error", code: "QUOTA_TIMEOUT" });
	for (const failure of [new Error("x"), Object.assign(new Error("x"), { code: "bad code" }), "plain string"]) {
		assert.deepEqual(await fetchWith({ importModule: modules([], {}, failure) }).result, { kind: "error", code: "GEMINI_FETCH_FAILED" });
	}
});

test("T083 取得の例外の message にトークンが入っていても、結果に現れない", async () => {
	const token = decoyToken();
	const failure = Object.assign(new Error(`request failed with Bearer ${token}`), { code: `Bearer ${token}` });
	const result = await fetchWith({ host: host(token), importModule: modules([], {}, failure) }).result;
	assert.ok(!JSON.stringify(result).includes(token));
	assert.ok(!JSON.stringify(result).includes("decoyTokenValue"));
});

test("T084 読み込むモジュールのパスは、採った場所の下の 2 つだけである", async () => {
	const { result, calls } = fetchWith();
	await result;
	assert.deepEqual(calls.imports.sort(), [join(AGENT_PACKAGE, "src", "gateway", "quota-transport.mjs"), join(AGENT_PACKAGE, "src", "gateway", "quota.mjs")].sort());
});

test("T085 トークンを fetchGoogleUsageInfo の第 1 引数にだけ渡し、timeoutMs と signal を渡す", async () => {
	const received: Received = {};
	const token = decoyToken();
	await fetchWith({ host: host(token), importModule: modules([], received) }).result;
	assert.equal(received.token, token);
	assert.equal(received.argumentCount, 2);
	assert.equal(received.options!.timeoutMs, 12000);
	assert.ok(received.options!.signal instanceof AbortSignal);
	assert.ok(!JSON.stringify(received.options).includes("decoyTokenValue"));
	assert.equal(received.decoded, PAYLOAD);
});
