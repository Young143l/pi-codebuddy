/**
 * 规则层纯函数：未登录判定、倍率解析、窗口/输出上限优先级。
 * 不依赖 pi-ai / pi-coding-agent，单测可以直接导入（node --import tsx --test）。
 */

export const DEFAULT_WINDOW = 200000;
export const DEFAULT_MAX_OUTPUT = 64000;

/**
 * 认认证类失败：既可能出现在错误文本里，也可能当正常 assistant 文本回来（实测未登录时是后者：
 *  "Authentication required. Please use /login command to sign in to your account"）。
 * 正常回答也会带 login / 未登录 / 401 这些词，所以只能按「整句形态」认：
 *   - 英文：认证错误短语打头并紧跟句末标点或结束，或行首明确让去 /login
 *   - 中文：整段就是未登录/请先登录这类短指令，不认「未登录时会…」这种正文开头
 */
export const AUTH_FAIL_EN = /^(?:401\s+unauthorized\b|(?:error:?|fatal:?|提示)?\s*[`'"]?\s*(?:authentication required|not logged in|unauthorized|invalid (?:authentication )?token|token (?:expired|invalid))\s*(?:[.!！。:：;；]|$))/i;
export const AUTH_FAIL_LOGIN = /^(?:please\s+)?(?:use|run)\s+[`'"]?\/login\b|^(?:请(?:先)?)?(?:运行|执行|使用|用)?\s*\/login/i;
export const AUTH_FAIL_ZH = /^(?:未登录|请先登录|登录已过期|登录态不可用|鉴权失败)\s*[。.!！，,：:;；]?\s*(?:请(?:先)?(?:重新)?登录|请(?:运行|执行|使用|用)\s*\/?login)?\s*$/i;
export const AUTH_FAIL_CRED = /\bcredentials?(?: are)? (?:missing|invalid|expired)\b|凭据(?:缺失|失效|已过期|无效)/i;

/** 只在文本短到更像一句系统提示时才当成未登录；max 给报错文本留宽一点 */
export function looksLikeAuthFail(text: string, max = 200): boolean {
	const t = text.trim();
	if (!t || t.length > max) return false;
	return AUTH_FAIL_EN.test(t) || AUTH_FAIL_LOGIN.test(t) || AUTH_FAIL_ZH.test(t) || AUTH_FAIL_CRED.test(t);
}

/** cbc 的 credits 字段是 "x0.29 credits" 这种字符串（SDK 与 local_storage 同形），也可能是数字 */
export function parseCredit(raw?: unknown): number | undefined {
	if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
	const m = String(raw ?? "").match(/x\s*([0-9]+(?:\.[0-9]+)?)/);
	return m ? Number(m[1]) : undefined;
}

export interface BudgetValues {
	window?: number;
	maxOutput?: number;
}

export interface BudgetInputs {
	/** cbc 官方模型目录里的值 */
	catalog?: BudgetValues;
	/** settings.json 里手工写的 window / maxOutput */
	manual?: BudgetValues;
	/** 运行中从 cbc usage 学到的兜底值（settings.learned） */
	learned?: BudgetValues;
}

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * 优先级：手工覆盖 > 目录值 > 学到的值 > 默认值。
 * window 与 maxOutput 分别判；src 报两者来源（不同则都列出，doctor 里看得见）。
 */
export function resolveBudget(input: BudgetInputs = {}): { window: number; maxOut: number; src: string } {
	const pick = (field: "window" | "maxOutput"): { v?: number; src: string } => {
		const manual = input.manual?.[field];
		if (positive(manual)) return { v: manual, src: "manual" };
		const catalog = input.catalog?.[field];
		if (positive(catalog)) return { v: catalog, src: "catalog" };
		const learned = input.learned?.[field];
		if (positive(learned)) return { v: learned, src: "learned" };
		return { v: undefined, src: "default" };
	};
	const win = pick("window");
	const out = pick("maxOutput");
	return {
		window: win.v ?? DEFAULT_WINDOW,
		maxOut: out.v ?? DEFAULT_MAX_OUTPUT,
		src: win.src === out.src ? win.src : `window ${win.src} / output ${out.src}`,
	};
}
