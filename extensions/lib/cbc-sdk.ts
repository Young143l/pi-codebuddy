/**
 * @tencent-ai/agent-sdk 常驻会话通道。
 *
 * 实测（0.3.313 + 自带 CLI 2.191.1）：
 *  - 必须 **先 send() 再 for await stream()**；顺序反了永远收不到消息
 *  - 每次 send 后 stream() 迭代到第一个 result 自然结束，可反复调用
 *  - result.is_error 且有 errors 时 stream() 直接 throw ExecutionError（不给 result 消息）；
 *    但 usage_update 已经先到，本轮积分能拿到，会话在 throw 之后继续可用
 *  - `tools: []` 会拼成 `--tools ""`，把 cbc 的 71 个内置工具从模型面去掉；
 *    不加这一项每轮多约 1.6 万 token（实测 tools 桶 19770）
 *  - 没有 new_session / reset / clear 这类 control 请求：一个进程一份历史，清不掉，
 *    所以 pi 侧压缩 / fork / 切分支 / 换模型换档换 effort 时必须 close 重建
 *  - canUseTool 返回 deny+interrupt：工具不会在 cbc 侧执行，运行在 5ms 内收口，
 *    比 allow + shim 占位返回更干净（不用 --settings permissions.allow 预授权）
 *
 * d.ts 滞后：tools / effort / maxTurns / settingSources / persistSession 运行时确实会转发给
 * transport（见 lib/session.js 与 lib/transport/process-transport.js 的 argv 拼接）。
 *
 * 但 **`appendSystemPrompt` 是死字段**（实测 0.3.313）：`session.js:87` 只从
 * `options.systemPrompt` 是对象时取 `.append`，顶层同名字段全 SDK 无人读；
 * 而一旦把 systemPrompt 传成对象，`--system-prompt` 就又丢了。两者不可兼得，
 * 所以运行时契约必须直接拼进 systemPrompt 正文。
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface SdkOptions {
	modelId: string;
	effort?: string;
	systemPrompt: string;
	mcpFile: string;
	cwd: string;
	env: Record<string, string>;
	sessionId: string;
	maxTurns: number;
	includePartialMessages: boolean;
	onDeny: (name: string, input: Record<string, unknown>) => void;
}

export interface SdkHandle {
	session: any;
	sessionId: string;
}

let sdkModule: any = null;
let sdkError: string | null = null;
let sdkPath: string | null = null;

/** /cbc session 要显示实际加载到哪个 SDK */
export function sdkLoadedPath(): string | null {
	return sdkPath;
}

/** 本文件在 <pkg>/extensions/lib/，依赖在 <pkg>/node_modules */
function selfDir(): string {
	try {
		return dirname(fileURLToPath(import.meta.url));
	} catch {
		return "";
	}
}

function sdkCandidates(homedir: string, override?: string): string[] {
	const here = selfDir();
	const root = sdkPath ? dirname(dirname(sdkPath)) : "";
	return [
		override,
		here ? join(here, "..", "..", "node_modules", "@tencent-ai/agent-sdk", "lib", "index.js") : "",
		root ? join(root, "lib", "index.js") : "",
		join(homedir, ".pi", "agent", "npm", "node_modules", "@tencent-ai/agent-sdk", "lib", "index.js"),
		"@tencent-ai/agent-sdk",
	].filter(Boolean) as string[];
}

/** SDK 包根目录候选（用来找包内那份 CLI） */
function sdkRoots(homedir: string, override?: string): string[] {
	const here = selfDir();
	const out: string[] = [];
	if (override) out.push(existsSync(override) ? dirname(dirname(override)) : override);
	if (sdkPath) out.push(dirname(dirname(sdkPath)));
	if (here) out.push(join(here, "..", "..", "node_modules", "@tencent-ai/agent-sdk"));
	out.push(join(homedir, ".pi", "agent", "npm", "node_modules", "@tencent-ai/agent-sdk"));
	return out.filter(Boolean);
}

/**
 * 包自带的 CodeBuddy CLI（就是 @tencent-ai/codebuddy-code，入口 `cli/bin/codebuddy`）。
 * 本包不探测也不用系统装的 cbc：版本跟 SDK 一起 pin，行为唯一。
 * 返回用 node 直接跑入口，呡开 shebang 与 .cmd，Windows 同样能用。
 */
export function bundledCli(homedir: string, override?: string): { entry: string; command: string; baseArgs: string[] } | null {
	for (const root of sdkRoots(homedir, override)) {
		const entry = join(root, "cli", "bin", "codebuddy");
		if (existsSync(entry)) return { entry, command: process.execPath, baseArgs: [entry] };
	}
	return null;
}

