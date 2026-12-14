// テストと検証 CLI で使う、小さな偽の DOM。bar.ts のスクリプトが使う範囲だけを持つ
// （要素の木、innerHTML の読み書き、簡単なセレクター、document のイベント、偽の時計とタイマー、MutationObserver）

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
const decode = (text: string): string => text.replace(/&(amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity);
const encode = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export interface FakeEvent {
	type: string;
	target: FakeNode | null;
	relatedTarget: FakeNode | null;
	defaultPrevented: boolean;
	propagationStopped: boolean;
	preventDefault(): void;
	stopPropagation(): void;
}

type Listener = (event: FakeEvent) => void;

interface Compound {
	tag?: string;
	id?: string;
	classes: string[];
	attributes: Array<{ name: string; value?: string }>;
}

function parseCompound(text: string): Compound {
	const compound: Compound = { classes: [], attributes: [] };
	const pattern = /^[a-zA-Z][\w-]*|#[\w-]+|\.[\w-]+|\[([\w-]+)(?:="([^"]*)")?\]/g;
	for (const match of text.matchAll(pattern)) {
		const token = match[0];
		if (token.startsWith("#")) compound.id = token.slice(1);
		else if (token.startsWith(".")) compound.classes.push(token.slice(1));
		else if (token.startsWith("[")) compound.attributes.push({ name: match[1]!, value: match[2] });
		else compound.tag = token.toLowerCase();
	}
	return compound;
}

function matchesCompound(node: FakeNode, compound: Compound): boolean {
	if (compound.tag !== undefined && node.tagName.toLowerCase() !== compound.tag) return false;
	if (compound.id !== undefined && node.getAttribute("id") !== compound.id) return false;
	if (!compound.classes.every((name) => node.classList.contains(name))) return false;
	return compound.attributes.every((attribute) => node.hasAttribute(attribute.name) && (attribute.value === undefined || node.getAttribute(attribute.name) === attribute.value));
}

/** 子孫の結合子（空白）だけを扱う */
function matchesSelector(node: FakeNode, selector: string): boolean {
	const parts = selector.trim().split(/\s+/).map(parseCompound);
	if (!matchesCompound(node, parts[parts.length - 1]!)) return false;
	let ancestor = node.parentNode;
	for (let index = parts.length - 2; index >= 0; index -= 1) {
		while (ancestor !== null && !matchesCompound(ancestor, parts[index]!)) ancestor = ancestor.parentNode;
		if (ancestor === null) return false;
		ancestor = ancestor.parentNode;
	}
	return true;
}

export class FakeNode {
	readonly tagName: string;
	readonly attributes = new Map<string, string>();
	childNodes: FakeNode[] = [];
	parentNode: FakeNode | null = null;
	text = "";
	readonly style: Record<string, string> = {};
	innerHTMLWrites = 0;
	rect = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
	readonly owner: FakeDom;

	constructor(owner: FakeDom, tagName: string) {
		this.owner = owner;
		this.tagName = tagName.toUpperCase();
	}

	get isText(): boolean {
		return this.tagName === "#TEXT";
	}

	get children(): FakeNode[] {
		return this.childNodes.filter((child) => !child.isText);
	}

	get id(): string {
		return this.getAttribute("id") ?? "";
	}

	set id(value: string) {
		this.setAttribute("id", value);
	}

	get className(): string {
		return this.getAttribute("class") ?? "";
	}

	set className(value: string) {
		this.setAttribute("class", value);
	}

	get classList() {
		return { contains: (name: string) => this.className.split(/\s+/).includes(name) };
	}

	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}

	setAttribute(name: string, value: string): void {
		this.attributes.set(name, String(value));
	}

	removeAttribute(name: string): void {
		this.attributes.delete(name);
	}

	hasAttribute(name: string): boolean {
		return this.attributes.has(name);
	}

	appendChild(child: FakeNode): FakeNode {
		child.remove();
		child.parentNode = this;
		this.childNodes.push(child);
		return child;
	}

	/** 自分のすぐ後ろに node を入れる（Element.after の 1 引数の形） */
	after(node: FakeNode): void {
		const parent = this.parentNode;
		if (parent === null) return;
		node.remove();
		node.parentNode = parent;
		parent.childNodes.splice(parent.childNodes.indexOf(this) + 1, 0, node);
	}

	get nextElementSibling(): FakeNode | null {
		const siblings = this.parentNode?.children ?? [];
		return siblings[siblings.indexOf(this) + 1] ?? null;
	}

	get previousElementSibling(): FakeNode | null {
		const siblings = this.parentNode?.children ?? [];
		return siblings[siblings.indexOf(this) - 1] ?? null;
	}

	remove(): void {
		if (this.parentNode === null) return;
		this.parentNode.childNodes = this.parentNode.childNodes.filter((child) => child !== this);
		this.parentNode = null;
	}

	contains(node: FakeNode | null): boolean {
		for (let current = node; current !== null; current = current.parentNode) if (current === this) return true;
		return false;
	}

	get textContent(): string {
		return this.isText ? this.text : this.childNodes.map((child) => child.textContent).join("");
	}

	set textContent(value: string) {
		this.childNodes = [];
		if (value !== "") this.appendChild(this.owner.createTextNode(value));
	}

	get innerHTML(): string {
		return this.childNodes.map((child) => child.outerHTML).join("");
	}

	set innerHTML(html: string) {
		this.innerHTMLWrites += 1;
		this.owner.htmlLog.push(html);
		this.childNodes = [];
		parseInto(this, html);
	}

	get outerHTML(): string {
		if (this.isText) return encode(this.text);
		const tag = this.tagName.toLowerCase();
		const attributes = [...this.attributes].map(([name, value]) => ` ${name}="${value.replace(/"/g, "&quot;")}"`).join("");
		return `<${tag}${attributes}>${this.innerHTML}</${tag}>`;
	}

	querySelectorAll(selector: string): FakeNode[] {
		const found: FakeNode[] = [];
		const visit = (node: FakeNode): void => {
			for (const child of node.children) {
				if (matchesSelector(child, selector)) found.push(child);
				visit(child);
			}
		};
		visit(this);
		return found;
	}

	querySelector(selector: string): FakeNode | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}

	closest(selector: string): FakeNode | null {
		for (let current: FakeNode | null = this; current !== null; current = current.parentNode) {
			if (!current.isText && current.tagName !== "#DOCUMENT" && matchesSelector(current, selector)) return current;
		}
		return null;
	}

	getBoundingClientRect() {
		return this.rect;
	}
}

