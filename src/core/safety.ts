// エラーコードの検査と、秘密の値の伏せ字
const CODE = /^[A-Z0-9_]{2,40}$/;
const HIDDEN = "[redacted]";

/** 取得元の例外や設定から来た値を、決まった形のエラーコードに限る。形に合わなければ fallback */
export function safeCode(value: unknown, fallback: string): string {
	return typeof value === "string" && CODE.test(value) ? value : fallback;
}

// 秘密の値の形。先に Bearer を伏せ、そのあとで「名前: 値」の形を伏せる
const PATTERNS: readonly RegExp[] = [
	/\bBearer\s+[^\s"']+/gi,
	/\bya29\.[A-Za-z0-9._-]+/g,
	/(?<![A-Za-z0-9])1\/\/[A-Za-z0-9._-]+/g,
	/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g,
	/\bAIza[A-Za-z0-9_-]{20,}/g,
	/\bGOCSPX-[A-Za-z0-9_-]+/g,
	/(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}/g,
	/\b(token|key|secret|cookie|authorization|password)(\s*[:=]\s*)[^\s"',;]+/gi,
];

/** 表示の最後の防御。エラーはコードだけを持ち回る作りなので、ここに掛かるのは作りの漏れである */
export function redact(text: string): string {
	let result = text;
	for (const pattern of PATTERNS) {
		result = result.replace(pattern, (match, name?: string, separator?: string) => (typeof name === "string" && typeof separator === "string" ? `${name}${separator}${HIDDEN}` : HIDDEN));
	}
	return result;
}
