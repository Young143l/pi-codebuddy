# Changelog

## 1.0.0 - 2026-12-14

首个可分发版本。

- 注册 pi provider `codebuddy`，`/model` 里只有一个入口 `codebuddy/cbc`；物理档位由 `/cbc model` 选。
- 用 pi 自己的系统提示词替换 cbc 的提示词，cbc 内置工具全部关掉，pi 的活动工具通过 MCP shim 以 `mcp__pi__*` 暴露给 cbc，模型发原生 `tool_use`，执行权在 pi。
- 默认走 `@tencent-ai/agent-sdk` 常驻会话（pin 0.3.313）：首轮全量推，之后只递增量；pi 侧压缩 / fork / 改分支 / 换模型 / 换档 / 换强度 / 换通道 / 换 cwd 都会关掉重建。
- 保留 `cbc --print` 单次通道作回退：SDK 加载失败或本轮超时时自动改走它，不让整轮失败。
- 记账按官方 `turnUsage` 协议（stage 覆盖归集 + snapshot），`creditStatus` 为 unknown 时不当 0；每轮写 `~/.cache/pi-cbc/usage.jsonl`，含通道与重建原因。
- `/cbc` 菜单与子命令：档位、effort、超时、图片、注入剥离、窗口兜底、额度、transport、session、account、login、logout、doctor。
- 档位目录优先取 `Session.getAvailableModelsRaw()`（倍率、输入/输出上限、是否支持工具与图片、支持的 effort），拿不到再退回 `~/.codebuddy/local_storage` 缓存。
- 账号信息只输出非敏感字段，`token` 一类键在 SDK 层就剔掉。
