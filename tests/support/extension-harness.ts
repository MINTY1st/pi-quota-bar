// 拡張を偽の Pi で動かすための道具。ホスト・セッションの ctx・collector・時計を偽物にする
import { join, resolve } from "node:path";
import { createExtension } from "../../src/extension.ts";
import type { ExtensionOptions } from "../../src/extension.ts";
import { createCollector } from "../../src/core/collector.ts";
import type { Collector } from "../../src/core/collector.ts";
import type { Snapshot } from "../../src/core/model.ts";
import type { AdapterResult, QuotaAdapter } from "../../src/providers/adapter.ts";
import { configWith, HOME, memoryFiles, NOW, STATE } from "./fixtures.ts";

export const PI_WEB = resolve("/", "pi-web");
export const LAYOUT = join(PI_WEB, ".next", "static", "chunks", "app", "layout-abc.js");
export const CHUNK = "(self.webpackChunk_N_E=self.webpackChunk_N_E||[]).push([[7177],{}]);";

type Handler = (event: unknown, context: unknown) => unknown;

export function fakeHost() {
	const handlers = new Map<string, Handler[]>();
	const commands = new Map<string, { description: string; handler: (argumentText: string, context: unknown) => Promise<void> }>();
	return {
		handlers,
		commands,
		on: (event: string, handler: Handler) => void handlers.set(event, [...(handlers.get(event) ?? []), handler]),
		registerCommand: (name: string, options: { description: string; handler: (argumentText: string, context: unknown) => Promise<void> }) => void commands.set(name, options),
		async emit(event: string, context: unknown, payload: object = {}) {
			for (const handler of handlers.get(event) ?? []) await handler({ type: event, ...payload }, context);
		},
	};
}

export type UiEvent =
	| { method: "setStatus"; key: string; text: string | undefined }
	| { method: "setWidget"; key: string; lines: string[] | undefined };

export function fakeSession(options: { hasUI?: boolean; token?: string; providers?: string[]; failStatus?: boolean; failWidget?: boolean; withoutWidget?: boolean } = {}) {
	const statuses: Array<[string, string | undefined]> = [];
	const widgets: Array<[string, string[] | undefined]> = [];
	const events: UiEvent[] = [];
	const notices: Array<[string, string | undefined]> = [];
	const ui: {
		setStatus(key: string, text: string | undefined): void;
		setWidget?(key: string, content: string[] | undefined): void;
		notify(message: string, type?: string): void;
	} = {
		setStatus: (key: string, text: string | undefined) => {
			if (options.failStatus) throw new Error("the UI is gone");
			statuses.push([key, text]);
			events.push({ method: "setStatus", key, text });
		},
		notify: (message: string, type?: string) => void notices.push([message, type]),
	};
	if (!options.withoutWidget) {
		ui.setWidget = (key: string, content: string[] | undefined) => {
			if (options.failWidget) throw new Error("widget UI failed");
			const copy = content === undefined ? undefined : [...content];
			widgets.push([key, copy]);
			events.push({ method: "setWidget", key, lines: copy });
		};
	}
	return {
		statuses,
		widgets,
		events,
		notices,
		context: {
			hasUI: options.hasUI ?? true,
			ui,
			modelRegistry: {
				getProvider: (id: string) => ((options.providers ?? ["claude-code", "gemini-app"]).includes(id) ? { id } : undefined),
				getApiKeyForProvider: async () => options.token,
			},
		},
	};
}

export const okResult = (remainingPercent: number): AdapterResult => ({ kind: "ok", observedAt: NOW, windows: [{ kind: "5h", scope: undefined, remainingPercent, resetsAt: NOW + 3_600_000, active: true }] });

export function staticAdapter(id: string, displayName: string, results: AdapterResult[], cheap = false) {
	let calls = 0;
	const adapter: QuotaAdapter & { calls(): number } = { id, displayName, cheap, calls: () => calls, fetch: async () => results[Math.min(calls++, results.length - 1)]! };
	return adapter;
}

export interface HarnessOptions {
	config?: ReturnType<typeof configWith>;
	problems?: string[];
	piWeb?: boolean;
	adapters?: QuotaAdapter[];
	environment?: Record<string, string | undefined>;
	collector?: Collector;
}

function fakeTimers(clock: { now: number }) {
	const timers: Array<{ due: number; callback: () => void; cleared: boolean }> = [];
	return {
		timers,
		api: {
			setTimeout: (callback: () => void, delay: number) => {
				const timer = { due: clock.now + delay, callback, cleared: false };
				timers.push(timer);
				return timer;
			},
			clearTimeout: (handle: unknown) => {
				if (handle !== undefined) (handle as { cleared: boolean }).cleared = true;
			},
		},
	};
}

export function harness(overrides: HarnessOptions = {}) {
	const files = memoryFiles(overrides.piWeb ? { [join(PI_WEB, "package.json")]: JSON.stringify({ name: "@agegr/pi-web" }), [LAYOUT]: CHUNK } : {});
	const clock = { now: NOW };
	const scheduled = fakeTimers(clock);
	const config = overrides.config ?? configWith();
	const adapters = overrides.adapters ?? [staticAdapter("claude-code", "Claude", [okResult(46)], true), staticAdapter("gemini-app", "Gemini", [okResult(60)]), staticAdapter("antigravity", "Antigravity", [okResult(23)])];
	const disk = { value: { v: 1, providers: {} } as Snapshot };
	const collector =
		overrides.collector ??
		createCollector({
			adapters,
			config: () => config,
			now: () => clock.now,
			store: { read: () => disk.value, write: (snapshot) => void (disk.value = snapshot) },
			context: { environment: {}, homeDirectory: HOME, stateDirectory: STATE, readFile: () => undefined, run: async () => ({ stdout: "" }), importModule: async () => ({}), request: async () => ({ status: 200, body: "" }) },
		});
	const environment = overrides.environment ?? {};
	const options: ExtensionOptions = {
		files,
		stateDirectory: STATE,
		loadConfig: () => ({ config, problems: overrides.problems ?? [] }),
		now: () => clock.now,
		environment,
		cwd: PI_WEB,
		piWebDirectory: overrides.piWeb ? PI_WEB : join("/", "project"),
		execPath: "/usr/bin/node",
		sinkPath: "/opt/pi-quota-bar/src/providers/statusline-sink.mjs",
		names: Object.fromEntries(adapters.map((adapter) => [adapter.id, adapter.displayName])),
		collector: () => collector,
		timers: scheduled.api,
	};
	const host = fakeHost();
	createExtension(options)(host as never);
	const advance = async (milliseconds: number) => {
		clock.now += milliseconds;
		for (const timer of scheduled.timers.filter((entry) => !entry.cleared && entry.due <= clock.now)) {
			timer.cleared = true;
			timer.callback();
		}
		await settle();
	};
	return { host, files, clock, collector, adapters, environment, options, advance, disk, timers: scheduled.timers };
}

/** 取得の Promise が落ち着くまで待つ */
export async function settle(): Promise<void> {
	for (let round = 0; round < 10; round += 1) await new Promise((resolve) => setImmediate(resolve));
}

export async function command(host: ReturnType<typeof fakeHost>, argumentText: string, context: unknown): Promise<void> {
	await host.commands.get("quota")!.handler(argumentText, context);
}
