/**
 * cbc → pi 的事件翻译层。
 *
 * CLI 的 `--output-format stream-json` 行与 SDK 的消息对象是同一套形状
 * （`type:"stream_event"` 带 Anthropic 原生 event、`type:"assistant"` 带 message、
 * `type:"result"` 带 _meta），所以两条传输通道共用这一个翻译器。
 *
 * 积分按官方 stream-json-turn-usage 协议归集：
 *  - `kind:"stage"` 事件按 `(requestId, stage.id)` **覆盖**，不叠加；
 *  - `kind:"snapshot"` 与 `result._meta["codebuddy.ai/turnUsage"]` 是同一事实；
 *  - `creditStatus:"unknown"` 时 total 里根本没有 credits，不能当 0。
 */
import { appendFileSync } from "node:fs";
import { ToolCallArgumentsStream, type AssistantMessage, type AssistantMessageEventStream } from "@earendil-works/pi-ai";

export interface TurnStats {
	rows: number;
	credit: number;
	creditStatus?: string;
	calls: number;
	in: number;
	/** cbc 报的整段 prompt token（含命中部分）。口径：input_tokens 包含 cache_read，
	 *  而 pi / Anthropic 语义里 input 是**未命中**那一段，所以这里两者分开存 */
	rawIn: number;
	out: number;
	cacheRead: number;
	window?: number;
	maxOutput?: number;
	ctxWindow?: number;
	ctxUsed?: number;
	byCat?: Record<string, number>;
	modelUsed?: string;
	quota?: string;
	quotaTotal?: number;
	toolCalls: number;
}

export interface Translator {
	stats: TurnStats;
	onRow: (row: Record<string, unknown>) => void;
	/** 有 tool_use 时把 stopReason 校正成 toolUse，并把已发生的积分留下 */
	finalize: () => void;
}

