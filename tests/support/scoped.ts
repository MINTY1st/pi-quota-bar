import { readFileSync } from "node:fs";

const fixture = new URL("../fixtures/scoped-weekly-limit.contract.json", import.meta.url);
export const contract = JSON.parse(readFileSync(fixture, "utf8"));
export const { now, valid } = contract;
export const fable = { role: "assistant", provider: "claude-code", stopReason: "stop", model: valid.responseModel };
export const response = { ...fable, diagnostics: [valid.diagnostic] };

export const saved = { ...valid.state, profile: "e3b0c44298fc1c14" };
