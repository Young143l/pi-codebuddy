/**
 * 独立网页账号：OAuth 登录、余额/今日用量查询、手动签到。
 * 令牌由调用方存到 ~/.cache/pi-cbc/web-auth.json（0600），本模块不打印任何令牌。
 * 只做用户主动触发的一次请求：不轮询余额、不自动签到、401 即停不重试风暴。
 */
import { spawn } from "node:child_process";

export const PLUGIN_BASE = "https://copilot.tencent.com/v2/plugin";
export const DEFAULT_BILLING_HOST = "https://www.workbuddy.cn";
const APP_VERSION = "2.184.0";
const BROWSER_UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36";
const PLUGIN_IDENTITY = {
	"user-agent": `CLI/${APP_VERSION} CodeBuddy/${APP_VERSION}`,
	"x-product": "SaaS",
	"x-ide-type": "CLI",
	"x-ide-name": "CodeBuddy",
	"x-ide-version": APP_VERSION,
};
const NO_ACCOUNT_HEADERS = {
	"X-No-Authorization": "true",
	"X-No-User-Id": "true",
	"X-No-Enterprise-Id": "true",
	"X-No-Department-Info": "true",
};
const NO_ID_HEADERS = {
	"X-No-User-Id": "true",
	"X-No-Enterprise-Id": "true",
	"X-No-Department-Info": "true",
};
const ENTERPRISE_EDITIONS = new Set(["ultimate", "exclusive"]);

export interface WebAuth {
	accessToken: string;
	refreshToken: string;
	expiresAt?: number;
	refreshExpiresAt?: number;
	domain?: string;
	userId?: string;
	enterpriseId?: string;
	userName?: string;
	planName?: string;
	type?: string;
	updatedAt?: number;
}

export interface CreditSegment {
	remaining: number;
	total: number;
	expiresAt: number | null;
	source: string;
	packageCode: string;
}

export interface BalanceResult {
	credits: number | null;
	unlimited: boolean;
	total: number | null;
	count: number;
	segments: CreditSegment[];
	todayRequests: number | null;
	todayCredits: number | null;
	errors: string[];
}

export interface CheckinResult {
	ok: boolean;
	already: boolean;
	unsupported: boolean;
	reward: number | null;
	code: number | null;
	message: string;
}

export interface BillingOpts {
	fetchImpl?: typeof fetch;
	signal?: AbortSignal;
	timeoutMs?: number;
	now?: number;
}

// ---------------------------------------------------------------- 纯解析函数（可单测）

export function normalizeHost(value: unknown): string {
	if (typeof value !== "string" || !value.trim()) return DEFAULT_BILLING_HOST;
	try {
		const candidate = new URL(value.includes("://") ? value : `https://${value}`);
		if (candidate.protocol !== "https:") return DEFAULT_BILLING_HOST;
		const host = candidate.hostname.toLowerCase();
		if (!["codebuddy.cn", "www.codebuddy.cn", "workbuddy.cn", "www.workbuddy.cn"].includes(host)) {
			return DEFAULT_BILLING_HOST;
		}
		return candidate.origin;
	} catch {
		return DEFAULT_BILLING_HOST;
	}
}

export function billingHost(auth: { domain?: string } | null | undefined): string {
	return normalizeHost(auth?.domain);
}

function pad2(v: number): string {
	return String(v).padStart(2, "0");
}