export function createTranslator(output: AssistantMessage, stream: AssistantMessageEventStream, prefix: string, dumpFile?: string): Translator {
	const stats: TurnStats = { rows: 0, credit: 0, calls: 0, in: 0, rawIn: 0, out: 0, cacheRead: 0, toolCalls: 0 };
	const openBlocks = new Map<number, { contentIndex: number; args?: ToolCallArgumentsStream }>();
	const stages = new Map<string, number | undefined>();
	let creditRows = 0;
	let snapCredits: number | undefined;
	let snapCalls = 0;

	function stageSum(): number | null {
		if (!stages.size) return null;
		let total = 0;
		for (const v of stages.values()) {
			if (typeof v !== "number") return null;
			total += v;
		}
		return total;
	}

	function takeTurnUsage(meta: Record<string, unknown>) {
		const tu = meta["codebuddy.ai/turnUsage"] as
			| {
					kind?: string;
					stages?: Array<{ id?: string; source?: string; credits?: number }>;
					stage?: { id?: string; source?: string; credits?: number };
					total?: { credits?: number; creditStatus?: string };
			  }
			| undefined;
		if (!tu) return;
		if (Array.isArray(tu.stages)) {
			stages.clear();
			for (const st of tu.stages) if (st?.id) stages.set(st.id, typeof st.credits === "number" ? st.credits : undefined);
			snapCalls = tu.stages.filter(st => st?.source === "model").length;
		} else if (tu.kind === "stage" && tu.stage?.id) {
			stages.set(tu.stage.id, typeof tu.stage.credits === "number" ? tu.stage.credits : undefined);
			if (tu.stage.source === "model") snapCalls++;
		}
		if (tu.total) {
			snapCredits = typeof tu.total.credits === "number" ? tu.total.credits : undefined;
			stats.creditStatus = tu.total.creditStatus ?? (snapCredits == null ? "unknown" : stats.creditStatus);
			const u = (tu.total as { usage?: Record<string, number> }).usage;
			if (u && typeof u.input_tokens === "number") {
				stats.rawIn = u.input_tokens;
				stats.cacheRead = u.cache_read_input_tokens ?? 0;
				stats.in = Math.max(u.input_tokens - stats.cacheRead, 0);
				stats.out = u.output_tokens ?? 0;
			}
		}
		if (snapCredits != null) stats.credit = snapCredits;
		else {
			const sum = stageSum();
			if (sum != null) stats.credit = sum;
		}
	}

	function takeCtx(meta: Record<string, unknown>) {
		const cat = meta["codebuddy.ai/usageByCategory"] as Record<string, number> | undefined;
		if (cat && typeof cat === "object") {
			stats.byCat = {
				sys: Number(cat.systemPrompt) || 0,
				conv: Number(cat.conversation) || 0,
				tools: Number(cat.tools) || 0,
				skills: Number(cat.skills) || 0,
				mcp: Number(cat.mcp) || 0,
			};
		}
		const used = meta["codebuddy.ai/contextUsed"];
		if (typeof used === "number") stats.ctxUsed = used;
		const cw = meta["codebuddy.ai/contextWindow"];
		if (typeof cw === "number") stats.ctxWindow = cw;
	}

	function takeQuota(text: string) {
		const m = text.match(/used\s+[\d,.]+\s*\/\s*([\d,.]+)\s+credits/i);
		if (m) stats.quotaTotal = Number(m[1].replace(/,/g, ""));
		stats.quota = text.slice(0, 300);
	}

	function mapStop(reason?: string) {
		switch (reason) {
			case "max_tokens":
				return "length" as const;
			case "tool_use":
				return "toolUse" as const;
			default:
				return "stop" as const;
		}
	}

	function onEvent(event: Record<string, unknown>) {
		if (event.type === "content_block_start") {
			const cb = (event.content_block ?? {}) as Record<string, unknown>;
			if (cb.type === "text") {
				// 上游 StreamEventConverter 收到 finish_reason 会先 stop 掉文本块并把 textBlockStarted 置 false，
				// 同一尾块的 output_text_delta 晚一步到，用同一个 index 又发一次 content_block_start。
				// 接回上一个文本块，否则 pi 会按两个块渲染，行中间多出一个换行。
				const last = output.content[output.content.length - 1];
				if (last?.type === "text") {
					openBlocks.set(event.index as number, { contentIndex: output.content.length - 1 });
					return;
				}
				output.content.push({ type: "text", text: "" });
				openBlocks.set(event.index as number, { contentIndex: output.content.length - 1 });
				stream.push({ type: "text_start", contentIndex: output.content.length - 1, partial: output });
			} else if (cb.type === "thinking") {
				const last = output.content[output.content.length - 1];
				if (last?.type === "thinking") {
					openBlocks.set(event.index as number, { contentIndex: output.content.length - 1 });
					return;
				}
				output.content.push({ type: "thinking", thinking: "", thinkingSignature: "" });
				openBlocks.set(event.index as number, { contentIndex: output.content.length - 1 });
				stream.push({ type: "thinking_start", contentIndex: output.content.length - 1, partial: output });
			} else if (cb.type === "tool_use") {
				const raw = String(cb.name ?? "");
				output.content.push({
					type: "toolCall",
					id: String(cb.id ?? `cbc-${stats.toolCalls}`),
					name: raw.startsWith(prefix) ? raw.slice(prefix.length) : raw,
					arguments: {},
				});
				openBlocks.set(event.index as number, { contentIndex: output.content.length - 1, args: new ToolCallArgumentsStream() });
				stats.toolCalls++;
				stream.push({ type: "toolcall_start", contentIndex: output.content.length - 1, partial: output });
			}
			return;
		}
		if (event.type === "content_block_delta") {
			const delta = (event.delta ?? {}) as Record<string, unknown>;
			const open = openBlocks.get(event.index as number);
			if (!open) return;
			const block = output.content[open.contentIndex];
			if (!block) return;
			if (delta.type === "text_delta" && block.type === "text") {
				const s = String(delta.text ?? "");
				block.text += s;
				stream.push({ type: "text_delta", contentIndex: open.contentIndex, delta: s, partial: output });
			} else if (delta.type === "thinking_delta" && block.type === "thinking") {
				const s = String(delta.thinking ?? "");
				block.thinking += s;
				stream.push({ type: "thinking_delta", contentIndex: open.contentIndex, delta: s, partial: output });
			} else if (delta.type === "input_json_delta" && block.type === "toolCall" && open.args) {
				const s = String(delta.partial_json ?? "");
				block.arguments = open.args.append(s);
				stream.push({ type: "toolcall_delta", contentIndex: open.contentIndex, delta: s, partial: output });
			} else if (delta.type === "signature_delta" && block.type === "thinking") {
				block.thinkingSignature = (block.thinkingSignature ?? "") + String((delta as { signature?: string }).signature ?? "");
			}
			return;
		}
		if (event.type === "content_block_stop") {
			const open = openBlocks.get(event.index as number);
			if (!open) return;
			openBlocks.delete(event.index as number);
			const block = output.content[open.contentIndex];
			if (!block) return;
			if (block.type === "text") stream.push({ type: "text_end", contentIndex: open.contentIndex, content: block.text, partial: output });
			else if (block.type === "thinking") stream.push({ type: "thinking_end", contentIndex: open.contentIndex, content: block.thinking, partial: output });
			else if (block.type === "toolCall" && open.args) {
				Object.assign(block, open.args.finish());
				stream.push({ type: "toolcall_end", contentIndex: open.contentIndex, toolCall: block, partial: output });
			}
			return;
		}
		if (event.type === "message_delta") {
			const d = (event.delta ?? {}) as { stop_reason?: string };
			const usage = event.usage as Record<string, number> | undefined;
			output.stopReason = mapStop(d?.stop_reason);
			if (usage) {
				// cbc 的 input_tokens 含已缓存部分，而 Anthropic 语义里 input 是未命中的；
				// 不减掉会让 pi 的 promptTokens 翻倍（cache-stats.js 算 input+cacheRead），
				// 命中率看着只剩一半，上下文占用也会虚高一倍
				const cacheRead = usage.cache_read_input_tokens ?? 0;
				output.usage.input = Math.max((usage.input_tokens ?? 0) - cacheRead, 0);
				output.usage.output = usage.output_tokens ?? 0;
				output.usage.cacheRead = cacheRead;
				output.usage.cacheWrite = usage.cache_creation_input_tokens ?? 0;
				output.usage.totalTokens = output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
			}
			return;
		}
		if (event.type === "content_block_start" || event.type === "message_start" || event.type === "message_stop") return;
	}

	function onRow(row: Record<string, unknown>) {
		stats.rows++;
		// PI_CBC_DEBUG=1 时把 cbc 递回来的原始行全落盘，排「为什么没输出」这类事全靠它
		if (dumpFile) {
			try {
				appendFileSync(dumpFile, JSON.stringify(row) + "\n");
			} catch {
				/* 落盘失败不影响本轮 */
			}
		}
		const meta = (row._meta ?? {}) as Record<string, unknown>;
		if (Object.keys(meta).length) {
			takeTurnUsage(meta);
			takeCtx(meta);
		}
		const pd = row.providerData as { rawUsage?: { credit?: number } } | undefined;
		if (typeof pd?.rawUsage?.credit === "number" && row.type !== "assistant") stats.credit += pd.rawUsage.credit;

		if (row.type === "system") return;

		if (row.type === "assistant") {
			const raw = (row.providerData as { rawUsage?: { credit?: number } } | undefined)?.rawUsage;
			if (typeof raw?.credit === "number") creditRows += raw.credit;
			const usage = (row as { message?: { usage?: Record<string, number> } }).message?.usage;
			if (usage && typeof usage.input_tokens === "number" && !meta["codebuddy.ai/turnUsage"]) {
				// 有 turnUsage 时以它为本轮口径，别把会话累计加进来
				const cacheRead = usage.cache_read_input_tokens ?? 0;
				stats.rawIn += usage.input_tokens;
				stats.cacheRead += cacheRead;
				stats.in += Math.max(usage.input_tokens - cacheRead, 0);
				stats.out += usage.output_tokens ?? 0;
				stats.calls++;
			}
			// SDK/CLI 的 assistant 行也带 content 块；stream_event 已处理过就跳过
			const blocks = (row as { message?: { content?: Array<Record<string, unknown>> } }).message?.content;
			if (blocks && !openBlocks.size && !stats.toolCalls && output.content.length === 0) {
				// 整块递回来（没有增量 stream_event）时，光发 start/stop 会留下一个空 text 块——正文全丢。
				// 必须再补一条完整内容的 delta。
				blocks.forEach((b, i) => {
					onEvent({ type: "content_block_start", index: i, content_block: b });
					if (b.type === "text" && b.text) onEvent({ type: "content_block_delta", index: i, delta: { type: "text_delta", text: String(b.text) } });
					else if (b.type === "thinking" && b.thinking) onEvent({ type: "content_block_delta", index: i, delta: { type: "thinking_delta", thinking: String(b.thinking) } });
					else if (b.type === "tool_use") onEvent({ type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input ?? {}) } });
					onEvent({ type: "content_block_stop", index: i });
				});
			}
			return;
		}

		if (row.type === "result") {
			const cost = meta["codebuddy.ai/sessionCost"] as { total?: { credits?: number } } | undefined;
			if (snapCredits == null && stageSum() == null && cost?.total?.credits != null) stats.credit = Math.max(stats.credit, cost.total.credits, creditRows);
			if (snapCalls) stats.calls = snapCalls;
			const mu = row.modelUsage as Record<string, { contextWindow?: number; maxOutputTokens?: number }> | undefined;
			const used = Object.keys(mu ?? {})[0];
			if (used) {
				stats.modelUsed = used;
				stats.window = mu?.[used]?.contextWindow;
				stats.maxOutput = mu?.[used]?.maxOutputTokens;
			}
			const quota = meta["codebuddy.ai/quotaExceed"];
			if (quota) takeQuota(typeof quota === "string" ? quota : JSON.stringify(quota));
			if (row.is_error) {
				const text = typeof row.result === "string" ? row.result : JSON.stringify(row).slice(0, 400);
				if (/credit|quota|额度|14012|14022/i.test(text)) takeQuota(text);
			}
			if (typeof row.stop_reason === "string") output.stopReason = mapStop(row.stop_reason);
			return;
		}

		if (row.type === "stream_event") {
			onEvent((row.event ?? {}) as Record<string, unknown>);
			return;
		}
	}

	// 上游断流、超时、被中断时，块可能等不到 content_block_stop。不补闭合就是一个不平衡的事件流，
	// 工具参数还会停在半截 JSON（到 pi 侧变成静默丢参数）。按 index 升序补发 end 事件。
	function flushOpenBlocks() {
		if (!openBlocks.size) return;
		for (const [index, open] of [...openBlocks.entries()].sort((a, b) => a[0] - b[0])) {
			openBlocks.delete(index);
			const block = output.content[open.contentIndex];
			if (!block) continue;
			if (block.type === "text") stream.push({ type: "text_end", contentIndex: open.contentIndex, content: block.text, partial: output });
			else if (block.type === "thinking") stream.push({ type: "thinking_end", contentIndex: open.contentIndex, content: block.thinking, partial: output });
			else if (block.type === "toolCall" && open.args) {
				const done = open.args.finish();
				// finish() 对半截 JSON 返回空 arguments + argumentsError。那种时候保住 append() 已解析出的
				// 部分参数，别把能用的值清成 {}；pi 的契约只要求 toolcall_end 时 arguments 是有效对象。
				if (done.arguments && Object.keys(done.arguments).length) Object.assign(block, done);
				else if (done.argumentsError) block.argumentsError = done.argumentsError;
				stream.push({ type: "toolcall_end", contentIndex: open.contentIndex, toolCall: block, partial: output });
			}
		}
	}

	function mergeAdjacent() {
		// 兜底：不管哪条路径喂进来，相邻同型块都合成一块（pi 按块渲染，拆开就会出现换行）
		const merged: typeof output.content = [];
		for (const b of output.content) {
			const last = merged[merged.length - 1];
			if (b.type === "text" && last?.type === "text") last.text += b.text;
			else if (b.type === "thinking" && last?.type === "thinking") last.thinking += b.thinking;
			else merged.push(b);
		}
		if (merged.length !== output.content.length) output.content.splice(0, output.content.length, ...merged);
	}

	function finalize() {
		flushOpenBlocks();
		mergeAdjacent();
		if (stats.toolCalls > 0) output.stopReason = "toolUse"; // cbc 网关会把带 tool_use 的轮回成 end_turn
		if (output.stopReason === "pending") output.stopReason = "stop";
		if (stats.credit === 0) {
			const sum = stageSum();
			if (sum != null) stats.credit = sum;
			else if (creditRows > 0) stats.credit = creditRows;
		}
		if (stats.credit > 0 && !stats.creditStatus) stats.creditStatus = "known";
	}

	return { stats, onRow, finalize };
}
