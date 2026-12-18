/**
 * 纯规则单测：不调模型、不花额度，`npm test` 会先跑这里再跑 smoke。
 * 覆盖：未登录判定（正反例 + 长度上限）、倍率解析、窗口/输出上限优先级。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	DEFAULT_MAX_OUTPUT,
	DEFAULT_WINDOW,
	looksLikeAuthFail,
	parseCredit,
	resolveBudget,
} from "../extensions/lib/cbc-rules.ts";

test("looksLikeAuthFail：认证失败/未登录整句判为 true", () => {
	const yes = [
		"Authentication required. Please use /login command to sign in to your account",
		"Error: Authentication required.",
		"Not logged in.",
		"Unauthorized",
		"401 Unauthorized",
		"Unauthorized.",
		"Invalid token.",
		"Token expired.",
		"Invalid authentication token",
		"Please use /login to sign in",
		"use /login",
		"run `/login`",
		"未登录",
		"请先登录",
		"登录已过期，请重新登录",
		"登录态不可用",
		"鉴权失败",
		"未登录，请运行 /login",
		"请运行 /login",
		"使用 /login 登录",
		"credentials missing",
		"credentials are invalid",
		"credentials expired",
		"凭据失效",
	];
	for (const s of yes) assert.equal(looksLikeAuthFail(s), true, `应判未登录: ${JSON.stringify(s)}`);
});

test("looksLikeAuthFail：正常正文里提到登录/401/login 不误判", () => {
	const no = [
		"ok",
		"只回 ok",
		"在 pi 里运行 /cbc login 即可登录",
		"未登录时会返回 401",
		"未登录时 cbc 会返回 401",
		"Unauthorized 表示未授权",
		"这个接口会返回 401 Unauthorized",
		"To switch accounts, run /login again",
		"如果你还未登录，请先运行 /cbc login",
		"Please run /cbc login to sign in",
		"This endpoint returns 401 Unauthorized when the token is expired",
		"Authentication required 是一个报错文案",
		"Token expired 后会自动刷新",
		"请先登录 CodeBuddy 账号后再试",
		"文档里写了 Please use /login 这句提示",
		"",
		"   ",
	];
	for (const s of no) assert.equal(looksLikeAuthFail(s), false, `不应判未登录: ${JSON.stringify(s)}`);
});

test("looksLikeAuthFail：超长文本不当系统提示（max 可放宽）", () => {
	const long = "Authentication required. " + "x".repeat(250);
	assert.equal(looksLikeAuthFail(long), false, `默认 max=200 应拒绝长度 ${long.length}`);
	assert.equal(looksLikeAuthFail(long, 400), true, "max=400 应接受");
});

test("parseCredit：数字与 \"x0.29 credits\" 字符串都认", () => {
	assert.equal(parseCredit(0.11), 0.11);
	assert.equal(parseCredit(0), 0);
	assert.equal(parseCredit("x0.29 credits"), 0.29);
	assert.equal(parseCredit("x1.62"), 1.62);
	assert.equal(parseCredit("x0.00 credits"), 0);
	assert.equal(parseCredit("x0.11"), 0.11);
	for (const bad of [undefined, null, "", NaN, "免费", "credits", {}]) {
		assert.equal(parseCredit(bad), undefined, `应解析为 undefined: ${JSON.stringify(bad)}`);
	}
});

test("resolveBudget：默认值", () => {
	const r = resolveBudget();
	assert.deepEqual(r, { window: DEFAULT_WINDOW, maxOut: DEFAULT_MAX_OUTPUT, src: "default" });
});

test("resolveBudget：只有目录时取目录值", () => {
	const r = resolveBudget({ catalog: { window: 1000000, maxOutput: 128000 } });
	assert.equal(r.window, 1000000);
	assert.equal(r.maxOut, 128000);
	assert.equal(r.src, "catalog");
});

test("resolveBudget：手工覆盖优先于目录（窗口单独覆盖、输出仍取目录）", () => {
	const r = resolveBudget({
		manual: { window: 400000 },
		catalog: { window: 1000000, maxOutput: 128000 },
	});
	assert.equal(r.window, 400000);
	assert.equal(r.maxOut, 128000);
	assert.equal(r.src, "window manual / output catalog");
});

test("resolveBudget：手工覆盖两项都写时全胜", () => {
	const r = resolveBudget({
		manual: { window: 400000, maxOutput: 32000 },
		catalog: { window: 1000000, maxOutput: 128000 },
		learned: { window: 500000, maxOutput: 48000 },
	});
	assert.equal(r.window, 400000);
	assert.equal(r.maxOut, 32000);
	assert.equal(r.src, "manual");
});

test("resolveBudget：目录缺输出上限时回落到默认 64000", () => {
	const r = resolveBudget({ catalog: { window: 1000000 } });
	assert.equal(r.window, 1000000);
	assert.equal(r.maxOut, DEFAULT_MAX_OUTPUT);
	assert.equal(r.src, "window catalog / output default");
});

test("resolveBudget：学到的值只做目录之后的兜底", () => {
	const onlyLearned = resolveBudget({ learned: { window: 200000, maxOutput: 48000 } });
	assert.equal(onlyLearned.window, 200000);
	assert.equal(onlyLearned.maxOut, 48000);
	assert.equal(onlyLearned.src, "learned");

	const mixed = resolveBudget({
		catalog: { window: 1000000 },
		learned: { window: 200000, maxOutput: 48000 },
	});
	assert.equal(mixed.window, 1000000, "目录窗口优先于学到的值");
	assert.equal(mixed.maxOut, 48000, "目录缺的输出上限用学到的值兜底");
});

test("resolveBudget：非正数/非法手工覆盖忽略", () => {
	const r = resolveBudget({
		manual: { window: 0, maxOutput: Number.NaN },
		catalog: { window: 1000000, maxOutput: 128000 },
	});
	assert.equal(r.window, 1000000);
	assert.equal(r.maxOut, 128000);
	assert.equal(r.src, "catalog");
});
