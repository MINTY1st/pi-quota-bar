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

interface ObserverRegistration {
	target: FakeNode | undefined;
	options: { childList?: boolean; subtree?: boolean; characterData?: boolean; attributes?: boolean; attributeFilter?: string[] };
}

export type PiWebVersion = "0.20.0" | "0.22.0" | "0.22.1";

export interface PiWebShelfOptions {
	version: PiWebVersion;
	withFooter: boolean;
	propsSuffix?: string;
}

export interface PiWebShelfController {
	readonly shelf: FakeNode;
	readonly version: PiWebVersion;
	readonly hasFooter: boolean;
	readonly propsKey: string;
	setStatus(key: string, text: string | undefined): void;
	setWidget(key: string, lines: readonly string[] | undefined): void;
	toggleWidget(key: string): void;
	remove(): void;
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
	private readonly observerEntries: Array<{ callback: () => void; registrations: ObserverRegistration[] }> = [];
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
			private readonly entry: { callback: () => void; registrations: ObserverRegistration[] };
			constructor(callback: () => void) {
				dom.observers.push(callback);
				this.entry = { callback, registrations: [] };
				dom.observerEntries.push(this.entry);
			}
			observe(target?: FakeNode, options: ObserverRegistration["options"] = {}): void {
				this.entry.registrations.push({ target, options });
			}
			disconnect(): void {
				this.entry.registrations.length = 0;
			}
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

	/** MutationObserver（子要素・文字列の変更を監視するもの）に変化を知らせる */
	mutate(): void {
		for (const entry of this.observerEntries) {
			const acceptsTree = entry.registrations.length === 0 || entry.registrations.some((registration) => Boolean(registration.options.childList || registration.options.characterData));
			if (acceptsTree) entry.callback();
		}
	}

	/** 指定要素の属性変更を監視する MutationObserver だけに知らせる */
	mutateAttribute(target: FakeNode, attributeName: string): void {
		for (const entry of this.observerEntries) {
			const matches = entry.registrations.some((registration) => {
				if (!registration.options.attributes) return false;
				const filter = registration.options.attributeFilter;
				if (filter !== undefined && !filter.includes(attributeName)) return false;
				if (registration.target === target) return true;
				return Boolean(registration.options.subtree && registration.target?.contains(target));
			});
			if (matches) entry.callback();
		}
	}

