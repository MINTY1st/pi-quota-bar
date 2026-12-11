// Claude Code の statusLine から起動される sink。標準入力の JSON から rate_limits の数値だけを状態ファイルへ写す。
// 単体で動かす（npm で入れると node_modules の下の .ts を node が実行できないため .mjs で書き、node: だけを読む）。
// 出力は TUI の終了判定を壊しうるので、どの場合も何も出力せず、終了コード 0 で終える。
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const MAX_INPUT_BYTES = 1024 * 1024;
const INPUT_TIMEOUT_MS = 5000;
const MAX_LIMITS = 16;
const LIMIT_KEY = /^[a-z0-9_]{1,40}$/;
// JSON.parse は __proto__ を自分のキーとして返すので、形に合っても捨てる
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const nonEmpty = (value) => (value === undefined || value === "" ? undefined : value);

/** core/config.ts の stateDirectory と同じ規則。sink は core を読めないので、ここに同じものを書く */
export function stateDirectoryOf(environment, home) {
	const explicit = nonEmpty(environment.PI_QUOTA_BAR_STATE_DIR);
	if (explicit !== undefined) return explicit;
	return join(nonEmpty(environment.XDG_STATE_HOME) ?? join(home, ".local", "state"), "pi-quota-bar");
}

function limitOf(value) {
	if (!isObject(value) || typeof value.used_percentage !== "number" || !Number.isFinite(value.used_percentage)) return undefined;
	const resets = value.resets_at;
	return {
		used: Math.min(100, Math.max(0, value.used_percentage)),
		resetsAt: typeof resets === "number" && Number.isFinite(resets) && resets > 0 ? Math.floor(resets) : null,
	};
}

/** rate_limits の数値だけを取り出す。1 つも取れなければ undefined */
export function extractLimits(input) {
	if (!isObject(input) || !isObject(input.rate_limits)) return undefined;
	const limits = {};
	let count = 0;
	for (const [key, value] of Object.entries(input.rate_limits)) {
		if (count >= MAX_LIMITS) break;
		const limit = LIMIT_KEY.test(key) && !FORBIDDEN_KEYS.has(key) ? limitOf(value) : undefined;
		if (limit === undefined) continue;
		limits[key] = limit;
		count += 1;
	}
	return count > 0 ? limits : undefined;
}

function writeState(directory, limits) {
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const path = join(directory, "claude-code.json");
	const temporaryPath = `${path}.${process.pid}.tmp`;
	try {
		writeFileSync(temporaryPath, `${JSON.stringify({ v: 1, observedAt: Date.now(), limits })}\n`, { mode: 0o600 });
		renameSync(temporaryPath, path);
	} finally {
		rmSync(temporaryPath, { force: true });
	}
}

function handle(text) {
	let input;
	try {
		input = JSON.parse(text);
	} catch {
		return;
	}
	const limits = extractLimits(input);
	if (limits !== undefined) writeState(stateDirectoryOf(process.env, homedir()), limits);
}

function main() {
	const chunks = [];
	let size = 0;
	const timer = setTimeout(() => process.exit(0), INPUT_TIMEOUT_MS);
	timer.unref();
	// 上限を超えた後も読み続けて捨てる。途中で閉じると、書き手（Claude Code）が EPIPE を受ける
	process.stdin.on("data", (chunk) => {
		size += chunk.length;
		if (size <= MAX_INPUT_BYTES) chunks.push(chunk);
	});
	process.stdin.on("error", () => process.exit(0));
	process.stdin.on("end", () => {
		clearTimeout(timer);
		try {
			if (size <= MAX_INPUT_BYTES) handle(Buffer.concat(chunks).toString("utf8"));
		} catch {
			// 書けない場所でも、Claude Code の表示を止めない
		}
		process.exitCode = 0;
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
