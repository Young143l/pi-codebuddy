# pi-codebuddy

把 CodeBuddy CLI 接成 [pi](https://github.com/badlogic/pi-mono) 的模型供应商：**pi 负责 agent 循环、工具执行和系统提示词，cbc 只负责出词**。`/model` 里只出现一个入口 `codebuddy/cbc`，具体档位、推理强度、传输通道都在 `/cbc` 里调。

不反代 cbc 的网关，不读也不导出你的登录凭证。工具（read / bash / edit / grep…）全部由 pi 执行，cbc 侧一个工具都不会真跑。

## 装

```bash
pi install git:github.com/Young143l/pi-codebuddy@v2.3.0
```

需要 node ≥ 20 和能访问 npm registry。依赖 `@tencent-ai/agent-sdk` 自带一份完整的 CodeBuddy CLI（约 264MB），**所以你不必再单独装 `@tencent-ai/codebuddy-code`**——本包只用自带那份，版本跟 SDK 一起钉死。

装完自检（不调模型、不花额度）：

```bash
cd ~/.pi/agent/git/github.com/Young143l/pi-codebuddy && npm run smoke
```

六项 PASS 就可用；最后一项 WARN 只代表本机没登录过，见下一步。

## 用

```
/cbc                菜单；从没登录过时会先把你拦在登录页
/model              选 codebuddy/cbc
/cbc login          不想开菜单就直接这条：把登录 URL 打给你，浏览器扫一下
```

登录态靠 SDK 的 `accountInfo()` 确证（实测约 2s，结果缓存 60s）：进会话时在后台确证一次，点登录/登出/账号前再刷新一次。token 在系统钥匙串里，本包不读也不导出。登录 / 登出两项一直在菜单里，绝不按状态隐藏。真撞上认证失败，cbc 那句 `Authentication required…` 会转成人话报错。

| 命令 | 作用 |
|---|---|
| `/cbc` | 菜单：换模型 / 传输通道 / 诊断与账号（动态值只出现在标题行，含实发强度） |
| `/cbc model [id]` | 列可选模型（带倍率、窗口、是否支持工具与图片）/ 切换 |
| `/cbc transport [sdk\|cli]` | 通道：常驻会话 / 每轮一个子进程 |
| `/cbc credit` | 本会话与本机累计额度、当前档实测单价 |
| `/cbc session` | 常驻会话状态：会话 id、递送到第几条、上次重建原因、目录来源 |
| `/cbc account` / `login` / `logout` | 账号信息、登录、登出。两者都先花约 2s 确证登录态：已登录点登录不会重走浏览器，未登录点登出不会发 logout。登出仍需一道确认，会连带清掉本机 cbc 的登录态 |
| `/cbc doctor` | 自检：包内 CLI 路径与版本、可选模型数、通道、shim、生效窗口、强度对照 |

默认模型 `deepseek-v4.1-flash`（倍率 x0.11），默认走常驻会话。**推理强度没有独立开关**：只跟随 pi 的 `/thinking`，该档不支持的强度自动贴合到最近的一个（`xhigh` / `max` 按档位能力开放，不支持的档在 `/thinking` 里根本不出现）。

## 两条通道

`sdk`（默认）：一个 cbc 会话常驻，首轮把 pi 的完整上下文推过去，之后只递增量（工具结果、新消息）。pi 侧一压缩、一 fork、一改分支、一换模型，就关掉重建。

`cli`：每轮重新起一个子进程，全量重放。慢，但不累积任何状态。SDK 拉不起来或本轮超时时会自动回退到它。

同任务实测（自带 CLI 2.191.1，`deepseek-v4.1-flash`，强度跟随 `/thinking`）：

实测强度（同任务，`--thinking max` 与 `high`）：max 与 high 在增量轮上都只要 0.01–0.03 credit，首轮建会话 0.03–0.15。

| 通道 | 合计 credit | 单轮耗时 |
|---|---|---|
| sdk | 0.20 | 3.2 / 2.5 / 2.2 / 1.3 s |
| cli | 0.53 | 3.5 / 4.2 / 4.9 / 5.9 s |

命中率按 `cacheRead / 整段 prompt` 算：增量轮 95%，首次建立轮 38%，单次通道 88%。

## 没有 UI 的设置字段

只有一处入口：`~/.cache/pi-cbc/settings.json`。写了就覆盖默认值，下一轮生效；不写就用默认。

| 字段 | 默认 | 作用 |
|---|---|---|
| `model` | `deepseek-v4.1-flash` | 用哪个 CodeBuddy 模型（正常走 `/cbc model`） |
| `transport` | `sdk` | 通道 |
| `timeoutSec` | 180 | 单轮硬超时；到点回退单次通道，回退那次至少给 60s |
| `images` | `true` | 置 `false` 则任何情况下都不递图；否则按目录 `supportsImages` 自动判定 |
| `lean` | `true` | 置 `false` 则保留 cbc 自己的注入（实测每轮多约 1.6 万 token） |
| `window` / `maxOutput` | 空 | 按档手工覆盖上下文窗口与输出上限，优先于目录值（运行中学到的兜底值自动写在 `learned` 下，不占这两个键） |
| `extraEnv` | 空 | 额外塞给子进程的环境变量 |
| `sdkPath` | 自动 | 指定 SDK 入口。`bin` 与 `budgetTotal` 已废弃（外部 cbc 不参与、总额度不再统计），读到也忽略 |

想要原始数据：`PI_CBC_DEBUG=1 pi ...` 会把 cbc 每轮递回的消息行落在 `~/.cache/pi-cbc/runs/<id>/rows.jsonl`。

调试产物也在 `~/.cache/pi-cbc/`：`usage.jsonl` 每轮一行（含通道与重建原因）、`runs/<id>/` 保留 1 小时的 `tools.json` / `mcp.json` / `calls.jsonl` / `sizes.json`、`catalog-sdk.json` 是从 SDK 拿到的官方档位目录。**注意 `runs/` 里落的是你真实的工具入参与提示词，别提交进 git，要清就 `rm -rf ~/.cache/pi-cbc/runs`。**

## 实现要点

```
pi  ──streamSimple──▶  包内 CodeBuddy CLI（--print --input-format stream-json）
 ▲                              │  系统提示词 = pi 的，cbc 内置工具全关
 │  tool_use                    │
 └──── MCP shim ◀───────────────┘   tools/call 只记录不执行
```

- pi 的活动工具通过一个无依赖的 MCP stdio shim 暴露给 cbc（`mcp__pi__*`），必须 `alwaysLoad: true` 才会进模型可见的工具面
：stage 事件按 `(requestId, stage.id)` 覆盖归集，snapshot 与 result 同事实，`creditStatus:"unknown"` 不当 0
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

- cbc 没有账户级剩余额度接口（CLI 参数、stream-json 元数据、ACP usage、SDK `AccountInfo` 都查过），所以只统计已用、不做拦截；2.1.0 起连手填总额度一并去掉
- `@tencent-ai/agent-sdk` 是 Preview（`unstable_v2_*`），`SessionOptions` 的类型声明落后于运行时；用法按实测写死，版本钉在 `0.3.313`
- 常驻会话自己攒历史，pi 侧的改动它不知道。真出现重复调用或编造工具结果，`/cbc transport cli` 切回单次通道
- Windows 路径与进程终止分支已按平台写，但**未在真机 Windows 上实测**
- 依赖体积 264MB（SDK 自带完整 CLI，不是复用你装的那份）

## 许可

MIT，见 `LICENSE`。
