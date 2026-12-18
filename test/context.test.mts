/**
 * 上下文渲染纯函数单测：不调模型、不花额度。
 * 覆盖：最后一条用户消息不重复、图片上限 4、工具调用/结果带 id 与 argumentsError、
 *       增量 chunk、schema 顶层规范化。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPrompt, renderChunk, renderMessage, sanitizeSchema, textOf } from "../extensions/lib/cbc-context.ts";

const user = (text: string, images = 0) => ({
	role: "user",
	content: [
		{ type: "text", text },
		...Array.from({ length: images }, (_, i) => ({ type: "image", mimeType: "image/png", data: `img${i}` })),
	],
});

test("buildPrompt：最后一条用户消息只在 <pi_current> 出现一次", () => {
	const body = buildPrompt([
		{ role: "system", content: "sys" },
		user("第一问"),
		{ role: "assistant", content: [{ type: "text", text: "第一答" }] },
		user("最后这一问唯一标记 XYZ"),
	]);
	const hits = body.text.split("最后这一问唯一标记 XYZ").length - 1;
	assert.equal(hits, 1, `应只出现 1 次，实际 ${hits} 次:\n${body.text}`);
	assert.match(body.text, /<pi_transcript>[\s\S]*\[User\]\n第一问[\s\S]*<\/pi_transcript>/);
	assert.match(body.text, /<pi_current>\n最后这一问唯一标记 XYZ\n<\/pi_current>/);
	assert.doesNotMatch(body.text.split("<pi_current>")[0]!, /最后这一问唯一标记 XYZ/);
});

test("buildPrompt：当前轮图片最多 4 张并标注丢弃", () => {
	const body = buildPrompt([user("看图", 6)]);
	assert.equal(body.images.length, 4);
	assert.deepEqual(body.images.map(i => i.data), ["img0", "img1", "img2", "img3"]);
	assert.match(body.text, /\[4 image\(s\) attached to this message; 2 more not duplicated\]/);
});

test("buildPrompt：最后一条是工具结果时保留用户消息与工具结果，不重复", () => {
	const body = buildPrompt([
		user("请读文件"),
		{ role: "assistant", content: [{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "a.ts" } }] },
		{
			role: "toolResult",
			toolName: "read",
			toolCallId: "call_1",
			content: [{ type: "text", text: "file body" }],
		},
	]);
	assert.match(body.text, /\[User\]\n请读文件/);
	assert.match(body.text, /\[Assistant tool call\] read #call_1 \{"path":"a.ts"\}/);
	assert.match(body.text, /\[Tool read #call_1 result\]\nfile body/);
	assert.match(body.text, /<pi_current>\n\(No new user message/);
});

test("renderMessage：toolCall 与 toolResult 带 id，argumentsError 可见", () => {
	const call = renderMessage(
		{
			role: "assistant",
			content: [{ type: "toolCall", id: "call_9", name: "bash", arguments: { cmd: "ls" }, argumentsError: "unexpected end" }],
		},
		true,
	);
	assert.match(call, /\[Assistant tool call\] bash #call_9 \{"cmd":"ls"\} \[argumentsError: unexpected end\]/);
	const res = renderMessage(
		{ role: "toolResult", toolName: "bash", toolCallId: "call_9", isError: true, content: [{ type: "text", text: "boom" }] },
		true,
	);
	assert.match(res, /\[Tool bash #call_9 result \(error\)\]\nboom/);
});

test("renderChunk：跳过 assistant，工具结果带 id，图片同限 4 张", () => {
	const chunk = renderChunk([
		{ role: "assistant", content: [{ type: "text", text: "已调用" }] },
		{
			role: "toolResult",
			toolName: "read",
			toolCallId: "call_2",
			content: [
				{ type: "text", text: "结果正文" },
				...Array.from({ length: 6 }, (_, i) => ({ type: "image", mimeType: "image/png", data: `p${i}` })),
			],
		},
	]);
	assert.equal(chunk.images.length, 4);
	assert.match(chunk.text, /\[Tool read #call_2 result\]\n结果正文/);
	assert.match(chunk.text, /\[2 more image\(s\) not duplicated\]/);
	assert.doesNotMatch(chunk.text, /已调用/);
});

test("sanitizeSchema：去顶层组合器、联合 null、保证 object", () => {
	const out = sanitizeSchema({
		$schema: "x",
		$defs: {},
		definitions: {},
		additionalProperties: false,
		oneOf: [{ type: "string" }],
		allOf: [],
		anyOf: [],
		type: ["object", "null"],
	});
	assert.equal(out.$schema, undefined);
	assert.equal(out.$defs, undefined);
	assert.equal(out.oneOf, undefined);
	assert.equal(out.allOf, undefined);
	assert.equal(out.anyOf, undefined);
	assert.equal(out.additionalProperties, undefined);
	assert.equal(out.type, "object");
	assert.deepEqual(out.properties, {});

	assert.deepEqual(sanitizeSchema({ type: ["string", "null"] }), { type: "string" });
	assert.deepEqual(sanitizeSchema({ type: ["string", "number", "null"] }), { type: ["string", "number"] });
	assert.deepEqual(sanitizeSchema({ type: "object", properties: { a: { type: "string" } } }).properties, { a: { type: "string" } });
});

test("textOf：字符串与混合块", () => {
	assert.deepEqual(textOf("abc"), { text: "abc", images: [] });
	const r = textOf([{ type: "text", text: "a" }, { type: "text", text: "b" }, { type: "image", mimeType: "image/png", data: "x" }]);
	assert.equal(r.text, "a\nb");
	assert.equal(r.images.length, 1);
});