export function formatLocalDateTime(date: Date): string {
	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

export function buildCreditResourceBody(now = new Date()): Record<string, unknown> {
	const end = new Date(now.getTime());
	end.setFullYear(end.getFullYear() + 101);
	return {
		PageNumber: 1,
		PageSize: 100,
		ProductCode: "p_tcaca",
		Status: [0, 3],
		PackageEndTimeRangeBegin: formatLocalDateTime(now),
		PackageEndTimeRangeEnd: formatLocalDateTime(end),
	};
}

function firstNumber(value: Record<string, unknown> | undefined, fields: string[]): number | null {
	for (const field of fields) {
		const raw = value?.[field];
		if (raw === undefined || raw === null || raw === "") continue;
		const n = Number(raw);
		if (Number.isFinite(n)) return n;
	}
	return null;
}

export function parseTimestamp(value: unknown): number | null {
	if (value === undefined || value === null || value === "") return null;
	if (typeof value === "number" || /^\d+(?:\.\d+)?$/.test(String(value).trim())) {
		const n = Number(value);
		if (!Number.isFinite(n) || n <= 0) return null;
		return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
	}
	const text = String(value).trim().replace(/^(\d{4}-\d\d-\d\d)\s+/, "$1T");
	const parsed = Date.parse(
		/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(text)
			? `${text}+08:00`
			: /^\d{4}-\d\d-\d\d$/.test(text)
				? `${text}T00:00:00+08:00`
				: text,
	);
	return Number.isFinite(parsed) ? parsed : null;
}

const REMAINING_FIELDS = [
	"SlicePeriodCapacityRemainPrecise",
	"SlicePeriodCapacityRemain",
	"CycleCapacityRemainPrecise",
	"CycleCapacityRemain",
	"CapacityRemainPrecise",
	"CapacityRemain",
	"RemainPrecise",
	"Remain",
	"Remaining",
	"Balance",
];
const TOTAL_FIELDS = [
	"SlicePeriodCapacitySizePrecise",
	"SlicePeriodCapacitySize",
	"CycleCapacitySizePrecise",
	"CycleCapacitySize",
	"CycleCapacityPrecise",
	"CycleCapacity",
	"CapacityPrecise",
	"Capacity",
	"TotalCapacityPrecise",
	"TotalCapacity",
	"PackageCapacity",
	"Quota",
	"Amount",
];
const EXPIRY_FIELDS = [
	"DeductionEndTime",
	"ExpiredTime",
	"SlicePeriodEndTime",
	"PackageEndTime",
	"EndTime",
	"CycleEndTime",
	"ExpireTime",
	"ExpirationTime",
	"ValidEndTime",
	"ValidPeriodEndTime",
	"EndAt",
	"ExpireAt",
];
const LABEL_FIELDS = ["PackageName", "PackageTypeName", "AccountName", "ProductName", "Name", "RuleName", "Description"];

function firstText(value: Record<string, unknown> | undefined, fields: string[]): string {
	for (const field of fields) {
		const v = value?.[field];
		if (typeof v === "string" && v.trim()) return v.trim();
	}
	return "";
}

export function extractAccounts(payload: unknown): Record<string, unknown>[] {
	const p = (payload ?? {}) as Record<string, any>;
	const candidates = [
		p?.data?.Response?.Data?.Accounts,
		p?.data?.data?.Response?.Data?.Accounts,
		p?.data?.accounts,
		p?.data?.data?.accounts,
		p?.Response?.Data?.Accounts,
		p?.data?.Packages,
	];
	return (candidates.find(Array.isArray) as Record<string, unknown>[] | undefined) ?? [];
}

export function extractCreditSegments(accounts: Record<string, unknown>[], source = "Credits"): CreditSegment[] {
	const out: CreditSegment[] = [];
	for (const account of accounts) {
		const details = Array.isArray(account?.SlicePeriodUsageDetails) && account.SlicePeriodUsageDetails.length
			? (account.SlicePeriodUsageDetails as Record<string, unknown>[]).map(d => ({ ...account, ...d }))
			: [account];
		for (const item of details) {
			const remaining = firstNumber(item, REMAINING_FIELDS);
			if (remaining === null || remaining <= 0) continue;
			const total = firstNumber(item, TOTAL_FIELDS);
			out.push({
				remaining: Number(remaining.toFixed(2)),
				total: Number((total === null ? remaining : Math.max(total, remaining)).toFixed(2)),
				expiresAt: (EXPIRY_FIELDS.map(f => parseTimestamp(item[f])).find(v => v !== null) ?? null) as number | null,
				source: firstText(item, LABEL_FIELDS) || source,
				packageCode: item?.PackageCode ? String(item.PackageCode) : "",
			});
		}
	}
	return out;
}

export function mergeSegments(segments: CreditSegment[]): CreditSegment[] {
	const merged = new Map<string, CreditSegment>();
	for (const seg of segments) {
		if (!seg || Number(seg.remaining) <= 0) continue;
		const key = `${seg.packageCode || seg.source || "Credits"}|${seg.expiresAt ?? "unknown"}`;
		const prev = merged.get(key);
		if (prev) {
			prev.remaining += Number(seg.remaining) || 0;
			prev.total += Number(seg.total || seg.remaining) || 0;
		} else {
			merged.set(key, {
				remaining: Number(seg.remaining) || 0,
				total: Number(seg.total || seg.remaining) || 0,
				expiresAt: seg.expiresAt ?? null,
				source: String(seg.source || "Credits"),
				packageCode: String(seg.packageCode || ""),
			});
		}
	}
	return [...merged.values()].sort((a, b) => {
		if (a.expiresAt === null && b.expiresAt !== null) return 1;
		if (a.expiresAt !== null && b.expiresAt === null) return -1;
		return (a.expiresAt ?? 0) - (b.expiresAt ?? 0) || b.remaining - a.remaining;
	});
}

export function parsePersonalCredits(payload: unknown): {
	credits: number;
	count: number;
	segments: CreditSegment[];
} {
	const accounts = extractAccounts(payload);
	let credits = 0;
	for (const account of accounts) {
		const remaining = firstNumber(account, [
			"CycleCapacityRemainPrecise",
			"CycleCapacityRemain",
			"CapacityRemainPrecise",
			"CapacityRemain",
		]);
		if (remaining !== null) credits += remaining;
	}
	return {
		credits: Number(credits.toFixed(2)),
		count: accounts.length,
		segments: mergeSegments(extractCreditSegments(accounts)),
	};
}

export function parseEnterpriseUsage(payload: unknown): {
	unlimited: boolean;
	credits: number | null;
	total: number | null;
	segments: CreditSegment[];
} | null {
	const p = (payload ?? {}) as Record<string, any>;
	const candidates = [p?.data, p?.data?.data, p?.data?.Response?.Data, p];
	const data = candidates.find(
		v => v && typeof v === "object" && ("limitNum" in v || "LimitNum" in v),
	) as Record<string, unknown> | undefined;
	if (!data) return null;
	const limitNum = Number(data.limitNum ?? data.LimitNum);
	if (!Number.isFinite(limitNum)) return null;
	const reset = (["cycleResetTime", "CycleResetTime", "CycleResetTimeMs"].map(f => parseTimestamp(data[f])).find(v => v !== null) ?? null) as
		| number
		| null;
	if (limitNum === -1) return { unlimited: true, credits: null, total: null, segments: [] };
	const usedRaw = Number(data.credit ?? data.Credit);
	const used = Number.isFinite(usedRaw) ? usedRaw : 0;
	const credits = Number(Math.max(0, limitNum - used).toFixed(2));
	return {
		unlimited: false,
		credits,
		total: Number(limitNum.toFixed(2)),
		segments: [{ remaining: credits, total: limitNum, expiresAt: reset, source: "Enterprise quota", packageCode: "" }],
	};
}

export function parseTodayUsage(payload: unknown): { requests: number | null; credits: number | null } {
	const p = (payload ?? {}) as Record<string, any>;
	const data = p?.data;
	const rows: Record<string, unknown>[] = Array.isArray(data?.data) ? data.data : Array.isArray(data?.rows) ? data.rows : [];
	const totalRaw = Number(data?.total);
	let credits = 0;
	let creditKnown = false;
	for (const row of rows) {
		const c = firstNumber(row, ["credits", "credit", "Credit", "Credits", "costCredits"]);
		if (c !== null) {
			credits += c;
			creditKnown = true;
		}
	}
	return {
		requests: Number.isSafeInteger(totalRaw) && totalRaw >= 0 ? totalRaw : rows.length > 0 ? rows.length : null,
		credits: creditKnown ? Number(credits.toFixed(2)) : null,
	};
}

export function parseCheckinResponse(status: number, payload: unknown): CheckinResult {
	const p = (payload ?? {}) as Record<string, any>;
	const rawCode = p?.code;
	const code =
		(typeof rawCode === "number" && Number.isFinite(rawCode)) || (typeof rawCode === "string" && /^\d+$/.test(rawCode))
			? Number(rawCode)
			: null;
	const message = String(p?.message ?? p?.msg ?? "");
	const inactive = /未开启|未开始|未开放|已过期|活动.*(?:结束|关闭|暂停)/.test(message);
	const unsupported = /企业账号不支持|不支持.*签到|不具备.*签到/.test(message);
	const okStatus = status >= 200 && status < 300;
	const already = (okStatus || status === 400) && code === 10001 && !inactive && /已签到|已领取|重复签到|already.*(?:checked|claimed)/i.test(message);
	const ok = !inactive && !unsupported && ((okStatus && code === 0) || already);
	const data = p?.data;
	const rewardRaw = data?.reward_credit ?? data?.rewardCredits ?? data?.credits ?? data?.credit;
	const rewardNum = rewardRaw !== undefined && rewardRaw !== null && rewardRaw !== "" ? Number(rewardRaw) : NaN;
	const reward = Number.isFinite(rewardNum) && rewardNum >= 0 ? rewardNum : null;
	let outMessage: string;
	if (ok) outMessage = already ? "Already checked in today" : `Checked in${reward !== null && reward > 0 ? ` +${reward} credits` : ""}`;
	else if (status === 404) outMessage = "Check-in endpoint is unavailable for this account";
	else if (status === 401 || status === 403) outMessage = "Web account session expired; run /cbc balance login again";
	else if (unsupported) outMessage = "Enterprise accounts do not support check-in";
	else if (inactive) outMessage = "Check-in is currently unavailable";
	else outMessage = `Check-in failed (HTTP ${status}${code !== null ? `, code ${code}` : ""})`;
	return { ok, already, unsupported, reward: ok && !already ? reward : null, code, message: outMessage };
}

export function jwtExpiry(token: string): number | null {
	try {
		const part = token.split(".")[1];
		if (!part) return null;
		const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { exp?: number };
		return Number.isFinite(payload.exp) ? Number(payload.exp) * 1000 : null;
	} catch {
		return null;
	}
}

export function needsRefresh(auth: WebAuth | null | undefined, now = Date.now()): boolean {
	if (!auth?.refreshToken) return false;
	const expiresAt = Number(auth.expiresAt);
	if (Number.isFinite(expiresAt) && expiresAt > 0) return expiresAt <= now + 2 * 60_000;
	const jwt = auth.accessToken ? jwtExpiry(auth.accessToken) : null;
	return jwt !== null ? jwt <= now + 2 * 60_000 : false;
}

function pickAccountFields(account: unknown, auth: WebAuth): WebAuth {
	const a = (account ?? {}) as Record<string, any>;
	const sources = [a, a.account, a.user, a.userInfo, a.profile, a.data].filter(v => v && typeof v === "object") as Array<
		Record<string, unknown>
	>;
	const read = (...keys: string[]): string => {
		for (const src of sources) {
			for (const k of keys) {
				const v = src[k];
				if (typeof v === "string" && v.trim()) return v.trim();
				if (typeof v === "number" && Number.isFinite(v)) return String(v);
			}
		}
		return "";
	};
	let claims: Record<string, unknown> = {};
	try {
		const part = auth.accessToken.split(".")[1];
		if (part) claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
	} catch {
		/* 非 JWT 就只靠接口字段 */
	}
	const claim = (...keys: string[]): string => {
		for (const k of keys) {
			const v = claims[k];
			if (typeof v === "string" && v.trim()) return v.trim();
		}
		return "";
	};
	return {
		...auth,
		userId: read("userId", "uid", "user_id", "id") || claim("userId", "uid", "user_id", "sub"),
		enterpriseId: read("enterpriseId", "tenantId", "enterprise_id", "tenant_id") || claim("enterpriseId", "tenantId", "enterprise_id", "tenant_id"),
		userName: read("userName", "nickname", "nickName", "displayName", "name", "email"),
		planName: read("planName", "packageName", "subscriptionPackageName"),
		type: read("type", "accountType", "edition"),
	};
}

function calcExpires(auth: Partial<WebAuth> & Record<string, unknown>, now = Date.now()): WebAuth {
	const out = { ...auth } as WebAuth;
	const expiresIn = Number(auth.expiresIn);
	const refreshExpiresIn = Number(auth.refreshExpiresIn);
	if (!out.expiresAt && Number.isFinite(expiresIn)) out.expiresAt = now + expiresIn * 1000;
	if (!out.refreshExpiresAt && Number.isFinite(refreshExpiresIn)) out.refreshExpiresAt = now + refreshExpiresIn * 1000;
	return out;
}

// ---------------------------------------------------------------- HTTP

function timeoutSignal(timeoutMs: number, external?: AbortSignal): AbortSignal {
	const own = AbortSignal.timeout(timeoutMs);
	if (external) return AbortSignal.any([external, own]);
	return own;
}

async function readJsonResponse(response: Response, action: string): Promise<any> {
	const raw = await response.text();
	if (!raw.trim()) throw Error(`${action} returned an empty response (HTTP ${response.status})`);
	let payload: any;
	try {
		payload = JSON.parse(raw);
	} catch {
		throw Error(`${action} returned unparseable data`);
	}
	if (!response.ok) {
		const msg = String(payload?.error_description ?? payload?.data?.msg ?? payload?.message ?? payload?.msg ?? "").slice(0, 120);
		throw Error(`${action} HTTP ${response.status}${msg ? `: ${msg}` : ""}`);
	}
	if (payload?.code !== undefined && payload?.code !== null && payload?.code !== 0) {
		throw Error(`${action} failed (${payload?.msg ?? payload?.message ?? `code=${payload.code}`})`);
	}
	return payload;
}

export function pluginHeaders(extra: Record<string, string> = {}): Record<string, string> {
	return { accept: "application/json", "content-type": "application/json", ...PLUGIN_IDENTITY, ...extra };
}

function enterpriseHeaders(auth: Partial<WebAuth>): Record<string, string> {
	const out: Record<string, string> = {};
	if (auth.enterpriseId) {
		out["X-Enterprise-Id"] = auth.enterpriseId;
		out["X-Tenant-Id"] = auth.enterpriseId;
	}
	if (auth.domain) out["X-Domain"] = auth.domain;
	return out;
}

export function billingHeaders(auth: WebAuth, host: string, enterpriseId?: string): Record<string, string> {
	if (!auth?.accessToken) throw Error("Web account token is empty");
	const headers: Record<string, string> = {
		accept: "application/json, text/plain, */*",
		"content-type": "application/json",
		"x-client-platform": "web",
		origin: host,
		referer: `${host}/profile/plans-usage`,
		authorization: `Bearer ${auth.accessToken}`,
		"user-agent": BROWSER_UA,
	};
	if (auth.domain) headers["x-domain"] = auth.domain;
	if (auth.userId) headers["x-user-id"] = auth.userId;
	if (enterpriseId) {
		headers["x-enterprise-id"] = enterpriseId;
		headers["x-tenant-id"] = enterpriseId;
	}
	return headers;
}

async function postBilling<T>(
	auth: WebAuth,
	path: string,
	body: unknown,
	action: string,
	opts: BillingOpts & { enterpriseId?: string } = {},
): Promise<{ status: number; payload: T | null }> {
	const fetchImpl = opts.fetchImpl ?? fetch;
	const host = billingHost(auth);
	const response = await fetchImpl(`${host}${path}`, {
		method: "POST",
		redirect: "error",
		headers: billingHeaders(auth, host, opts.enterpriseId),
		body: JSON.stringify(body),
		signal: timeoutSignal(opts.timeoutMs ?? 12_000, opts.signal),
	});
	const raw = await response.text();
	if (response.status === 404) return { status: 404, payload: null };
	if (response.status === 401 || response.status === 403) {
		throw Error(`${action} failed: web account session expired (HTTP ${response.status}); run /cbc balance login again`);
	}
	if (!raw.trim()) throw Error(`${action} returned an empty response (HTTP ${response.status})`);
	let payload: any;
	try {
		payload = JSON.parse(raw);
	} catch {
		throw Error(`${action} returned unparseable data`);
	}
	if (!response.ok) {
		const msg = String(payload?.message ?? payload?.msg ?? payload?.data?.msg ?? "").slice(0, 120);
		throw Error(`${action} HTTP ${response.status}${msg ? `: ${msg}` : ""}`);
	}
	if (payload?.code !== undefined && payload?.code !== null && payload?.code !== 0) {
		throw Error(`${action} failed (${payload?.msg ?? payload?.message ?? `code=${payload.code}`})`);
	}
	return { status: response.status, payload: payload as T };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(Error("cancelled"));
		};
		if (signal?.aborted) return onAbort();
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

export function openBrowserUrl(url: string): void {
	const cmd = process.platform === "win32" ? "rundll32.exe" : process.platform === "darwin" ? "open" : "xdg-open";
	const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
	try {
		const child = spawn(cmd, args, { stdio: "ignore", detached: true });
		child.on("error", () => {});
		child.unref();
	} catch {
		/* 开不了就靠 URL 文本 */
	}
}

async function pluginRequest(
	path: string,
	init: { method?: string; headers?: Record<string, string>; body?: string },
	action: string,
	opts: BillingOpts,
): Promise<any> {
	const fetchImpl = opts.fetchImpl ?? fetch;
	let response: Response;
	try {
		response = await fetchImpl(`${PLUGIN_BASE}${path}`, {
			method: init.method ?? "GET",
			headers: pluginHeaders(init.headers),
			body: init.body,
			redirect: "error",
			signal: timeoutSignal(opts.timeoutMs ?? 15_000, opts.signal),
		});
	} catch (e) {
		if (opts.signal?.aborted) throw Error(`${action} cancelled`);
		throw Error(`${action} cannot connect (${e instanceof Error ? e.message.slice(0, 80) : "network error"})`);
	}
	const payload = await readJsonResponse(response, action);
	return payload?.data;
}

export interface LoginOpts extends BillingOpts {
	/** 拿到授权地址时回调（用于写文件/提示）；返回 false 则不自动开浏览器 */
	onAuthUrl?: (url: string, opened: boolean) => void;
	openBrowser?: boolean;
	pollIntervalMs?: number;
	loginTimeoutMs?: number;
	accountTimeoutMs?: number;
}

export async function loginWorkBuddy(opts: LoginOpts = {}): Promise<WebAuth> {
	const stateData = (await pluginRequest(
		"/auth/state?platform=CLI",
		{ method: "POST", headers: NO_ACCOUNT_HEADERS, body: "{}" },
		"Create web login session",
		opts,
	)) as { state?: string; authUrl?: string } | undefined;
	if (!stateData?.state || !stateData?.authUrl) throw Error("Web login endpoint returned no auth URL");
	let opened = false;
	if (opts.openBrowser !== false) {
		openBrowserUrl(stateData.authUrl);
		opened = true;
	}
	opts.onAuthUrl?.(stateData.authUrl, opened);

	const state = encodeURIComponent(stateData.state);
	const interval = opts.pollIntervalMs ?? 1000;
	const tokenDeadline = Date.now() + (opts.loginTimeoutMs ?? 10 * 60_000);
	let tokenData: Record<string, unknown> | undefined;
	while (Date.now() < tokenDeadline) {
		await sleep(interval, opts.signal);
		try {
			const data = (await pluginRequest(
				`/auth/token?state=${state}`,
				{ headers: NO_ACCOUNT_HEADERS },
				"Waiting for web sign-in",
				{ ...opts, timeoutMs: 12_000 },
			)) as Record<string, unknown> | undefined;
			if (data && typeof data === "object" && data.accessToken) {
				tokenData = data;
				break;
			}
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			if (/401|403|HTTP 4\d\d/.test(msg)) throw e;
		}
	}
	if (!tokenData) throw Error("Timed out waiting for web sign-in; run /cbc balance login again");
	const auth = calcExpires(tokenData);
	if (typeof auth.accessToken !== "string" || !auth.accessToken || typeof auth.refreshToken !== "string" || !auth.refreshToken) {
		throw Error("Web login endpoint returned incomplete tokens");
	}
	let account: unknown;
	const accountDeadline = Date.now() + (opts.accountTimeoutMs ?? 60_000);
	while (Date.now() < accountDeadline) {
		try {
			const data = await pluginRequest(
				`/login/account?state=${state}`,
				{
					headers: {
						...enterpriseHeaders(auth),
						authorization: `Bearer ${auth.accessToken}`,
						...NO_ID_HEADERS,
					},
				},
				"Fetch web account",
				{ ...opts, timeoutMs: 12_000 },
			);
			if (data && typeof data === "object") {
				account = data;
				break;
			}
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			if (/401|403/.test(msg)) throw e;
		}
		await sleep(interval, opts.signal);
	}
	const merged = pickAccountFields(account, auth);
	merged.updatedAt = Date.now();
	return merged;
}

export async function refreshAuth(auth: WebAuth, opts: BillingOpts = {}): Promise<WebAuth> {
	if (!auth?.refreshToken) throw Error("Web account is missing a refresh token; run /cbc balance login again");
	const fresh = (await pluginRequest(
		"/auth/token/refresh",
		{
			method: "POST",
			headers: {
				...enterpriseHeaders(auth),
				"X-Refresh-Token": auth.refreshToken,
				"X-Auth-Refresh-Source": "plugin",
			},
			body: "{}",
		},
		"Refresh web token",
		opts,
	)) as Partial<WebAuth> | undefined;
	if (!fresh || typeof fresh.accessToken !== "string" || !fresh.accessToken) {
		throw Error("Refresh endpoint returned no access token; run /cbc balance login again");
	}
	const merged = calcExpires(
		{
			...auth,
			...fresh,
			refreshToken: typeof fresh.refreshToken === "string" && fresh.refreshToken ? fresh.refreshToken : auth.refreshToken,
		},
		opts.now ?? Date.now(),
	);
	merged.updatedAt = Date.now();
	return merged;
}

export async function ensureFreshAuth(auth: WebAuth, opts: BillingOpts = {}): Promise<WebAuth> {
	if (!needsRefresh(auth, opts.now ?? Date.now())) return auth;
	try {
		return await refreshAuth(auth, opts);
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		throw Error(`Web account refresh failed: ${msg}; run /cbc balance login again`);
	}
}

async function queryTodayUsage(auth: WebAuth, opts: BillingOpts = {}): Promise<{ requests: number | null; credits: number | null }> {
	const now = new Date(opts.now ?? Date.now());
	const start = new Date(now.getTime());
	start.setHours(0, 0, 0, 0);
	const { payload } = await postBilling<Record<string, unknown>>(
		auth,
		"/billing/meter/get-user-request-usage",
		{
			startTime: formatLocalDateTime(start),
			endTime: formatLocalDateTime(now),
			pageNum: 1,
			pageSize: 100,
		},
		"Today's usage",
		opts,
	);
	return parseTodayUsage(payload);
}

export async function queryBalance(auth: WebAuth, opts: BillingOpts = {}): Promise<BalanceResult> {
	const errors: string[] = [];
	const result: BalanceResult = {
		credits: null,
		unlimited: false,
		total: null,
		count: 0,
		segments: [],
		todayRequests: null,
		todayCredits: null,
		errors,
	};
	const enterprise = !!(auth.enterpriseId || (auth.type && ENTERPRISE_EDITIONS.has(auth.type.toLowerCase())));
	try {
		if (enterprise) {
			const enterpriseId = auth.enterpriseId || "";
			if (!enterpriseId) throw Error("Enterprise account is missing enterpriseId");
			const { payload } = await postBilling<Record<string, unknown>>(
				auth,
				"/v2/billing/meter/get-enterprise-user-usage",
				{},
				"Enterprise credits",
				{ ...opts, enterpriseId },
			);
			const parsed = parseEnterpriseUsage(payload);
			if (!parsed) throw Error("Enterprise credits response could not be parsed");
			result.unlimited = parsed.unlimited;
			result.credits = parsed.credits;
			result.total = parsed.total;
			result.segments = parsed.segments;
			result.count = parsed.credits !== null ? 1 : 0;
		} else {
			const { payload } = await postBilling<Record<string, unknown>>(
				auth,
				"/v2/billing/meter/get-user-resource",
				buildCreditResourceBody(new Date(opts.now ?? Date.now())),
				"Credits",
				opts,
			);
			const parsed = parsePersonalCredits(payload);
			result.credits = parsed.credits;
			result.count = parsed.count;
			result.segments = parsed.segments;
		}
	} catch (e) {
		errors.push(e instanceof Error ? e.message : String(e));
	}
	try {
		const usage = await queryTodayUsage(auth, opts);
		result.todayRequests = usage.requests;
		result.todayCredits = usage.credits;
	} catch (e) {
		errors.push(e instanceof Error ? e.message : String(e));
	}
	return result;
}

export async function manualCheckin(auth: WebAuth, opts: BillingOpts = {}): Promise<CheckinResult> {
	const fetchImpl = opts.fetchImpl ?? fetch;
	const host = billingHost(auth);
	const paths = ["/v2/billing/meter/daily-checkin", "/billing/meter/daily-checkin"];
	for (const path of paths) {
		const response = await fetchImpl(`${host}${path}`, {
			method: "POST",
			redirect: "error",
			headers: billingHeaders(auth, host),
			body: "{}",
			signal: timeoutSignal(opts.timeoutMs ?? 12_000, opts.signal),
		});
		if (response.status === 404) continue;
		const raw = await response.text();
		let payload: unknown = null;
		try {
			payload = raw.trim() ? JSON.parse(raw) : null;
		} catch {
			payload = null;
		}
		return parseCheckinResponse(response.status, payload);
	}
	return parseCheckinResponse(404, null);
}

export function formatCredits(v: number | null | undefined): string {
	if (v === null || v === undefined || !Number.isFinite(v)) return "unknown";
	return String(Number(v.toFixed(2)));
}

export function formatExpiry(ts: number | null | undefined): string {
	if (!ts || !Number.isFinite(ts)) return "unknown";
	const d = new Date(ts);
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
