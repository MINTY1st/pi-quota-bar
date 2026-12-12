import { test } from "node:test";
import assert from "node:assert/strict";
import { KNOWN_PROVIDERS } from "../src/core/config.ts";
import { ADAPTERS, displayNames } from "../src/providers/registry.ts";
import { SETTINGS } from "../src/pi-web/bar.ts";

test("T104 T139 T300 アダプタの表は設定の知っている id と同じ並びで、それぞれにアイコンがある", () => {
	assert.deepEqual(ADAPTERS.map((adapter) => adapter.id), [...KNOWN_PROVIDERS]);
	assert.deepEqual(displayNames(), { "claude-code": "Claude", "gemini-app": "Gemini", antigravity: "Antigravity", "openai-codex": "OpenAI" });
	for (const adapter of ADAPTERS) {
		assert.ok(SETTINGS.icons[adapter.id], adapter.id);
		assert.match(adapter.id, /^[a-z][a-z0-9-]{1,23}$/);
		assert.match(adapter.displayName, /^[A-Za-z0-9._/-]{1,24}$/);
	}
});