const TOKEN = /<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;

function parseInto(root: FakeNode, html: string): void {
	const stack = [root];
	for (const match of html.matchAll(TOKEN)) {
		const current = stack[stack.length - 1]!;
		if (match[1] !== undefined) {
			if (stack.length > 1) stack.pop();
		} else if (match[2] !== undefined) {
			const element = current.appendChild(root.owner.createElement(match[2]));
			for (const attribute of (match[3] ?? "").matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) element.setAttribute(attribute[1]!, decode(attribute[2] ?? ""));
			if (match[4] !== "/") stack.push(element);
		} else {
			current.appendChild(root.owner.createTextNode(decode(match[5] ?? "")));
		}
	}
}

interface Timer {
	id: number;
	due: number;
	every: number | undefined;
	callback: () => void;
}

export class FakeDom {
	now: number;
	readonly htmlLog: string[] = [];
	readonly warnings: unknown[][] = [];
	readonly events: FakeEvent[] = [];
	readonly observers: Array<() => void> = [];
	private readonly listeners = new Map<string, Listener[]>();
	private timers: Timer[] = [];
	private nextTimer = 1;
	readonly document: FakeNode & Record<string, unknown>;
	readonly window: Record<string, unknown>;

	constructor(now: number) {
		this.now = now;
		this.document = this.buildDocument();
		this.window = this.buildWindow();
	}

	createElement(tag: string): FakeNode {
		return new FakeNode(this, tag);
	}

	createTextNode(text: string): FakeNode {
		const node = new FakeNode(this, "#text");
		node.text = text;
		return node;
	}

