import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { DEFAULT_CONFIG } from "../src/core/config.ts";

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const headings = [...README.matchAll(/^## (.+)$/gm)].map((match) => match[1]!.trim());

const section = (name: string): string => {
	const start = README.indexOf(`\n## ${name}\n`);
	assert.ok(start >= 0, name);
	const next = README.indexOf("\n## ", start + 4);
	return README.slice(start, next < 0 ? undefined : next);
};

test("T249 README は英語で、決めた見出しを持つ", () => {
	for (const name of ["Install", "Providers", "Pi Web", "Configuration", "Privacy and security", "Limitations", "Trademarks", "Development", "License"]) assert.ok(headings.includes(name), name);
	const japanese = README.match(/[\u3040-\u30ff\u4e00-\u9fff]/g) ?? [];
	assert.ok(japanese.length < 40, `日本語の文字が ${japanese.length} 文字ある（ja の表示例だけを許す）`);
});

test("T250 Trademarks の節は、提携・承認の関係が無いことと、アイコンがロゴでないことを述べる", () => {
	const text = section("Trademarks");
	assert.match(text, /not affiliated with/i);
	assert.match(text, /endorsed/i);
	assert.match(text, /icons? .*(are|is) (original|not .*logo)/i);
	assert.match(text, /not (the )?(logos|trademarks)/i);
});

function flatten(value: Record<string, unknown>, prefix = ""): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(value).flatMap(([key, inner]) => {
			const path = `${prefix}${key}`;
			const nested = typeof inner === "object" && inner !== null && !Array.isArray(inner);
			return nested ? Object.entries(flatten(inner as Record<string, unknown>, `${path}.`)) : [[path, inner]];
		}),
	);
}

