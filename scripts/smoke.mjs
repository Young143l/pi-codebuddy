#!/usr/bin/env node
/**
 * 装完包先跑这个：`npm run smoke`（或 `npm test`）。
 *
 * 全程不调模型、不花订阅额度，只验四件事：
 *   1. 包内自带的 CodeBuddy CLI 在位且能跑（本包不用外部装的 cbc）
 *   2. `--help` 里能解析出档位清单（说明参数文法没变）
 *   3. MCP shim 握手成功并如实报出工具面（工具执行权在 pi 这边）
 *   4. SDK 能建起会话并读到官方档位目录（需要本机登录态；没登录只算 WARN）
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const sdkDir = join(root, "node_modules", "@tencent-ai", "agent-sdk");
const cli = join(sdkDir, "cli", "bin", "codebuddy");
const shim = join(root, "extensions", "lib", "cbc-pi-tools.mjs");

let bad = 0;
const ok = (name, pass, detail = "", fatal = false) => {
	console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
	if (!pass) {
		bad++;
		if (fatal) {
			console.log(`\n${bad} 项失败：${name} 过不去，后面不用测了`);
			process.exit(1);
		}
	}
};
const warn = (name, msg) => console.log(`WARN  ${name}  — ${msg}`);

// 1. 包内 CLI
ok("包内 CLI 在位", existsSync(cli), cli, true);

const ver = spawnSync(process.execPath, [cli, "--version"], { encoding: "utf8", timeout: 120000 });
ok("CLI --version", ver.status === 0, ((ver.stdout || "") + (ver.stderr || "")).trim().split("\n")[0]);

// 2. 档位清单
const help = spawnSync(process.execPath, [cli, "--help"], { encoding: "utf8", timeout: 120000 });
const m = (help.stdout || "").match(/--model <model>[\s\S]{0,400}?Currently supported:\s*\(([^)]*)\)/);
const ids = m ? m[1].split(",").map(s => s.trim()).filter(Boolean) : [];
ok("CLI --help 档位清单", ids.length > 0, `${ids.length} 档：${ids.slice(0, 5).join(", ")}…`);

// 3. MCP shim 握手
function shimCheck() {
	return new Promise(resolveP => {
		const dir = mkdtempSync(join(tmpdir(), "cbc-smoke-"));
		const toolsFile = join(dir, "tools.json");
		const callsFile = join(dir, "calls.jsonl");
		writeFileSync(
			toolsFile,
			JSON.stringify([
				{ name: "read", description: "read a file", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
				{ name: "bash", description: "run a command", inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
			]),
		);
		const child = spawn(process.execPath, [shim, toolsFile, callsFile], { stdio: ["pipe", "pipe", "pipe"] });
		const got = { init: false, list: false, count: 0, names: [] };
		let buf = "";
		child.stdout.on("data", d => {
			buf += d.toString();
			let nl;
			while ((nl = buf.indexOf("\n")) >= 0) {
				const line = buf.slice(0, nl).trim();
				buf = buf.slice(nl + 1);
				if (!line) continue;
				let msg;
				try {
					msg = JSON.parse(line);
				} catch {
					continue;
				}
				if (msg.id === 1 && msg.result?.protocolVersion) got.init = true;
				if (msg.id === 2 && Array.isArray(msg.result?.tools)) {
					got.list = true;
					got.count = msg.result.tools.length;
					got.names = msg.result.tools.map(t => t.name);
				}
			}
			if (got.init && got.list) {
				child.kill();
				resolveP(got);
			}
		});
		child.stderr.on("data", d => (got.err = (got.err ?? "") + d.toString()));
		child.on("error", e => {
			got.ex = e.message;
			resolveP(got);
		});
		setTimeout(() => {
			child.kill();
			resolveP(got);
		}, 10000);
		const send = o => child.stdin.write(JSON.stringify(o) + "\n");
		send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "smoke", version: "1" } } });
		send({ jsonrpc: "2.0", method: "notifications/initialized" });
		send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
	});
}

const g = await shimCheck();
ok("shim MCP 握手与工具面", g.init && g.list && g.count === 2 && g.names.includes("read"), g.names.join(", ") || `无应答${g.ex ? ` (${g.ex})` : ""}${g.err ? ` stderr: ${g.err.trim().slice(0, 100)}` : ""}`);

// 4. SDK 会话与官方目录（要本机登录过 CodeBuddy，没登录不算失败）
try {
	const mod = await import(join(sdkDir, "lib", "index.js"));
	ok("SDK 入口", typeof mod.unstable_v2_createSession === "function", "unstable_v2_createSession 可用");
	const s = mod.unstable_v2_createSession({
		cwd: process.cwd(),
		env: { HOME: process.env.HOME ?? "" },
		tools: [],
		maxTurns: 1,
		settingSources: [],
		persistSession: false,
		systemPrompt: "smoke",
	});
	const models = await s.getAvailableModelsRaw();
	ok(
		"SDK 官方档位目录",
		Array.isArray(models) && models.length > 0 && models.some(x => x.credits != null),
		`${models.length} 档，带倍率/窗口/能力标记`,
	);
	try {
		await s.close?.();
	} catch {
		/* 收尾失败不影响结论 */
	}
} catch (e) {
	warn("SDK 会话/目录", `${(e?.message ?? String(e)).split("\n")[0]}（本机没登录过 CodeBuddy 时会这样，不影响安装，进 pi 用 /cbc login）`);
}

console.log(bad ? `\n${bad} 项失败` : "\n全部通过，可以进 pi 用 /model 选 codebuddy/cbc");
process.exit(bad ? 1 : 0);
