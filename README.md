# pi-codebuddy

把 CodeBuddy CLI（`cbc`）接成 pi 的模型供应商。pi 照旧跑 agent 循环、执行工具、下发系统提示词；cbc 只负责出词，通过官方 `@tencent-ai/agent-sdk` 的常驻会话出，工具全部由 pi 执行。

`/model` 里只出现一个入口 `codebuddy/cbc`，需要人选的只有四件事：档位、推理强度、通道、账号。其余默认值写定（真要改，在 `~/.cache/pi-cbc/settings.json` 里写对应字段）。

## 装之前

- 本机已装并能用 `cbc`（`@tencent-ai/codebuddy-code`），且已登录。本包不读、不导出你的凭证，也不走 cbc 的网关做反代。
- 依赖 `@tencent-ai/agent-sdk` 自带一整套 CLI，约 264MB，装在 pi 的包目录里。

## 安装

```bash
pi install git:github.com/Young143l/pi-codebuddy@v1.0.1
pi --list-models | grep codebuddy   # 应该看到 codebuddy cbc
```

装完在 pi 里 `/model` 选 `codebuddy/cbc`，或直接 `pi --model codebuddy/cbc`。

## 用

| 命令 | 作用 |
|---|---|
| `/cbc` | 菜单 5 行：额度与最近轮次 / 选档位 / effort / 通道 / 自检与账号 |
| `/cbc model <id>` | 选具体档位（默认 `deepseek-v4.1-flash`） |
| `/cbc effort <low\|high\|max\|auto>` | 推理强度，`auto` 跟随 pi 的 thinking，并按该档支持的强度钳制 |
| `/cbc transport <sdk\|cli>` | 通道：常驻会话 / 每轮一个 `cbc --print` 子进程 |
| `/cbc credit` | 本会话与本机累计额度、最近轮次明细 |
| `/cbc session` | 常驻会话状态：会话 id、递送到第几条、上次重建原因 |
| `/cbc doctor` | 环境与自检（含窗口生效值与被取消项的当前值） |
| `/cbc account` / `login` / `logout` | 账号信息、登录、登出（登出两道确认，会连带清掉本机 cbc 的登录态） |

调试产物在 `~/.cache/pi-cbc/`：`settings.json`、`usage.jsonl`（每轮一行）、`runs/<id>/`（递出去的 tools.json / mcp.json / 调用记录 / prompt 字节数）、`catalog-sdk.json`（从 SDK 拿到的官方档位目录）。

## 没有 UI 的字段（只能改 settings.json）

这些从设置面取消了入口，但字段仍会被读：写了就覆盖默认值，下一轮生效。

| 字段 | 默认 | 作用 |
|---|---|---|
| `timeoutSec` | 180 | 单轮硬超时，到点回退单次通道 |
| `images` | true | 置 false 则任何情况下都不递图 |
| `lean` | true | 置 false 则保留 cbc 自己的注入（实测每轮多约 1.6 万 token） |
| `window` / `maxOutput` | 空 | 按档覆盖上下文窗口与输出钳位，优先于目录值 |
| `budgetTotal` | 未设 | 填了才显示“剩多少”，否则只显示已用 |
| `sdkPath` / `bin` / `extraEnv` | 自动 | 指定 SDK 入口、cbc 可执行文件、额外环境变量 |

## 两条通道

默认 `sdk`：一个 cbc 会话常驻，首轮把 pi 的完整上下文推过去，之后只递增量（工具结果、新消息）。pi 侧一压缩、一 fork、一改分支、一换模型，就关掉重建。

`cli` 是回退通道，每轮一个 `cbc --print` 子进程、全量重放。SDK 拉不起来或本轮超时时自动走它。

同任务 4 轮实测（cbc 2.191.1，`deepseek-v4.1-flash`，effort auto）：

| 通道 | 合计 credit | 单轮耗时 |
|---|---|---|
| sdk | 0.20 | 1.3 / 2.3 / 2.5 / 3.2 s |
| cli | 0.53 | 3.5 / 4.2 / 4.9 / 5.9 s |

## 已知限制

- cbc 没有账户级剩余额度接口，所以不设总额度也不做拦截：只看已用。状态显示从 1.1.0 起不再要 `/cbc budget`。
- 常驻会话不接 `--max-cost-credits`（2.191.1 的主命令不认这个参数），所以只做显示与提醒，不做硬拦。
- `@tencent-ai/agent-sdk` 是 Preview（`unstable_v2_*`），`SessionOptions` 的类型声明落后于运行时；本包按实测行为写死了用法，pin 在 `0.3.313`。
- cbc 自己攒历史，pi 侧的改动它不知道。长任务里如果出现重复调用或编造工具结果，`/cbc transport cli` 切回单次通道。