	private buildDocument(): FakeNode & Record<string, unknown> {
		const documentNode = new FakeNode(this, "#document") as FakeNode & Record<string, unknown>;
		const html = documentNode.appendChild(this.createElement("html"));
		const head = html.appendChild(this.createElement("head"));
		const body = html.appendChild(this.createElement("body"));
		Object.assign(documentNode, {
			head,
			body,
			documentElement: html,
			createElement: (tag: string) => this.createElement(tag),
			getElementById: (id: string) => documentNode.querySelector(`#${id}`),
			addEventListener: (type: string, listener: Listener) => this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]),
		});
		return documentNode;
	}

	private buildWindow(): Record<string, unknown> {
		const dom = this;
		class Observer {
			constructor(callback: () => void) {
				dom.observers.push(callback);
			}
			observe(): void {}
			disconnect(): void {}
		}
		return {
			document: this.document,
			innerWidth: 1280,
			innerHeight: 800,
			Date: { now: () => this.now },
			console: { warn: (...values: unknown[]) => void this.warnings.push(values) },
			setTimeout: (callback: () => void, delay: number) => this.schedule(callback, delay, undefined),
			setInterval: (callback: () => void, delay: number) => this.schedule(callback, delay, delay),
			clearTimeout: (id: number) => this.cancel(id),
			clearInterval: (id: number) => this.cancel(id),
			MutationObserver: Observer,
		};
	}

	private schedule(callback: () => void, delay: number, every: number | undefined): number {
		const id = this.nextTimer++;
		this.timers.push({ id, due: this.now + Math.max(0, delay || 0), every, callback });
		return id;
	}

	private cancel(id: number): void {
		this.timers = this.timers.filter((timer) => timer.id !== id);
	}

	/** 時計を進め、その間に来るタイマーを順に動かす */
	advance(milliseconds: number): void {
		const end = this.now + milliseconds;
		for (;;) {
			const next = this.timers.filter((timer) => timer.due <= end).sort((left, right) => left.due - right.due)[0];
			if (next === undefined) break;
			this.now = next.due;
			if (next.every === undefined) this.cancel(next.id);
			else next.due += next.every;
			next.callback();
		}
		this.now = end;
	}

	/** MutationObserver に変化を知らせる */
	mutate(): void {
		for (const callback of this.observers) callback();
	}

	dispatch(type: string, target: FakeNode | null, relatedTarget: FakeNode | null = null): FakeEvent {
		const event: FakeEvent = {
			type,
			target,
			relatedTarget,
			defaultPrevented: false,
			propagationStopped: false,
			preventDefault: () => void (event.defaultPrevented = true),
			stopPropagation: () => void (event.propagationStopped = true),
		};
		this.events.push(event);
		for (const listener of this.listeners.get(type) ?? []) listener(event);
		return event;
	}

	listenerTypes(): string[] {
		return [...this.listeners.keys()].sort();
	}

	/** Pi Web の下端の棚を作り、ステータスの項目を返す。text は React が描く span の中身 */
	addStatusItem(text: string): FakeNode {
		const body = this.document.body as FakeNode;
		let line = body.querySelector(".extension-status-text");
		if (line === null) {
			const shelf = body.appendChild(this.createElement("div"));
			shelf.className = "extension-status-shelf";
			const trigger = shelf.appendChild(this.createElement("button"));
			trigger.className = "extension-widget-trigger";
			trigger.textContent = "timeline";
			const status = shelf.appendChild(this.createElement("div"));
			status.className = "extension-status-line";
			line = status.appendChild(this.createElement("span"));
			line.className = "extension-status-text";
		}
		const item = line.appendChild(this.createElement("span"));
		item.className = "extension-status-item";
		item.appendChild(this.createElement("span")).textContent = text;
		return item;
	}

	/**
	 * キーが command:/… のステータス（Pi Web 0.20 以降）。React はボタンを描き、ラベルを文字のノードとして直に入れる。
	 * カスタムフッター（setFooter）があると Pi Web 0.22 以降はこれだけを描く
	 */
	addCommandItem(label: string): FakeNode {
		const probe = this.addStatusItem("");
		const line = probe.parentNode!;
		probe.remove();
		const item = line.appendChild(this.createElement("button"));
		item.className = "extension-status-item extension-status-command";
		item.setAttribute("type", "button");
		item.textContent = label;
		return item;
	}

	/** Pi Web のステータスの Map を棚のボタン・status 行属性・全件カスタムフッターへそのまま描く */
	renderStatusShelf(statuses: ReadonlyMap<string, string>, options: { withFooter?: boolean } = {}): FakeNode {
		const withFooter = options.withFooter ?? true;
		const body = this.document.body as FakeNode;
		let shelf = body.querySelector(".extension-status-shelf");
		if (shelf === null) {
			shelf = body.appendChild(this.createElement("div"));
			shelf.className = "extension-status-shelf";
		}
		shelf.childNodes = [];
		const statusLine = shelf.appendChild(this.createElement("div"));
		statusLine.className = "extension-status-line";
		statusLine.setAttribute("role", "status");
		const textContainer = statusLine.appendChild(this.createElement("span"));
		textContainer.className = "extension-status-text";
		const visibleLabels = populateStatusItems(this, textContainer, statuses, withFooter);
		if (visibleLabels.length > 0) {
			const joined = visibleLabels.join(" · ");
			statusLine.setAttribute("title", joined);
			statusLine.setAttribute("aria-label", joined);
		}
		if (withFooter && statuses.size > 0) {
			const footer = shelf.appendChild(this.createElement("pre"));
			footer.className = "extension-footer";
			footer.textContent = [...statuses.values()].join(" · ");
		}
		return shelf;
	}
}

function populateStatusItems(dom: FakeDom, container: FakeNode, statuses: ReadonlyMap<string, string>, withFooter: boolean): string[] {
	const visibleLabels: string[] = [];
	for (const [key, rawText] of statuses) {
		if (key.startsWith("command:/")) {
			const commandName = key.slice("command:".length);
			const collapsed = rawText.trim().replace(/[\t\r\n ]+/g, " ");
			const button = container.appendChild(dom.createElement("button"));
			button.className = "extension-status-item extension-status-command";
			button.setAttribute("type", "button");
			button.setAttribute("title", `${collapsed} · ${commandName}`);
			button.setAttribute("aria-label", `${collapsed} (${commandName})`);
			button.textContent = collapsed;
			visibleLabels.push(collapsed);
		} else if (!withFooter) {
			const item = container.appendChild(dom.createElement("span"));
			item.className = "extension-status-item";
			item.appendChild(dom.createElement("span")).textContent = rawText;
			visibleLabels.push(rawText);
		}
	}
	return visibleLabels;
}
