import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STATE } from "./fixtures.ts";
import type { ProviderState, QuotaWindow, Snapshot } from "../../src/core/model.ts";

const fixture = new URL("../fixtures/scoped-weekly-limit.contract.json", import.meta.url);
export const contract = JSON.parse(readFileSync(fixture, "utf8"));
export const { now, valid } = contract;
export const fable = { role: "assistant", provider: "claude-code", stopReason: "stop", model: valid.responseModel };
export const response = { ...fable, diagnostics: [valid.diagnostic] };

export const saved = { ...valid.state, profile: "e3b0c44298fc1c14" };

export const estimate: QuotaWindow = { kind: "wke", remainingPercent: valid.display.remainingPercent, resetsAt: saved.limit.resetsAt * 1000, scope: undefined, active: true };
export const weekly: QuotaWindow = { kind: "wk", remainingPercent: 46, resetsAt: 4_071_513_600_000, scope: undefined, active: true };
export const names = { "claude-code": "Claude" };
export const snapshot = (windows: QuotaWindow[], overrides: Partial<ProviderState> = {}): Snapshot => ({
	v: 1,
	providers: { "claude-code": { status: "ok", fetchedAt: now, attemptAt: null, failures: 0, errorCode: null, windows, ...overrides } },
});

export const sinkPath = join(STATE, "claude-code.json");
export const scopedPath = join(STATE, "claude-code-scoped.json");
export const limits = { seven_day: { used: 54, resetsAt: 4_071_513_600 } };
export const sink = JSON.stringify({ v: 1, observedAt: now, limits });
