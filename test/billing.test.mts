/**
 * 网页账号余额/签到纯逻辑单测（mock fetch，不联网、不调模型）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	DEFAULT_BILLING_HOST,
	billingHeaders,
	billingHost,
	buildCreditResourceBody,
	ensureFreshAuth,
	formatCredits,
	formatExpiry,
	manualCheckin,
	mergeSegments,
	needsRefresh,
	normalizeHost,
	parseCheckinResponse,
	parseEnterpriseUsage,
	parsePersonalCredits,
	parseTodayUsage,
	type WebAuth,
} from "../extensions/lib/cbc-billing.ts";

const auth: WebAuth = {
	accessToken: "tok-access",
	refreshToken: "tok-refresh",
	domain: "https://www.workbuddy.cn",
	userId: "u1",
	expiresAt: Date.now() + 3600_000,
};

test("normalizeHost：只接受 codebuddy/workbuddy 的 https 域", () => {
	assert.equal(normalizeHost("https://www.workbuddy.cn"), "https://www.workbuddy.cn");
	assert.equal(normalizeHost("www.codebuddy.cn"), "https://www.codebuddy.cn");
	assert.equal(normalizeHost("https://evil.com"), DEFAULT_BILLING_HOST);
	assert.equal(normalizeHost("http://www.workbuddy.cn"), DEFAULT_BILLING_HOST);
	assert.equal(normalizeHost(""), DEFAULT_BILLING_HOST);
	assert.equal(billingHost(auth), "https://www.workbuddy.cn");
});

test("buildCreditResourceBody：分页与产品码固定", () => {
	const now = new Date("2026-12-18T08:30:05");
	const body = buildCreditResourceBody(now) as Record<string, unknown>;
	assert.equal(body.PageNumber, 1);
	assert.equal(body.PageSize, 100);
	assert.equal(body.ProductCode, "p_tcaca");
	assert.deepEqual(body.Status, [0, 3]);
	assert.equal(body.PackageEndTimeRangeBegin, "2026-12-18 08:30:05");
	assert.match(String(body.PackageEndTimeRangeEnd), /^2127-12-18 08:30:05$/);
});

test("parsePersonalCredits：汇总 Accounts 与积分批次", () => {
	const payload = {
		code: 0,
		data: {
			Response: {
				Data: {
					Accounts: [
						{
							CycleCapacityRemainPrecise: "12.5",
							CycleCapacityPrecise: "100",
							PackageCode: "p1",
							PackageName: "基础套餐",
							PackageEndTime: "2026-12-31 23:59:59",
						},
						{
							CycleCapacityRemainPrecise: "3.5",
							CycleCapacityPrecise: "10",
							PackageCode: "p2",
							PackageName: "奖励",
							SlicePeriodUsageDetails: [
								{
									CycleCapacityRemainPrecise: "2.5",
									CycleCapacityPrecise: "8",
									PackageName: "奖励A",
								},
							],
						},
					],
				},
			},
		},
	};
	const r = parsePersonalCredits(payload);
	assert.equal(r.credits, 16);
	assert.equal(r.count, 2);
	const totalRemain = r.segments.reduce((a, s) => a + s.remaining, 0);
	assert.equal(Number(totalRemain.toFixed(2)), 15);
	assert.ok(r.segments.some(s => s.source === "基础套餐" && s.remaining === 12.5 && s.total === 100));
	assert.ok(r.segments.some(s => s.source === "奖励A" && s.remaining === 2.5));
});

test("parseEnterpriseUsage：额度、已用与不限", () => {
	const r = parseEnterpriseUsage({ data: { limitNum: 100, credit: 20, cycleResetTime: "2026-12-31 00:00:00" } });
	assert.ok(r);
	assert.equal(r!.credits, 80);
	assert.equal(r!.total, 100);
	assert.equal(r!.segments.length, 1);
	assert.equal(r!.segments[0]!.expiresAt, Date.parse("2026-12-31T00:00:00+08:00"));
	const unlimited = parseEnterpriseUsage({ data: { LimitNum: -1 } });
	assert.equal(unlimited?.unlimited, true);
	assert.equal(unlimited?.credits, null);
	assert.equal(parseEnterpriseUsage({ data: {} }), null);
});

test("parseTodayUsage：总数与行内积分", () => {
	const r = parseTodayUsage({ data: { total: 12, data: [{ credits: 1.5 }, { credit: "2" }, { credits: "bad" }] } });
	assert.equal(r.requests, 12);
	assert.equal(r.credits, 3.5);
	assert.deepEqual(parseTodayUsage({ data: { rows: [{ credits: 0.5 }] } }), { requests: 1, credits: 0.5 });
});

test("parseCheckinResponse：成功/已签/企业不支持/活动关闭/401/404", () => {
	const ok = parseCheckinResponse(200, { code: 0, data: { reward_credit: 5 } });
	assert.equal(ok.ok, true);
	assert.equal(ok.reward, 5);
	assert.match(ok.message, /Checked in \+5 credits/);

	const already = parseCheckinResponse(400, { code: 10001, msg: "今日已签到" });
	assert.equal(already.ok, true);
	assert.equal(already.already, true);
	assert.equal(already.message, "Already checked in today");

	const unsupported = parseCheckinResponse(400, { code: 10002, msg: "企业账号不支持签到" });
	assert.equal(unsupported.ok, false);
	assert.equal(unsupported.unsupported, true);
	assert.equal(unsupported.message, "Enterprise accounts do not support check-in");

	const inactive = parseCheckinResponse(400, { code: 10003, msg: "签到活动未开启" });
	assert.equal(inactive.ok, false);
	assert.match(inactive.message, /Check-in is currently unavailable/);

	const expired = parseCheckinResponse(401, { msg: "unauthorized" });
	assert.equal(expired.ok, false);
	assert.match(expired.message, /session expired/);

	assert.match(parseCheckinResponse(404, null).message, /Check-in endpoint is unavailable/);
});

test("needsRefresh：过期前 2 分钟才刷新", () => {
	const now = 1_700_000_000_000;
	assert.equal(needsRefresh({ ...auth, expiresAt: now + 3 * 60_000 }, now), false);
	assert.equal(needsRefresh({ ...auth, expiresAt: now + 60_000 }, now), true);
	assert.equal(needsRefresh({ ...auth, expiresAt: now - 1 }, now), true);
	assert.equal(needsRefresh({ ...auth, refreshToken: "" }, now), false);
	// 没有 expiresAt 时回退 JWT exp
	const payload = Buffer.from(JSON.stringify({ exp: Math.floor((now + 60_000) / 1000) })).toString("base64url");
	assert.equal(needsRefresh({ ...auth, expiresAt: undefined, accessToken: `a.${payload}.c` }, now), true);
});

test("ensureFreshAuth：不需要刷新时不发请求；401 刷新失败只报错一次", async () => {
	let calls = 0;
	const fetchImpl = (async () => {
		calls++;
		return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 });
	}) as unknown as typeof fetch;
	const input = { ...auth, expiresAt: Date.now() + 3600_000 };
	const same = await ensureFreshAuth(input, { fetchImpl });
	assert.equal(same, input);
	assert.equal(calls, 0);

	const badFetch = (async () =>
		new Response(JSON.stringify({ error: "invalid_token", data: { msg: "登录态已失效" } }), { status: 401 })) as unknown as typeof fetch;
	await assert.rejects(
		() => ensureFreshAuth({ ...auth, expiresAt: Date.now() - 1000 }, { fetchImpl: badFetch }),
		/Web account refresh failed.*run \/cbc balance login again/,
	);
});

test("manualCheckin：首个路径 404 时回退第二个路径，且只请求一次有效接口", async () => {
	const calls: string[] = [];
	const fetchImpl = (async (url: string) => {
		calls.push(String(url));
		if (String(url).endsWith("/v2/billing/meter/daily-checkin")) return new Response("", { status: 404 });
		return new Response(JSON.stringify({ code: 0, data: { rewardCredits: 2 } }), { status: 200 });
	}) as unknown as typeof fetch;
	const r = await manualCheckin(auth, { fetchImpl });
	assert.equal(r.ok, true);
	assert.equal(r.reward, 2);
	assert.deepEqual(calls, [
		"https://www.workbuddy.cn/v2/billing/meter/daily-checkin",
		"https://www.workbuddy.cn/billing/meter/daily-checkin",
	]);
});

test("billingHeaders：带 Bearer、host 与可选企业头", () => {
	const h = billingHeaders({ ...auth, domain: "www.workbuddy.cn" }, "https://www.workbuddy.cn", "ent1");
	assert.equal(h.authorization, "Bearer tok-access");
	assert.equal(h["x-client-platform"], "web");
	assert.equal(h.referer, "https://www.workbuddy.cn/profile/plans-usage");
	assert.equal(h["x-user-id"], "u1");
	assert.equal(h["x-enterprise-id"], "ent1");
	assert.equal(h["x-tenant-id"], "ent1");
	assert.throws(() => billingHeaders({ ...auth, accessToken: "" }, "https://www.workbuddy.cn"), /Web account token is empty/);
});

test("mergeSegments 与格式化", () => {
	const merged = mergeSegments([
		{ remaining: 1, total: 2, expiresAt: 2000, source: "A", packageCode: "p" },
		{ remaining: 2, total: 3, expiresAt: 2000, source: "A", packageCode: "p" },
		{ remaining: 5, total: 5, expiresAt: 1000, source: "B", packageCode: "q" },
	]);
	assert.equal(merged.length, 2);
	assert.equal(merged[0]!.source, "B");
	assert.equal(merged[1]!.remaining, 3);
	assert.equal(merged[1]!.total, 5);
	assert.equal(formatCredits(12.345), "12.35");
	assert.equal(formatCredits(null), "unknown");
	assert.match(formatExpiry(Date.now()), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
	assert.equal(formatExpiry(null), "unknown");
});
