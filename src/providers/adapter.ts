// アダプタを書くための型と部品。型は core/adapter.ts にある（collector も使うため）
import type { QuotaWindow } from "../core/model.ts";

export type { AdapterContext, AdapterResult, HostAccess, QuotaAdapter, RequestOptions, RunOptions, UnavailableReason } from "../core/adapter.ts";

export const window = (kind: QuotaWindow["kind"], scope: string | undefined, remainingPercent: number | null, resetsAt: number | null, active = true): QuotaWindow => ({ kind, scope, remainingPercent, resetsAt, active });
