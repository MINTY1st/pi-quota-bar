// 組み込みのアダプタの表。取得元を足すときは、ここと pi-web/bar.ts の SETTINGS.icons に足す
import type { QuotaAdapter } from "./adapter.ts";
import { antigravityAdapter } from "./antigravity.ts";
import { claudeCodeAdapter } from "./claude-code.ts";
import { geminiAppAdapter } from "./gemini-app.ts";
import { openAiCodexAdapter } from "./openai-codex.ts";

export const ADAPTERS: readonly QuotaAdapter[] = [claudeCodeAdapter, geminiAppAdapter, antigravityAdapter, openAiCodexAdapter];

export function displayNames(adapters: readonly QuotaAdapter[] = ADAPTERS): Record<string, string> {
	return Object.fromEntries(adapters.map((adapter) => [adapter.id, adapter.displayName]));
}
