// 取得の予定。Pi Web は 1 つのプロセスで複数のセッションを動かすので、collector はプロセスに 1 つとし、同じ取得を重ねない
import type { QuotaConfig } from "./config.ts";
import { normalizeWindows } from "./model.ts";
import type { ProviderState, Snapshot } from "./model.ts";
import { safeCode } from "./safety.ts";
import type { AdapterContext, AdapterResult, HostAccess, QuotaAdapter, UnavailableReason } from "./adapter.ts";

export interface Collector {
	snapshot(): Snapshot;
	/** 表示から外したプロバイダと理由（/quota 用） */
	unavailable(): ReadonlyMap<string, UnavailableReason>;
	subscribe(listener: (snapshot: Snapshot) => void): () => void;
	setHost(host: HostAccess | undefined): void;
	refresh(options?: { force?: boolean }): Promise<void>;
}

export interface Timers {
	setInterval(callback: () => void, milliseconds: number): unknown;
	clearInterval(handle: unknown): void;
}

export interface CollectorOptions {
	adapters: readonly QuotaAdapter[];
	config(): QuotaConfig;
	now(): number;
	store: { read(): Snapshot; write(snapshot: Snapshot): void };
	/** アダプタに渡す依存のうち、確認のたびに決まるもの（now・config・host・signal）を除いたもの */
	context: Omit<AdapterContext, "now" | "config" | "host" | "signal">;
	timers?: Timers;
}

const CHECK_INTERVAL_MS = 30_000;
const FORCE_MIN_GAP_MS = 10_000;
const MAX_BACKOFF_SEC = 1800;
const FETCH_DEADLINE_MS = 120_000;

const stampOf = (state: ProviderState | undefined): number => Math.max(state?.fetchedAt ?? 0, state?.attemptAt ?? 0);

function intervalSec(state: ProviderState | undefined, config: QuotaConfig): number {
	const failures = state?.failures ?? 0;
	return failures === 0 ? config.refreshIntervalSec : Math.min(config.refreshIntervalSec * 2 ** failures, MAX_BACKOFF_SEC);
}

/** 結果を前の状態に重ねる。undefined はスナップショットから除くこと */
function applyResult(previous: ProviderState | undefined, result: AdapterResult, now: number): ProviderState | undefined | "keep" {
	const attemptAt = previous?.attemptAt ?? null;
	switch (result.kind) {
		case "ok":
			return { status: "ok", fetchedAt: result.observedAt, attemptAt, failures: 0, errorCode: null, windows: normalizeWindows(result.windows) };
		case "pending":
			return { status: "pending", fetchedAt: null, attemptAt, failures: 0, errorCode: null, windows: [] };
		case "unavailable":
			// host の無い CLI からの取得では、Pi の中で取った値を残す
			return result.reason === "NEEDS_HOST" ? "keep" : undefined;
		default:
			return { status: "error", fetchedAt: previous?.fetchedAt ?? null, attemptAt: now, failures: (previous?.failures ?? 0) + 1, errorCode: safeCode(result.code, "UNKNOWN"), windows: previous?.windows ?? [] };
	}
}

async function fetchSafely(adapter: QuotaAdapter, context: AdapterContext): Promise<AdapterResult> {
	try {
		return await adapter.fetch(context);
	} catch {
		return { kind: "error", code: "ADAPTER_FAILED" };
	}
}

class QuotaCollector implements Collector {
	private current: Snapshot;
	private readonly reasons = new Map<string, UnavailableReason>();
	private readonly listeners = new Set<(snapshot: Snapshot) => void>();
	private readonly inFlight = new Map<string, Promise<void>>();
	private readonly lastAttempt = new Map<string, number>();
	private host: HostAccess | undefined;
	private timer: unknown;
	private readonly options: CollectorOptions;

	constructor(options: CollectorOptions) {
		this.options = options;
		this.current = { v: 1, providers: {} };
		this.adopt(this.readStore());
	}

	snapshot(): Snapshot {
		return this.current;
	}

	unavailable(): ReadonlyMap<string, UnavailableReason> {
		return this.reasons;
	}

