// Pi Web の折りたたみウィジェットに送る、人が読める残量の内訳表
import type { QuotaConfig } from "../core/config.ts";
import { normalizeScope } from "../core/model.ts";
import type { Snapshot } from "../core/model.ts";
import { redact, safeCode } from "../core/safety.ts";
import { formatUtcSec, SETTINGS, tableOf, visibleWindows } from "../pi-web/bar.ts";
import type { BarProvider, BarWindow, Lang } from "../pi-web/bar.ts";
import { summaryLine } from "./summary.ts";
import { toBarModel } from "./wire.ts";

export interface DetailsOutput {
	key: string;
	summary: string;
	lines: string[];
}

type TableVocabulary = ReturnType<typeof tableOf>;

const REGISTERED_NAMES = new Map<string, string>(SETTINGS.table.providers);

// 正規化後も / と . は残るため、取得元がファイルの場所を枠名に入れると表にそのまま出る。
// 先頭の /（~/ は -/ になる）、隠しフォルダの /.、2 つ以上の / と、/ を含み英字の拡張子で終わるファイル名
// （dir/name.ext）をパスとみなす。「Claude/GPT」や数字だけの版（Claude/GPT-6.2）は残す
const PATH_LIKE = /^[.~-]*\/|\/\.|\/.*\/|\/.*\.[A-Za-z][A-Za-z0-9]*$/;

function tableScope(value: string | undefined): string | undefined {
	const scope = normalizeScope(value);
	return scope === undefined || PATH_LIKE.test(scope) ? undefined : scope;
}

export function detailsWidgetKey(locale: Lang): string {
	return tableOf(locale).key;
}

function formatProviderLine(provider: BarProvider, words: TableVocabulary): string {
	const checkedUtc = provider.fetchedAtSec === null ? undefined : formatUtcSec(provider.fetchedAtSec);
	const checked = checkedUtc === undefined ? words.notChecked : `${words.checkedPrefix}${checkedUtc}${words.checkedSuffix}`;
	const parts = [provider.name, checked];
	if (provider.status === "pending") parts.push(words.pending);
	if (provider.status === "error") parts.push(`${words.failedPrefix}${safeCode(provider.errorCode, "UNKNOWN")}${words.failedSuffix}`);
	return parts.join(" · ");
}

function formatWindowLine(window: BarWindow, words: TableVocabulary): string {
	const kindLabel = words.kinds[window.kind] ?? words.kinds.x!;
	const scope = tableScope(window.scope);
	const limitCell = window.kind === "wke" ? words.estimate : scope === undefined ? kindLabel : `${kindLabel} [${scope}]`;
	const leftCell = window.percent === null ? "—" : `${window.percent}%`;
	const resetUtc = window.resetSec === null ? undefined : formatUtcSec(window.resetSec);
	return `  ${limitCell} | ${leftCell} | ${resetUtc ?? "—"}`;
}

function isSupportedProviders(providers: readonly BarProvider[]): boolean {
	if (providers.length === 0 || providers.length > SETTINGS.table.maxProviders) return false;
	const seen = new Set<string>();
	for (const provider of providers) {
		if (seen.has(provider.id) || REGISTERED_NAMES.get(provider.id) !== provider.name) return false;
		if (provider.windows.length > SETTINGS.maxItems) return false;
		seen.add(provider.id);
	}
	return true;
}

export function buildDetailsTable(snapshot: Snapshot, config: QuotaConfig, names: Record<string, string>, now: number): DetailsOutput | undefined {
	const summary = summaryLine(snapshot, config, names, now);
	if (summary === undefined) return undefined;
	const model = toBarModel(snapshot, config, names);
	if (!isSupportedProviders(model.providers)) return undefined;
	if (model.staleSec < SETTINGS.table.minStaleSec || model.staleSec > SETTINGS.table.maxStaleSec) return undefined;
	const words = tableOf(model.lang);
	const ringLine = `${words.ringPrefix}${words.rings[model.ring]} · ${words.fadePrefix}${model.staleSec}${words.fadeSuffix}`;
	const body = model.providers.flatMap((provider) => [formatProviderLine(provider, words), ...visibleWindows(provider, model.staleSec, now).map((window) => formatWindowLine(window, words))]);
	const lines = [summary, ringLine, words.columns, ...body].map((line) => redact(line));
	return { key: words.key, summary: redact(summary), lines };
}
