# pi-codebuddy

把 CodeBuddy CLI（`cbc`）接成 pi 的模型供应商。pi 照旧跑 agent 循环、执行工具、下发系统提示词；cbc 只负责出词，通过官方 `@tencent-ai/agent-sdk` 的常驻会话出，工具全部由 pi 执行。

`/model` 里只出现一个入口 `codebuddy/cbc`，具体档位、强度、通道、额度都在 `/cbc` 里调。

## 装之前

- 本机已装并能用 `cbc`（`@tencent-ai/codebuddy-code`），且已登录。本包不读、不导出你的凭证，也不走 cbc 的网关做反代。
- 依赖 `@tencent-ai/agent-sdk` 自带一整套 CLI，约 264MB，装在 pi 的包目录里。

## 安装

```bash
pi install git:github.com/Young143l/pi-codebuddy@v1.0.0
pi --list-models | grep codebuddy   # 应该看到 codebuddy cbc
```

装完在 pi 里 `/model` 选 `codebuddy/cbc`，或直接 `pi --model codebuddy/cbc`。

## 用

| 命令 | 作用 |
|---|---|
| `/cbc` | 菜单：档位、额度、通道、会话状态、账号、自检 |
| `/cbc model <id>` | 选具体档位（默认 `deepseek-v4.1-flash`） |
| `/cbc effort <low\|high\|max\|auto>` | 推理强度，`auto` 跟随 pi 的 thinking，并按该档支持的强度钳制 |
| `/cbc transport <sdk\|cli>` | 通道：常驻会话 / 每轮一个 `cbc --print` 子进程 |
| `/cbc credit` | 本会话与本机累计额度、最近轮次明细 |
| `/cbc budget <N>` | 手填订阅总额度，用于显示剩余（cbc 不提供账户级余量接口） |
| `/cbc account` / `login` / `logout` | 账号信息、登录、登出（登出两道确认，会连带清掉本机 cbc 的登录态） |
| `/cbc doctor` | 自检：cbc 路径、版本、目录来源、shim、通道、账本 |

调试产物在 `~/.cache/pi-cbc/`：`settings.json`、`usage.jsonl`（每轮一行）、`runs/<id>/`（递出去的 tools.json / mcp.json / 调用记录 / prompt 字节数）、`catalog-sdk.json`（从 SDK 拿到的官方档位目录）。

## 两条通道

默认 `sdk`：一个 cbc 会话常驻，首轮把 pi 的完整上下文推过去，之后只递增量（工具结果、新消息）。pi 侧一压缩、一 fork、一改分支、一换模型，就关掉重建。

`cli` 是回退通道，每轮一个 `cbc --print` 子进程、全量重放。SDK 拉不起来或本轮超时时自动走它。

同任务 4 轮实测（cbc 2.191.1，`deepseek-v4.1-flash`，effort auto）：

| 通道 | 合计 credit | 单轮耗时 |
|---|---|---|
| sdk | 0.20 | 1.3 / 2.3 / 2.5 / 3.2 s |
| cli | 0.53 | 3.5 / 4.2 / 4.9 / 5.9 s |

## 已知限制

- cbc 没有账户级剩余额度接口，`/cbc budget` 的总数只能手填，或在报「额度耗尽」时从错误文本里回填。
- 常驻会话不接 `--max-cost-credits`（2.191.1 的主命令不认这个参数），所以只做显示与提醒，不做硬拦。
- `@tencent-ai/agent-sdk` 是 Preview（`unstable_v2_*`），`SessionOptions` 的类型声明落后于运行时；本包按实测行为写死了用法，pin 在 `0.3.313`。
- cbc 自己攒历史，pi 侧的改动它不知道。长任务里如果出现重复调用或编造工具结果，`/cbc transport cli` 切回单次通道。
