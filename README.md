# pi-codebuddy

把 CodeBuddy CLI 接成 [pi](https://github.com/badlogic/pi-mono) 的模型供应商：**pi 负责 agent 循环、工具执行和系统提示词，cbc 只负责出词**。`/model` 里只出现一个入口 `codebuddy/cbc`，具体档位、推理强度都在 `/cbc` 里调，模型请求固定走 SDK 常驻会话。

不反代 cbc 的网关，不读也不导出你的登录凭证。工具（read / bash / edit / grep…）全部由 pi 执行，cbc 侧一个工具都不会真跑。

模型推理用环境变量 `CODEBUDDY_API_KEY`（中国版配 `CODEBUDDY_INTERNET_ENVIRONMENT=internal`，未设时本包默认传 `internal`）。可选功能：独立网页账号登录查余额、今日用量与手动签到。

## 装

```bash
pi install git:github.com/Young143l/pi-codebuddy@v2.8.0
```

需要 node ≥ 20 和能访问 npm registry。依赖 `@tencent-ai/agent-sdk` 自带一份完整的 CodeBuddy CLI（约 264MB），**所以你不必再单独装 `@tencent-ai/codebuddy-code`**——本包只用自带那份，版本跟 SDK 一起钉死。

装完自检（不调模型、不花额度）：

```bash
cd ~/.pi/agent/git/github.com/Young143l/pi-codebuddy && npm run smoke
```

六项 PASS 就可用；最后一项 WARN 只代表本机没登录过。

## 用

先在启动 pi 的环境里设好 API Key（只读环境变量，不落盘、不打印）：

```bash
export CODEBUDDY_API_KEY="你的 Key"
export CODEBUDDY_INTERNET_ENVIRONMENT=internal   # 中国版；不设时本包默认 internal
```

```
/cbc                菜单：Model / Account
/model              选 codebuddy/cbc
/cbc login          提示如何设置 CODEBUDDY_API_KEY（模型侧不跑浏览器 OAuth）
```

| 命令 | 作用 |
|---|---|
| `/cbc` | 菜单（界面文案英文）：`Model` / `Account`；`Account` 下：`Balance`、`Daily check-in`、`Account`、`Doctor`、`Refresh model catalog` |
| `/cbc model [id]` | 列可选模型（带倍率、窗口、是否支持工具与图片）/ 切换 |
| `/cbc credit` | 显示网页账号剩余积分（与 `/cbc balance` 相同） |
| `/cbc account` | API Key 配置状态、网页账号状态 |
| `/cbc doctor` | 自检：包内 CLI 路径与版本、可选模型数、SDK、shim、生效窗口、强度对照 |
| `/cbc balance` | 查网页账号剩余积分（5 分钟缓存） |
| `/cbc balance login` / `logout` | 独立网页账号登录（浏览器 OAuth）/ 退出（删本地令牌） |
| `/cbc checkin` | 手动签到一次（不自动、不定时、不多账号） |

默认模型 `deepseek-v4.1-flash`（倍率 x0.11），模型请求固定走 SDK 常驻会话。**推理强度没有独立开关**：只跟随 pi 的 `/thinking`，该档不支持的强度自动贴合到最近的一个（`xhigh` / `max` 按档位能力开放，不支持的档在 `/thinking` 里根本不出现）。

## 常驻会话

一个 cbc 会话常驻：首轮把 pi 的完整上下文推过去，之后只递增量（工具结果、新消息）。pi 侧一压缩、一 fork、一改分支、一换模型或模型配置，就关掉重建。SDK 加载失败或单轮超时直接报错，不再回退单次 CLI 进程。

命中率按 `cacheRead / 整段 prompt` 算：增量轮约 95%+，首次建立轮约 38%。

## 网页账号（余额 / 用量 / 手动签到）

- 独立登录：`/cbc balance login` 调 `copilot.tencent.com` 的 OAuth 流程，浏览器授权后把令牌单独存在 `~/.cache/pi-cbc/web-auth.json`（0600）；不读 `~/.codebuddy`，不碰浏览器 Cookie，任何命令与 doctor 输出都不含令牌。
- 查询余额：`/cbc balance` 调 `${host}/v2/billing/meter/get-user-resource`（企业账号走 `/v2/billing/meter/get-enterprise-user-usage`）；只在主动执行命令时请求，5 分钟缓存，401 提示重新登录不重试；只显示剩余积分与登录有效期。
- 手动签到：`/cbc checkin` 只在你手动执行时发一次 `daily-checkin` 请求，不做自动签到、跨日定时、多账号或失败重试。
- 这些是未公开的网页接口，可能随时改动或失效；失败只提示，不影响模型对话。`/cbc balance logout` 删除本地令牌。

## 没有 UI 的设置字段

只有一处入口：`~/.cache/pi-cbc/settings.json`。写了就覆盖默认值，下一轮生效；不写就用默认。

| 字段 | 默认 | 作用 |
|---|---|---|
| `model` | `deepseek-v4.1-flash` | 用哪个 CodeBuddy 模型（正常走 `/cbc model`） |
| `timeoutSec` | 180 | 单轮硬超时；到点关掉常驻会话并报错 |
| `images` | `true` | 置 `false` 则任何情况下都不递图；否则按目录 `supportsImages` 自动判定 |
| `lean` | `true` | 置 `false` 则保留 cbc 自己的注入（实测每轮多约 1.6 万 token） |
| `window` / `maxOutput` | 空 | 按档手工覆盖上下文窗口与输出上限，优先于目录值（运行中学到的兜底值自动写在 `learned` 下，不占这两个键） |
| `extraEnv` | 空 | 额外塞给子进程的环境变量 |
| `sdkPath` | 自动 | 指定 SDK 入口。`bin` 与 `budgetTotal` 已废弃（外部 cbc 不参与、总额度不再统计），读到也忽略 |

想要原始数据：`PI_CBC_DEBUG=1 pi ...` 会把 cbc 每轮递回的消息行落在 `~/.cache/pi-cbc/runs/<id>/rows.jsonl`。

调试产物也在 `~/.cache/pi-cbc/`：`usage.jsonl` 每轮一行（含通道与重建原因）、`runs/<id>/` 保留 1 小时的 `calls.jsonl` / `sizes.json`（重建轮另有 `tools.json` / `mcp.json`）、`catalog-sdk.json` 是从 SDK 拿到的官方档位目录。**注意 `runs/` 里落的是你真实的工具入参与提示词，别提交进 git，要清就 `rm -rf ~/.cache/pi-cbc/runs`。**

## 实现要点

```
pi  ──streamSimple──▶  包内 @tencent-ai/agent-sdk 常驻会话（自带 CLI）
 ▲                              │  系统提示词 = pi 的，cbc 内置工具全关
 │  tool_use                    │
 └──── MCP shim ◀───────────────┘   tools/call 只记录不执行
```

- pi 的活动工具通过一个无依赖的 MCP stdio shim 暴露给 cbc（`mcp__pi__*`），必须 `alwaysLoad: true` 才会进模型可见的工具面
- stage 事件按 `(requestId, stage.id)` 覆盖归集，snapshot 与 result 同事实，`creditStatus:"unknown"` 不当 0
- cbc 报的 `input_tokens` 包含已命中缓存的部分，本包会减掉 `cache_read_input_tokens` 再交给 pi（否则 pi 的命中率面板与上下文估计都翻倍）
- 常驻会话没有 reset 接口，所以 pi 侧任何上下文变化都靠"关掉重建"

## 开发

```bash
git clone git@github.com:Young143l/pi-codebuddy.git
cd pi-codebuddy && npm install && npm run smoke
pi install ./            # 本地目录安装不会自动装依赖，所以上一步的 npm install 不能省
```

发版：改代码 → `npm test`（单测 + smoke）→ 提 `CHANGELOG.md` 与 `package.json` 版本 → `git tag vX.Y.Z && git push origin main vX.Y.Z` → `pi install git:github.com/Young143l/pi-codebuddy@vX.Y.Z`。

## 限制

- 模型侧余额只能靠网页账号查询（API Key 只用于模型网关，查不了余额）；本机用量账本仍在 `~/.cache/pi-cbc/usage.jsonl`，界面只显示剩余积分、不做拦截
- `@tencent-ai/agent-sdk` 是 Preview（`unstable_v2_*`），`SessionOptions` 的类型声明落后于运行时；用法按实测写死，版本钉在 `0.3.313`
- 常驻会话自己攒历史，pi 侧的改动它不知道；pi 历史变化时扩展会关掉并重建会话
- Windows 路径与进程终止分支已按平台写，但**未在真机 Windows 上实测**
- 依赖体积 264MB（SDK 自带完整 CLI，不是复用你装的那份）

## 许可

MIT，见 `LICENSE`。