	createPiWebShelf(options: PiWebShelfOptions): PiWebShelfController {
		return buildPiWebShelf(this, options);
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
	addCommandItem(label: string, commandName = "/quota"): FakeNode {
		const probe = this.addStatusItem("");
		const line = probe.parentNode!;
		probe.remove();
		const collapsed = label.trim().replace(/[\t\r\n ]+/g, " ");
		const item = line.appendChild(this.createElement("button"));
		item.className = "extension-status-item extension-status-command";
		item.setAttribute("type", "button");
		item.setAttribute("title", `${collapsed} · ${commandName}`);
		item.setAttribute("aria-label", `${collapsed} (${commandName})`);
		item.textContent = collapsed;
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

const DEFAULT_PROPS_SUFFIX: Record<PiWebVersion, string> = {
	"0.20.0": "8cd12253b448cc13",
	"0.22.0": "8cd12253b448cc13",
	"0.22.1": "592e908d1f592e43",
};

let nextShelfId = 1;

interface ShelfInternalState {
	readonly idPrefix: string;
	readonly dom: FakeDom;
	readonly shelf: FakeNode;
	readonly triggersBox: FakeNode;
	readonly panelContainer: FakeNode;
	readonly statusLine: FakeNode;
	readonly statusTextBox: FakeNode;
	footerNode: FakeNode | null;
	readonly version: PiWebVersion;
	readonly hasFooter: boolean;
	readonly propsKey: string;
	readonly statuses: Map<string, string>;
	readonly statusNodes: Map<string, FakeNode>;
	readonly widgets: Map<string, string[]>;
	readonly triggerNodes: Map<string, FakeNode>;
	readonly updatingTimers: Map<string, number>;
	openWidgetKey: string | null;
	userToggled: boolean;
}

function sameLines(left: readonly string[], right: readonly string[]): boolean {
	return left.length === right.length && left.every((line, index) => line === right[index]);
}

function syncReactShelfProps(internal: ShelfInternalState): void {
	const widgetRecords = [...internal.widgets.entries()].map(([key, lines]) => ({ key, lines: [...lines], placement: undefined }));
	const widgetChild = { props: { widgets: widgetRecords, children: { props: { className: "extension-status-line" } } } };
	const shelfProps =
		internal.version === "0.20.0"
			? { className: "extension-status-shelf", children: widgetChild }
			: { className: "extension-status-shelf", children: [widgetChild, internal.hasFooter ? { props: { className: "extension-footer" } } : null] };
	Object.defineProperty(internal.shelf, internal.propsKey, { value: shelfProps, writable: true, enumerable: true, configurable: true });
}

function syncInitialWidgetSelection(internal: ShelfInternalState): void {
	if (!internal.userToggled && internal.openWidgetKey === null) {
		for (const [key, lines] of internal.widgets) {
			if (lines.length === 2 || lines.length === 3) {
				internal.openWidgetKey = key;
				break;
			}
		}
	}
	const openLines = internal.openWidgetKey === null ? undefined : internal.widgets.get(internal.openWidgetKey);
	if (openLines !== undefined && openLines.length === 0) internal.openWidgetKey = null;
}

function triggerClass(internal: ShelfInternalState, key: string): string {
	const expanded = internal.openWidgetKey === key ? " is-expanded" : "";
	const updating = internal.updatingTimers.has(key) ? " is-updating" : "";
	return `extension-widget-trigger${expanded}${updating}`;
}

function populateTriggerButton(internal: ShelfInternalState, node: FakeNode, key: string, lineCount: number): void {
	const index = internal.triggersBox.children.length;
	node.className = triggerClass(internal, key);
	node.id = `${internal.idPrefix}-trigger-${index}`;
	node.setAttribute("aria-controls", `${internal.idPrefix}-panel-${index}`);
	node.setAttribute("type", "button");
	node.setAttribute("aria-expanded", internal.openWidgetKey === key ? "true" : "false");
	node.setAttribute("title", `${key} (${lineCount})`);
	node.setAttribute("aria-label", `${key} (${lineCount})`);
	node.childNodes = [];
	const keySpan = node.appendChild(internal.dom.createElement("span"));
	keySpan.className = "extension-widget-key";
	keySpan.textContent = key;
}

function renderShelfWidgets(internal: ShelfInternalState): void {
	syncInitialWidgetSelection(internal);
	internal.triggersBox.childNodes = [];
	for (const [key, lines] of internal.widgets) {
		const wantsButton = lines.length > 0;
		let node = internal.triggerNodes.get(key);
		if (node === undefined || (node.tagName === "BUTTON") !== wantsButton) {
			node = internal.dom.createElement(wantsButton ? "button" : "div");
			internal.triggerNodes.set(key, node);
		}
		if (wantsButton) populateTriggerButton(internal, node, key, lines.length);
		internal.triggersBox.appendChild(node);
	}
	renderOpenWidgetPanel(internal);
}

function renderOpenWidgetPanel(internal: ShelfInternalState): void {
	internal.panelContainer.childNodes = [];
	if (internal.openWidgetKey === null) return;
	const lines = internal.widgets.get(internal.openWidgetKey);
	if (!lines || lines.length === 0) return;
	const trigger = internal.triggerNodes.get(internal.openWidgetKey)!;
	const panel = internal.panelContainer.appendChild(internal.dom.createElement("section"));
	panel.className = "extension-widget-panel";
	panel.id = trigger.getAttribute("aria-controls")!;
	panel.setAttribute("aria-labelledby", trigger.id);
	const content = panel.appendChild(internal.dom.createElement("pre"));
	content.className = "extension-widget-content";
	content.textContent = lines.join("\n");
}

function renderShelfStatuses(internal: ShelfInternalState): void {
	const visibleLabels: string[] = [];
	for (const [key, node] of [...internal.statusNodes]) {
		const shown = internal.statuses.has(key) && (key.startsWith("command:/") || !internal.hasFooter);
		if (!shown) {
			node.remove();
			internal.statusNodes.delete(key);
		}
	}
	for (const [key, rawText] of internal.statuses) {
		if (key.startsWith("command:/")) {
			const commandName = key.slice("command:".length);
			const collapsed = rawText.trim().replace(/[\t\r\n ]+/g, " ");
			let button = internal.statusNodes.get(key);
			if (!button) {
				button = internal.statusTextBox.appendChild(internal.dom.createElement("button"));
				button.className = "extension-status-item extension-status-command";
				button.setAttribute("type", "button");
				internal.statusNodes.set(key, button);
			}
			button.setAttribute("title", `${collapsed} · ${commandName}`);
			button.setAttribute("aria-label", `${collapsed} (${commandName})`);
			button.textContent = collapsed;
			visibleLabels.push(collapsed);
		} else if (!internal.hasFooter) {
			let item = internal.statusNodes.get(key);
			if (!item) {
				item = internal.statusTextBox.appendChild(internal.dom.createElement("span"));
				item.className = "extension-status-item";
				item.appendChild(internal.dom.createElement("span"));
				internal.statusNodes.set(key, item);
			}
			item.children[0]!.textContent = rawText;
			visibleLabels.push(rawText);
		}
	}
	applyLineAndFooter(internal, visibleLabels);
}

function applyLineAndFooter(internal: ShelfInternalState, visibleLabels: readonly string[]): void {
	if (visibleLabels.length > 0) {
		const joined = visibleLabels.join(" · ");
		internal.statusLine.setAttribute("title", joined);
		internal.statusLine.setAttribute("aria-label", joined);
	} else {
		internal.statusLine.removeAttribute("title");
		internal.statusLine.removeAttribute("aria-label");
	}
	if (internal.hasFooter && internal.statuses.size > 0) {
		if (!internal.footerNode) {
			internal.footerNode = internal.shelf.appendChild(internal.dom.createElement("pre"));
			internal.footerNode.className = "extension-footer";
		}
		internal.footerNode.textContent = [...internal.statuses.values()].join(" · ");
	} else if (internal.footerNode) {
		internal.footerNode.remove();
		internal.footerNode = null;
	}
}

function pulseWidgetTrigger(internal: ShelfInternalState, key: string): void {
	const setTimer = internal.dom.window.setTimeout as (callback: () => void, delay: number) => number;
	const clearTimer = internal.dom.window.clearTimeout as (id: number) => void;
	const previousTimer = internal.updatingTimers.get(key);
	if (previousTimer !== undefined) clearTimer(previousTimer);
	const trigger = internal.triggerNodes.get(key);
	const hadPulse = trigger?.classList.contains("is-updating") ?? false;
	const timerId = setTimer(() => {
		internal.updatingTimers.delete(key);
		const currentTrigger = internal.triggerNodes.get(key);
		if (currentTrigger && currentTrigger.tagName === "BUTTON") {
			currentTrigger.className = triggerClass(internal, key);
			internal.dom.mutateAttribute(currentTrigger, "class");
		}
	}, 1100);
	internal.updatingTimers.set(key, timerId);
	if (trigger && trigger.tagName === "BUTTON" && !hadPulse) {
		trigger.className = triggerClass(internal, key);
		internal.dom.mutateAttribute(trigger, "class");
	}
}

function deleteShelfWidget(internal: ShelfInternalState, key: string): void {
	if (!internal.widgets.has(key)) return;
	internal.widgets.delete(key);
	internal.triggerNodes.delete(key);
	if (internal.openWidgetKey === key) internal.openWidgetKey = null;
	syncReactShelfProps(internal);
	renderShelfWidgets(internal);
	internal.dom.mutate();
}

function updateShelfWidgetInPlace(internal: ShelfInternalState, key: string, copy: readonly string[]): void {
	const trigger = internal.triggerNodes.get(key);
	if (trigger) {
		trigger.setAttribute("title", `${key} (${copy.length})`);
		trigger.setAttribute("aria-label", `${key} (${copy.length})`);
	}
	renderOpenWidgetPanel(internal);
	pulseWidgetTrigger(internal, key);
	if (internal.openWidgetKey === key) internal.dom.mutate();
}

function updateShelfWidget(internal: ShelfInternalState, key: string, lines: readonly string[] | undefined): void {
	if (lines === undefined) {
		deleteShelfWidget(internal, key);
		return;
	}
	const previous = internal.widgets.get(key);
	const copy = [...lines];
	if (previous !== undefined && sameLines(previous, copy)) return;
	const inPlace = previous !== undefined && previous.length > 0 && copy.length > 0;
	internal.widgets.set(key, copy);
	syncReactShelfProps(internal);
	if (inPlace) updateShelfWidgetInPlace(internal, key, copy);
	else {
		renderShelfWidgets(internal);
		internal.dom.mutate();
	}
}

function createShelfSkeleton(dom: FakeDom, options: PiWebShelfOptions): ShelfInternalState {
	const body = dom.document.body as FakeNode;
	const shelf = body.appendChild(dom.createElement("div"));
	shelf.className = "extension-status-shelf";
	const panelContainer = shelf.appendChild(dom.createElement("div"));
	panelContainer.className = "extension-widget-panels";
	const triggersBox = shelf.appendChild(dom.createElement("div"));
	triggersBox.className = "extension-widget-triggers";
	const statusLine = shelf.appendChild(dom.createElement("div"));
	statusLine.className = "extension-status-line";
	statusLine.setAttribute("role", "status");
	const statusTextBox = statusLine.appendChild(dom.createElement("span"));
	statusTextBox.className = "extension-status-text";
	const hasFooter = options.withFooter && options.version !== "0.20.0";
	const propsKey = `__reactProps$${options.propsSuffix ?? DEFAULT_PROPS_SUFFIX[options.version]}`;
	return {
		idPrefix: `shelf-${nextShelfId++}`, dom, shelf, triggersBox, panelContainer, statusLine, statusTextBox, footerNode: null,
		version: options.version, hasFooter, propsKey,
		statuses: new Map(), statusNodes: new Map(), widgets: new Map(), triggerNodes: new Map(), updatingTimers: new Map(),
		openWidgetKey: null, userToggled: false,
	};
}

function buildPiWebShelf(dom: FakeDom, options: PiWebShelfOptions): PiWebShelfController {
	const internal = createShelfSkeleton(dom, options);
	syncReactShelfProps(internal);
	return {
		shelf: internal.shelf,
		version: internal.version,
		hasFooter: internal.hasFooter,
		propsKey: internal.propsKey,
		setStatus(key, text) {
			if (text === undefined) internal.statuses.delete(key);
			else internal.statuses.set(key, text);
			syncReactShelfProps(internal);
			renderShelfStatuses(internal);
			dom.mutate();
		},
		setWidget(key, lines) {
			updateShelfWidget(internal, key, lines);
		},
		toggleWidget(key) {
			internal.userToggled = true;
			internal.openWidgetKey = internal.openWidgetKey === key ? null : key;
			renderShelfWidgets(internal);
			dom.mutate();
		},
		remove() {
			internal.shelf.remove();
			dom.mutate();
		},
	};
}
