import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

/** 追跡しているファイルと、まだ追跡していないが無視もしていないファイル（コミットの前に検査するため） */
function trackedFiles(): string[] {
	const output = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: ROOT, encoding: "utf8" });
	return output.split("\0").filter((name) => name !== "" && name !== "package-lock.json");
}

const contentOf = (name: string): string => {
	try {
		return readFileSync(resolve(ROOT, name), "utf8");
	} catch {
		return "";
	}
};

// 山括弧で書いた例（/home/<name>）は除く。区切りは \ と / のどちらでも探す
const HOME_PATH = /(?:\/home\/|\/Users\/|[A-Za-z]:\\+Users\\+)(?!<)[A-Za-z0-9._-]+/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
const SECRET_SHAPES: Array<[string, RegExp]> = [
	["Google の OAuth トークン", new RegExp("ya" + "29\\.[A-Za-z0-9_-]{10,}")],
	["リフレッシュトークン", new RegExp("1" + "//0[A-Za-z0-9_-]{10,}")],
	["JWT", new RegExp("ey" + "J[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.")],
	["API キー", new RegExp("AI" + "za[A-Za-z0-9_-]{20,}")],
	["OAuth のクライアントの秘密", new RegExp("GOC" + "SPX-[A-Za-z0-9_-]{10,}")],
	["sk- のキー", new RegExp("sk" + "-[A-Za-z0-9_-]{20,}")],
	["Bearer の値", new RegExp("Bea" + "rer [A-Za-z0-9._~+/-]{20,}")],
];

test("T247 追跡しているファイルは、利用者名を含むホームのパスとメールアドレスを含まない", () => {
	const found = trackedFiles().flatMap((name) => {
		const content = contentOf(name);
		return [HOME_PATH, EMAIL].map((pattern) => content.match(pattern)?.[0]).filter((match) => match !== undefined).map((match) => `${name}: ${match}`);
	});
	assert.deepEqual(found, []);
});

test("T248 追跡しているファイルは、秘密の値の形の文字列を含まない", () => {
	const found = trackedFiles().flatMap((name) => {
		const content = contentOf(name);
		return SECRET_SHAPES.filter(([, pattern]) => pattern.test(content)).map(([label]) => `${name}: ${label}`);
	});
	assert.deepEqual(found, []);
});

test("T252 LICENSE は MIT で、初期コミットから変わっていない", () => {
	const license = readFileSync(resolve(ROOT, "LICENSE"), "utf8");
	assert.match(license, /^MIT License\n/);
	assert.equal(createHash("sha256").update(license).digest("hex"), "64285328fbd05d18b23a495e3f097049c07f6a2a1ebf070279054412ab8d7225");
});