test("T251 README の設定の表のキーと既定値は、core/config.ts の既定値と一致する", () => {
	const rows = [...section("Configuration").matchAll(/^\| `([A-Za-z.]+)` \| (?:[^|\\]|\\\|)+ \| `([^`]+)` \|/gm)].map((match) => [match[1]!, JSON.parse(match[2]!)] as const);
	assert.deepEqual(Object.fromEntries(rows), flatten(DEFAULT_CONFIG as unknown as Record<string, unknown>));
});

test("T272 README のスクリーンショットは docs/ にあり、npm でも表示されるよう main の raw の絶対 URL で参照する", () => {
	const sources = [...README.matchAll(/<img src="([^"]+)"/g)].map((match) => match[1]!);
	assert.ok(sources.length >= 2, "スクリーンショットが 2 枚以上ある");
	const prefix = "https://raw.githubusercontent.com/MINTY1st/pi-quota-bar/main/";
	for (const src of sources) {
		assert.ok(src.startsWith(prefix), src);
		assert.match(src, /^[^?#]+\/docs\/[a-z0-9-]+\.png$/, src);
		assert.ok(existsSync(new URL(`../${src.slice(prefix.length)}`, import.meta.url)), src);
	}
	const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
	assert.ok(sources.includes(manifest.pi.image), "pi.image は README の 1 枚を指す");
});

function assertReadmePiWebAndPrivacy(): void {
	const piWeb = section("Pi Web");
	const configSection = section("Configuration");
	const privacy = section("Privacy and security");
	const limitations = section("Limitations");

	assert.match(piWeb, /immutable/i);
	assert.match(piWeb, /service worker|sw\.js/i);
	assert.match(piWeb, /only the rings.*`Quota details` button.*open table/i);
	assert.match(piWeb, /unpatched.*cannot draw rings.*summary.*`Quota details`/i);
	assert.match(piWeb, /older script.*0\.2\.1.*rings.*`Quota details`/i);
	assert.match(piWeb, /table.*stays open.*reload/i);
	assert.doesNotMatch(README, /button remains available while the rings are shown/i);
	assert.match(piWeb, /Ctrl\+Shift\+R/);
	assert.match(piWeb, /on disk/i);
	assert.match(piWeb, /getExtensionStatuses\(\)/);
	assert.match(piWeb, /does not need to skip|no need to (?:skip|filter|exclude)|without (?:skipping|filtering|excluding)/i);
	assert.doesNotMatch(README, /have it skip the `command:\/quota` key|prints the raw `qb1|raw status text \(`qb1/i);
	assert.match(`${piWeb}\n${configSection}`, /statusText`? (?:is )?`?false`?/i);

	assert.match(privacy, /Never read:.*cookies, browser storage/i);
	assert.match(privacy, /__reactProps\$/);
	assert.match(privacy, /Quota details/);
	assert.match(privacy, /Fiber/);
	assert.match(privacy, /one attribute.*data-pi-quota-bar-hidden/i);
	assert.match(privacy, /never clicks.*selection/i);
	assert.match(limitations, /without.*:has\(\).*border/i);

	assert.match(limitations, /__reactProps\$/);
	assert.match(limitations, /0\.20\.0.*0\.22\.0.*0\.22\.1/s);
	assert.match(limitations, /Quota details/);
}

test("T316 T381 T382 README はリングのみの表示、旧タブ・復帰・再読込・非公開仕様・読取範囲・全件フッターを説明し、版も一致する", () => {
	assertReadmePiWebAndPrivacy();

	const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
	const lockfile = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
	assert.equal(manifest.version, "0.2.2");
	assert.equal(lockfile.version, "0.2.2");
	assert.equal(lockfile.packages[""].version, "0.2.2");

	const changelogUrl = new URL("../CHANGELOG.md", import.meta.url);
	assert.equal(existsSync(changelogUrl), true, "CHANGELOG.md が存在する");
	const changelog = readFileSync(changelogUrl, "utf8");
	assert.match(changelog, /^## 0\.2\.2$/m);
	assert.match(changelog, /^## \[?0\.2\.1\]?\b/m);
	assert.match(changelog, /command:\/quota/);
	assert.match(changelog, /Quota details/);
	assert.match(changelog, /__reactProps\$/);
	const japaneseInChangelog = changelog.match(/[\u3040-\u30ff\u4e00-\u9fff]/g) ?? [];
	assert.ok(japaneseInChangelog.length < 20);
});

test("T360 README は推定の根拠・限界・期限、読む診断と控え、statusLine との違いを説明する", () => {
	const header = "### Fable weekly limit (estimate)";
	const providers = section("Providers");
	assert.ok(providers.includes(header));
	const estimate = providers.slice(providers.indexOf(header));
	for (const term of ["Fable week (estimate)", "Fable週（推定）", "pi-claude-code-tui", "7d_oi", "2.1.337", "staleAfterSec", "snapshot.json"]) {
		assert.ok(estimate.includes(term), term);
	}
	assert.match(estimate, /one (?:comparison|observation)/i);
	assert.match(estimate, /not independent/i);
	assert.match(estimate, /may change/i);
	assert.match(estimate, /twice .*staleAfterSec/i);
	assert.match(estimate, /show` without `--refresh/i);
	assert.match(estimate, /(?:not|never).*ring.*summary/i);
	assert.match(section("Privacy and security"), /turn_end.*claude-code\.scoped-weekly-limit/);
	assert.match(section("Privacy and security"), /claude-code-scoped\.json.*7d_oi.*hash/);
	assert.match(section("Limitations"), /statusLine.*does not.*per-model/i);
	assert.ok((README.match(/[\u3040-\u30ff\u4e00-\u9fff]/g) ?? []).length < 40);
});

test("T361 T383 CHANGELOG の先頭とパッケージの版は 0.2.2 で、リングのみの表示は 0.2.2、推定は 0.2.1 に記載する", () => {
	const changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
	assert.doesNotMatch(changelog, /^## Unreleased\b/m);
	const sections = changelog.split(/^## /m).slice(1);
	const first = sections[0];
	assert.match(first, /^0\.2\.2\n/);
	assert.equal(first.match(/^- /gm)?.length, 1);
	assert.match(first, /hide.*Quota details.*rings/i);
	assert.doesNotMatch(first, /Fable week \(estimate\)/);

	const previous = sections.find((entry) => /^0\.2\.1\n/.test(entry));
	assert.ok(previous);
	assert.equal(previous.match(/^- /gm)?.length, 5);
	assert.match(previous, /Fable week \(estimate\)/);
	for (const file of ["package.json", "package-lock.json"]) {
		const manifest = JSON.parse(readFileSync(new URL("../" + file, import.meta.url), "utf8"));
		assert.equal(manifest.version, "0.2.2");
	}
});
