// Pi のうち、この拡張が使う部分の型
export interface HostContext {
	hasUI: boolean;
	ui: {
		setStatus(key: string, text: string | undefined): void;
		setWidget?(key: string, content: string[] | undefined): void;
		notify(message: string, type?: "info" | "warning" | "error"): void;
	};
	modelRegistry?: {
		getProvider?(id: string): unknown;
		getApiKeyForProvider?(id: string): Promise<string | undefined>;
	};
}

export type HostEvent = "session_start" | "turn_end" | "session_shutdown";

export interface QuotaHost {
	on(event: HostEvent, handler: (event: unknown, context: HostContext) => unknown): void;
	registerCommand(name: string, options: { description: string; handler: (argumentText: string, context: HostContext) => Promise<void> }): void;
}