export async function loadSdk(homedir: string, override?: string): Promise<{ mod?: any; error?: string; path?: string }> {
	if (sdkModule) return { mod: sdkModule, path: sdkPath ?? undefined };
	if (sdkError) return { error: sdkError };
	const candidates = sdkCandidates(homedir, override);
	const errs: string[] = [];
	for (const c of candidates) {
		try {
			const mod = await import(c);
			if (typeof mod?.unstable_v2_createSession !== "function") {
				errs.push(`${c}: 没有 unstable_v2_createSession`);
				continue;
			}
			sdkModule = mod;
			sdkPath = c;
			sdkError = null;
			return { mod, path: c };
		} catch (e) {
			errs.push(`${c}: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
		}
	}
	sdkError = errs.join(" | ");
	return { error: sdkError };
}

/** 凭证类字段名，进任何输出前一律剔掉（实测 accountInfo 返回里有 token） */
const SECRET_KEYS = /token|key|secret|password|passwd|cookie|authorization|credential/i;

/** query() 对象没有公开的 close()，不迭代就没人收子进程（实测 accountInfo 后会漏一个 350MB 的 headless）。
 *  实测可用路径：q.transport（process-transport 实例）.close() + .process.kill()。d.ts 里是 private，运行时拿得到。 */
function shutdownQuery(q: any): void {
	try {
		q?.return?.().catch(() => {});
	} catch {
		/* 忽略 */
	}
	const t = q?.transport;
	try {
		t?.close?.();
	} catch {
		/* 忽略 */
	}
	try {
		const p = t?.process;
		if (p && !p.killed && typeof p.kill === "function") p.kill("SIGKILL");
	} catch {
		/* 忽略 */
	}
}

export async function accountInfo(homedir: string, override?: string): Promise<Record<string, unknown> | null> {
	const { mod, error } = await loadSdk(homedir, override);
	if (!mod) throw Error(error ?? "SDK 未加载");
	const q = mod.query({ prompt: undefined, options: {} });
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		// 实测这一步要等 SDK 把 CLI 拉起来，可能几十秒，不能无限期挂住命令
		const raw = await Promise.race([
			q.accountInfo(),
			new Promise<never>((_, rej) => {
				timer = setTimeout(() => rej(Error("accountInfo 超时（45s）")), 45000);
			}),
		]);
		const src = (raw ?? {}) as Record<string, unknown>;
		const safe: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(src)) {
			if (SECRET_KEYS.test(k)) continue;
			if (v == null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") safe[k] = v;
			else if (typeof v === "object" && !Array.isArray(v)) {
				safe[k] = Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([kk]) => !SECRET_KEYS.test(kk)));
			}
		}
		return safe;
	} finally {
		if (timer) clearTimeout(timer);
		shutdownQuery(q);
	}
}

export async function createSdkSession(opts: SdkOptions): Promise<SdkHandle> {
	const mod = sdkModule;
	if (!mod) throw Error("SDK 未加载");
	const session = mod.unstable_v2_createSession({
		model: opts.modelId,
		tools: [],
		effort: opts.effort,
		maxTurns: opts.maxTurns,
		settingSources: [],
		persistSession: false,
		strictMcpConfig: true,
		includePartialMessages: opts.includePartialMessages,
		cwd: opts.cwd,
		env: opts.env,
		sessionId: opts.sessionId,
		systemPrompt: opts.systemPrompt,
		mcpServers: {
			// stdio 而不是 SDK 的 tool()：pi 的工具声明是 JSON Schema，
			// SDK 的 tool() 要 zod raw shape，转换不值得——直接用现成 shim。
			pi: { type: "stdio", command: process.execPath, args: readShimArgs(opts.mcpFile), alwaysLoad: true },
		},
		canUseTool: async (name: string, input: Record<string, unknown>, o: { toolUseID: string }) => {
			opts.onDeny(name, input);
			return {
				behavior: "deny",
				message: "[host-takes-over] 该调用已移交宿主 pi 执行，结果会在下一条消息给你，不要重试或编造输出。",
				interrupt: true,
				toolUseID: o.toolUseID,
			};
		},
	});
	return { session, sessionId: opts.sessionId };
}

/** mcp.json 里已经写好 command/args，这里只取 shim 的两个参数，避免两处配置漂移 */
let shimArgs: string[] = [];
export function setShimArgs(args: string[]) {
	shimArgs = args;
}
function readShimArgs(_mcpFile: string): string[] {
	return shimArgs;
}

export interface StreamOutcome {
	thrown?: string;
	clean: boolean;
}
/** 发一条消息并把消息对象喂给翻译层，直到本轮 result / throw。
 *  实测：result.is_error 且有 errors 时 stream() 直接 throw，但 usage_update 已先到，
 *  积分拿得到，会话在 throw 之后仍可用。
 *  timeoutMs 到了就 interrupt + reject：光 close 不 reject 等于没超时，调用方会永远等。 */
export async function sdkSendTurn(
	handle: SdkHandle,
	payload: string | Record<string, unknown>,
	onRow: (row: Record<string, unknown>) => void,
	signal?: AbortSignal,
	timeoutMs?: number,
): Promise<{ thrown?: string; clean: boolean }> {
	await handle.session.send(payload);
	let thrown: string | undefined;
	let clean = false;
	const aborter = () => {
		handle.session.interrupt?.().catch(() => {});
	};
	signal?.addEventListener("abort", aborter);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, rej) => {
		if (!timeoutMs || timeoutMs <= 0) return;
		timer = setTimeout(() => rej(Error("sdk-timeout")), timeoutMs);
	});
	const drain = (async () => {
		try {
			for await (const m of handle.session.stream()) {
				onRow(m as Record<string, unknown>);
				if (m.type === "result") clean = true;
			}
			return { thrown, clean };
		} catch (e: any) {
			// ExecutionError（工具被 deny+interrupt）是正常收口：积分已先到，会话继续可用，不能当失败
			return { thrown: Array.isArray(e?.errors) ? e.errors.join("; ") : (e?.message ?? String(e)), clean };
		} finally {
			if (timer) clearTimeout(timer);
			signal?.removeEventListener("abort", aborter);
		}
	})();
	try {
		return await Promise.race([drain, timeout]);
	} catch (e) {
		// 只有超时走这里：历史变成不可知，interrupt + 关掉，调用方重建并回退单次
		handle.session.interrupt?.().catch(() => {});
		try {
			handle.session.close?.();
		} catch {
			/* 忽略 */
		}
		throw e instanceof Error ? e : Error(String(e));
	}
}

/** 官方档位目录（Session.getAvailableModelsRaw，免模型调用）。d.ts 标了 experimental，运行时可用。 */
export async function sdkRawModels(session: any): Promise<Array<Record<string, unknown>>> {
	if (typeof session?.getAvailableModelsRaw !== "function") throw Error("这个 SDK 版本没有 getAvailableModelsRaw");
	const raw = await session.getAvailableModelsRaw();
	return Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
}

/** 登录：拿到 URL 后默认直接开浏览器（CBC_NO_BROWSER=1 关掉），并且带超时 */
export async function sdkLogin(
	homedir: string,
	override: string | undefined,
	onUrl: (url: string) => void,
	opts?: { openBrowser?: boolean; timeoutMs?: number },
): Promise<Record<string, unknown>> {
	const { mod, error } = await loadSdk(homedir, override);
	if (!mod) throw Error(error ?? "SDK 未加载");
	const fn = mod.unstable_v2_authenticate ?? mod.authenticate;
	if (typeof fn !== "function") throw Error("SDK 没有 unstable_v2_authenticate");
	let opened = false;
	const res = await fn({
		timeout: opts?.timeoutMs ?? 180000,
		onAuthUrl: (s: { authUrl?: string }) => {
			const url = String(s?.authUrl ?? "");
			onUrl(url || "(没拿到 URL)");
			if (opened || opts?.openBrowser === false || process.env.CBC_NO_BROWSER === "1" || !url) return;
			opened = true;
			try {
				const cmd = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
				const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
				const child = spawn(cmd, args, { stdio: "ignore", detached: true });
				child.on("error", () => {});
				child.unref();
			} catch {
				/* 开不了浏览器就靠 URL 文本本身 */
			}
		},
	});
	const info = (res?.userinfo ?? res ?? {}) as Record<string, unknown>;
	const safe: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(info)) {
		if (SECRET_KEYS.test(k) || v == null || typeof v === "object") continue;
		safe[k] = v;
	}
	return safe;
}

/** 登出：清缓存 token，本机 cbc 命令行会一起下线 */
export async function sdkLogout(homedir: string, override: string | undefined): Promise<void> {
	const { mod, error } = await loadSdk(homedir, override);
	if (!mod) throw Error(error ?? "SDK 未加载");
	const fn = mod.unstable_v2_logout ?? mod.logout;
	if (typeof fn !== "function") throw Error("SDK 没有 unstable_v2_logout");
	await fn();
}

export async function closeSdk(handle: SdkHandle | null): Promise<void> {
	if (!handle) return;
	try {
		await handle.session.interrupt?.();
	} catch {
		/* 已结束 */
	}
	try {
		handle.session.close?.();
	} catch {
		/* SDK 没提供 close 时靠 interrupt 收口 */
	}
	try {
		handle.session.return?.();
	} catch {
		/* 迭代器已关 */
	}
	// 上面三个都不保证干掉子进程，这里兜底（Session.transport() 是异步 getter）
	try {
		const t = await handle.session.transport?.();
		t?.close?.();
		const p = t?.process;
		if (p && !p.killed && typeof p.kill === "function") p.kill("SIGKILL");
	} catch {
		/* 拿不到 transport 就算了 */
	}
}
