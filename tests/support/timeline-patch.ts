// pi-todo-timeline（同じ作者、MIT）の src/pi-web/patch.ts（923710c）の 23〜40 行目から、目印と 2 つの関数の式を写したもの。
// 両方の拡張が同じ layout-*.js に足したときに、互いの書き換えが落ち着くかを確かめるために使う
export const TIMELINE_START = "/* pi-todo-timeline:start */";
export const TIMELINE_END = "/* pi-todo-timeline:end */";

export function timelineWithoutBlock(current: string): string {
	const start = current.indexOf(TIMELINE_START);
	if (start < 0) return current;
	const end = current.indexOf(TIMELINE_END, start);
	const tail = end < 0 ? "" : current.slice(end + TIMELINE_END.length);
	return current.slice(0, start).replace(/\n$/, "") + tail.replace(/^\n/, "");
}

export function timelinePatchText(current: string, block: string | undefined): string | null {
	const base = timelineWithoutBlock(current);
	const next = block === undefined ? base : `${base}\n${TIMELINE_START}${block}${TIMELINE_END}\n`;
	return next === current ? null : next;
}
