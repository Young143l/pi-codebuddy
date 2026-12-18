/**
 * pi transcript → cbc 纯文本渲染（纯函数，不依赖 pi-ai / pi-coding-agent）。
 * 覆盖：最后一条用户消息去重、工具调用/结果带 id、argumentsError、增量 chunk、图片上限 4。
 */

export interface TextBlock {
	type: "text";
	text: string;
}
export interface ImageBlock {
	type: "image";
	mimeType: string;
	data: string;
}
export interface ToolCallBlock {
	type: "toolCall";
	id?: string;
	name?: string;
	arguments?: unknown;
	argumentsError?: unknown;
}
export type ContentBlock = TextBlock | ImageBlock | ToolCallBlock | ({ type: string } & Record<string, unknown>);
export type MessageLike = { role: string } & Record<string, unknown>;

export function textOf(content: string | ContentBlock[] | undefined): { text: string; images: ImageBlock[] } {
	if (typeof content === "string") return { text: content, images: [] };
	const parts: string[] = [];
	const images: ImageBlock[] = [];
	for (const b of content ?? []) {
		if (b?.type === "text") parts.push(String((b as TextBlock).text ?? ""));
		else if (b?.type === "image") images.push(b as ImageBlock);
	}
	return { text: parts.join("\n"), images };
}

function callId(v: unknown): string {
	const s = typeof v === "string" ? v.trim() : "";
	return s ? ` #${s}` : "";
}

export function renderMessage(m: MessageLike, dropImages: boolean): string {
	if (m.role === "user") {
		const { text, images } = textOf(m.content as string | ContentBlock[]);
		const note = images.length ? `\n[${images.length} image(s) attached this turn]` : "";
		return `[User]\n${text}${note}`;
	}
	if (m.role === "assistant") {
		const blocks = (m.content ?? []) as ContentBlock[];
		const out: string[] = [];
		for (const b of blocks) {
			if (b.type === "text" && (b as TextBlock).text) out.push(`[Assistant]\n${(b as TextBlock).text}`);
			else if (b.type === "toolCall") {
				const t = b as ToolCallBlock;
				const err = t.argumentsError !== undefined ? ` [argumentsError: ${String(t.argumentsError)}]` : "";
				out.push(`[Assistant tool call] ${String(t.name ?? "?")}${callId(t.id)} ${JSON.stringify(t.arguments ?? {})}${err}`);
			}
		}
		return out.join("\n");
	}
	if (m.role === "toolResult") {
		const { text, images } = textOf(m.content as string | ContentBlock[]);
		const head = `[Tool ${String(m.toolName ?? "?")}${callId(m.toolCallId)} result${m.isError ? " (error)" : ""}]`;
		const note = images.length && dropImages ? `\n[Images not re-attached; call the tool again if needed]` : "";
		return `${head}\n${text}${note}`;
	}
	return "";
}

export const DEFAULT_CURRENT_TEXT = "(No new user message this turn: continue per pi rules; emit tool_use if a tool is needed, otherwise answer.)";

export function buildPrompt(messages: MessageLike[]): { text: string; images: ImageBlock[] } {
	let lastUser = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i]!.role === "user") {
			lastUser = i;
			break;
		}
	}
	// 当前轮的图要真发出去：尾部 = 最后一条用户消息本身，或它之后新产生的工具结果
	const tailStart = lastUser === messages.length - 1 ? lastUser : Math.max(lastUser + 1, 0);
	const images: ImageBlock[] = [];
	for (let i = tailStart; i < messages.length; i++) {
		const m = messages[i]!;
		if (m.role === "user" || m.role === "toolResult") images.push(...textOf(m.content as string | ContentBlock[]).images);
	}
	const capped = images.slice(0, 4);
	const dropped = images.length - capped.length;

	const history: string[] = [];
	for (let i = 0; i < tailStart; i++) {
		const s = renderMessage(messages[i]!, true);
		if (s) history.push(s);
	}
	// 尾部消息也渲染成文字，只是其中的图交给附件；最后一条用户消息只出现在 <pi_current>，不重复渲染
	for (let i = tailStart; i < messages.length; i++) {
		if (lastUser === messages.length - 1 && i === lastUser) continue;
		const s = renderMessage(messages[i]!, false);
		if (s) history.push(s);
	}

	let currentText = DEFAULT_CURRENT_TEXT;
	if (lastUser === messages.length - 1) {
		currentText = textOf(messages[lastUser]!.content as string | ContentBlock[]).text;
	}
	const attach = capped.length ? `\n[${capped.length} image(s) attached to this message${dropped > 0 ? `; ${dropped} more not duplicated` : ""}]` : "";
	const head = history.length ? `<pi_transcript>\n${history.join("\n\n")}\n</pi_transcript>\n\n` : "";
	return { text: `${head}<pi_current>\n${currentText}${attach}\n</pi_current>`, images: capped };
}

/** 非重建轮只递增量：pi 新增的消息（工具结果 / 新的用户消息）；图片同样最多 4 张 */
export function renderChunk(msgs: MessageLike[]): { text: string; images: ImageBlock[] } {
	const parts: string[] = [];
	const allImages: ImageBlock[] = [];
	for (const m of msgs) {
		if (m.role === "assistant") {
			// 这条 assistant 是 cbc 自己刚发的，它已经知道了，不用重递
			continue;
		}
		const { text, images: im } = textOf(m.content as string | ContentBlock[]);
		if (m.role === "toolResult") {
			parts.push(`[Tool ${String(m.toolName ?? "?")}${callId(m.toolCallId)} result${m.isError ? " (error)" : ""}]\n${text}`);
			allImages.push(...im);
		} else if (m.role === "user") {
			parts.push(`[User]\n${text}`);
			allImages.push(...im);
		}
	}
	const images = allImages.slice(0, 4);
	const dropped = allImages.length - images.length;
	let body = parts.join("\n\n") || "(continue this turn)";
	if (dropped > 0) body += `\n[${dropped} more image(s) not duplicated]`;
	return { text: `<pi_host>\n${body}\n</pi_host>\nContinue per pi rules: emit tool_use if needed, otherwise answer.`, images };
}

/** pi 的 schema 是 TypeBox 对象；MCP/CLI 要 object 形，顶层组合器与联合 null 会拒 */
export function sanitizeSchema(raw: unknown): Record<string, unknown> {
	const out: Record<string, unknown> = { ...((raw ?? {}) as Record<string, unknown>) };
	delete out.$schema;
	delete out.definitions;
	delete out.$defs;
	delete out.additionalProperties;
	delete out.oneOf;
	delete out.allOf;
	delete out.anyOf;
	if (Array.isArray(out.type)) {
		const rest = (out.type as unknown[]).filter(v => v !== "null");
		if (rest.length === 1) out.type = rest[0];
		else if (rest.length === 0) delete out.type;
		else out.type = rest;
	}
	if (out.type === undefined) out.type = "object";
	if (out.type === "object" && (!out.properties || typeof out.properties !== "object")) out.properties = {};
	return out;
}