	setHost(host: HostAccess | undefined): void {
		this.host = host;
	}

	subscribe(listener: (snapshot: Snapshot) => void): () => void {
		this.listeners.add(listener);
		if (this.listeners.size === 1 && this.timer === undefined) this.startTimer();
		return () => {
			if (!this.listeners.delete(listener) || this.listeners.size > 0) return;
			this.options.timers?.clearInterval(this.timer);
			this.timer = undefined;
		};
	}

	async refresh(options: { force?: boolean } = {}): Promise<void> {
		const config = this.options.config();
		this.adopt(this.readStore());
		const tasks: Array<Promise<void>> = [];
		for (const id of config.providers) {
			const adapter = this.options.adapters.find((candidate) => candidate.id === id);
			const running = this.inFlight.get(id);
			if (running !== undefined) tasks.push(running);
			else if (adapter !== undefined && this.isDue(adapter, config, options.force === true)) tasks.push(this.start(adapter, config));
		}
		await Promise.all(tasks);
	}

	private startTimer(): void {
		const handle = this.options.timers?.setInterval(() => void this.refresh(), CHECK_INTERVAL_MS);
		(handle as { unref?: () => void } | undefined)?.unref?.();
		this.timer = handle;
	}

	private readStore(): Snapshot {
		try {
			return this.options.store.read();
		} catch {
			return { v: 1, providers: {} };
		}
	}

	/** ほかのプロセスが、こちらより後に取った値を採る */
	private adopt(disk: Snapshot): void {
		const providers = { ...this.current.providers };
		for (const [id, state] of Object.entries(disk.providers)) {
			if (stampOf(state) > stampOf(providers[id])) providers[id] = state;
		}
		this.current = { v: 1, providers };
	}

	private isDue(adapter: QuotaAdapter, config: QuotaConfig, force: boolean): boolean {
		if (adapter.cheap) return true;
		const now = this.options.now();
		const last = this.lastAttempt.get(adapter.id) ?? 0;
		if (force) return now - last >= FORCE_MIN_GAP_MS;
		const state = this.current.providers[adapter.id];
		return now - Math.max(stampOf(state), last) >= intervalSec(state, config) * 1000;
	}

	private start(adapter: QuotaAdapter, config: QuotaConfig): Promise<void> {
		const now = this.options.now();
		this.lastAttempt.set(adapter.id, now);
		const context: AdapterContext = { ...this.options.context, now: this.options.now, config, host: this.host, signal: AbortSignal.timeout(FETCH_DEADLINE_MS) };
		const task = fetchSafely(adapter, context)
			.then((result) => this.record(adapter.id, result, config))
			.finally(() => this.inFlight.delete(adapter.id));
		this.inFlight.set(adapter.id, task);
		return task;
	}

	private record(id: string, result: AdapterResult, config: QuotaConfig): void {
		const next = applyResult(this.current.providers[id], result, this.options.now());
		if (result.kind === "unavailable") this.reasons.set(id, result.reason);
		else this.reasons.delete(id);
		if (next === "keep") return;
		const providers: Record<string, ProviderState> = {};
		for (const key of config.providers) {
			const state = key === id ? next : this.current.providers[key];
			if (state !== undefined) providers[key] = state;
		}
		this.publish({ v: 1, providers });
	}

	private publish(snapshot: Snapshot): void {
		if (JSON.stringify(snapshot) === JSON.stringify(this.current)) return;
		this.current = snapshot;
		try {
			this.options.store.write(snapshot);
		} catch {
			// 書けなくても、メモリの値で表示を続ける
		}
		for (const listener of [...this.listeners]) listener(snapshot);
	}
}

export function createCollector(options: CollectorOptions): Collector {
	return new QuotaCollector(options);
}

const SHARED = Symbol.for("pi-quota-bar.collector");

/** プロセスに 1 つの collector。拡張が読み直されても（/reload）同じものを使う */
export function sharedCollector(create: () => Collector): Collector {
	const holder = globalThis as { [SHARED]?: Collector };
	holder[SHARED] ??= create();
	return holder[SHARED];
}
