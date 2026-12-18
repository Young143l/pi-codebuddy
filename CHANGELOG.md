# Changelog

## 2.8.3 - 2026-12-18

修“返回”层级，界面文案整体改英文。

- `/cbc` 主菜单改为 `Model` / `Account`；`Account` 子菜单改为内层循环并加 `↩ Back`：页面内返回回到子菜单，子菜单返回或 Esc 回到主菜单（此前页内返回直接回主菜单）。
- 菜单、通知、`/cbc` 子命令（model / credit / balance / checkin / account / login / logout / doctor）、状态栏、报错与重建原因（账本 `rebuild` 字段）、网页账号/签到模块的提示与错误全部改英文；`Account` 页的登录/登出动作行写成 `→ Sign in web account` / `→ Sign out web account`。
- 模型侧上下文渲染与运行时契约改英文：`[User]` / `[Assistant]` / `[Assistant tool call]` / `[Tool … result]` 标记、图片附注、默认当前轮提示与 `RUNTIME_NOTES`；缺省系统提示词改为 `You are a coding assistant.`。`RUNTIME_NOTES` 参与指纹，升级后首次请求会重建一次（预期）。
- `resolveBudget` 来源名改英文（`manual` / `catalog` / `learned` / `default`）。
- 上游识别用的正则（`looksLikeAuthFail`、签到响应中文匹配）保持不变。
- 三组单测断言同步更新。

## 2.8.2 - 2026-12-18

精简余额与账号显示，只保留剩余积分。

- 余额页（原“余额与用量”）只显示 `剩余积分`（+ 登录有效至 / 错误）；`/cbc balance`、`/cbc credit` 同样只返回剩余积分，不再列本会话、pi 账本、本机 cbc 会话、当前模型实测、今日请求与积分批次。
- “账号”页与 `/cbc account` 去掉“本机累计”，只留 API Key 状态与网页账号状态。
- `/cbc` 菜单标题精简为 `cbc · 模型 · 倍率 · effort`（当前会话 credit 由 pi 状态栏显示）；菜单项“余额与用量”改名“余额”。
- 删除不再使用的 `ledgerSum`、`scanLocalCredit`、`localCreditLines`、`keyLabel`。

## 2.8.1 - 2026-12-18

精简 `/cbc` 的“诊断与账号”菜单：8 项合并为 5 项。

- “用量汇总”与“查余额”合并为“余额与用量”（本地账本 + 网页账号剩余积分/今日请求/积分批次）。
- “网页账号状态”、“账号信息”与“网页账号登录/登出”合并为“账号”页（状态 + 登录/登出动作）。
- 菜单标题去掉 API Key 状态后缀与分隔线；其余项保留：今日签到、环境与自检、刷新模型目录。
- 抽出 `localCreditLines()`，`/cbc credit` 仍返回本地行 + 已登录时附网页积分。

## 2.8.0 - 2026-12-18

模型侧改为 API Key 登录；新增独立网页账号余额/用量查询与手动签到。

- 模型登录只读环境变量 `CODEBUDDY_API_KEY`（`minimalEnv` 白名单透传），中国版默认 `CODEBUDDY_INTERNET_ENVIRONMENT=internal`；删除 SDK 浏览器 OAuth 登录/登出、`accountInfo` 确证与启动后台确证进程；`/cbc account` 改为显示 Key 配置状态与网页账号状态；状态栏提示 Key 是否配置。
- 新增 `extensions/lib/cbc-billing.ts`：独立网页 OAuth（`copilot.tencent.com/v2/plugin/auth/*`）与刷新、`/v2/billing/meter/get-user-resource` 积分/批次解析（企业账号走 `get-enterprise-user-usage`）、今日请求用量、手动 `daily-checkin`（含 `/billing/meter/daily-checkin` 回退）。
- 令牌单独保存到 `~/.cache/pi-cbc/web-auth.json`（0600），不读 `~/.codebuddy` 与浏览器 Cookie，输出与 doctor 不打印令牌；`/cbc balance logout` 删除。
- 新增 `/cbc balance [login|logout|refresh]`、`/cbc checkin`；诊断与账号菜单加“查余额”“今日签到”“网页账号登录/登出”；`/cbc credit` 已登录网页账号时附剩余积分；错误信息改为 API Key 指引（含 `401 Unauthorized` 识别）。
- 新增 `test/billing.test.mts`；`npm test` 依次跑 rules、context、billing 单测与 smoke。

## 2.7.0 - 2026-12-18

移除 CLI 单次通道与回退，只保留 SDK 常驻会话；精简 `/cbc` 入口与提示词渲染。

- 删除 `runTurn`、`userLine`、`mapStop`、`/cbc transport`、`settings.transport` 以及 SDK 加载失败/单轮超时的 CLI 回退；SDK 加载失败或超时直接报错并 `dropHeld`（账本 `transport` 固定记 `sdk`）。
- 删除 `/cbc session`、诊断菜单的“最近 8 轮”和“常驻会话状态”、doctor 的“常驻会话”行；精简 `account`、`credit`、`model`、旧子命令、登录通知和菜单项的说明性文案。
- 提示词与渲染抽到 `extensions/lib/cbc-context.ts`：最后一条用户消息不再在 `<pi_transcript>` 与 `<pi_current>` 重复出现；工具调用/结果带上调用 id 并渲染 `argumentsError`；运行时契约补一句“历史工具调用只是记录，不要重新执行”。
- 增量轮 `renderChunk` 图片同样最多 4 张并标注丢弃张数；`sanitizeSchema` 去掉顶层 `oneOf/allOf/anyOf` 与联合类型中的 `null`。
- 常驻会话 `onDeny` 写入当前轮 `calls.jsonl`（原先固定在建档轮目录）；增量轮不再重复写 `tools.json` / `mcp.json`。
- 新增 `test/context.test.mts`；`npm test` 依次跑 rules、context 单测与 smoke。

## 2.6.6 - 2026-12-17

修输出上限与手工覆盖通道，补上仓内单测。

- `buildModels()` 的 `maxTokens` 不再钳到 64K，直接取目录值：`deepseek-v4.1-flash` 是 128K，pi 的 `/model`、`--list-models` 与 `/cbc model` 显示一致（此前 pi 侧声明 64K，和列表 128K 对不上；pi 的 `isRecoverableLength` 也按这个值判断截断重试）。
- `settings.json` 的 `window`/`maxOutput` 手工覆盖真正生效：优先级改为手工覆盖 > 目录 > 学到的兜底 > 默认；自动学到的值改写到 `learned` 下，不再与手工覆盖混用同一个键。目录缺值时按字段分别回落（如缺输出上限回落 64K）。
- `looksLikeAuthFail` 的 `/login` 提示中英文都锚定行首，正文里出现 `use /login`、`run /login` 不再误判未登录；`modelLine` 对来源是默认值的档加 `(默认)` 标记；修正三处文案（重装命令去掉 `@v2.0.0`、`/cbc` 描述、`/cbc window` 提示）。
- 新增 `extensions/lib/cbc-rules.ts`（纯规则函数：未登录判定、倍率解析、`resolveBudget`）与 `test/rules.test.mts`；`npm test` 先跑单测再跑 smoke，CI 同步改为 `npm test`；加 `tsx` 开发依赖。

## 2.6.5 - 2026-12-17

修三处小缺陷：未登录误判、无产出不重建、SDK 目录刷新后倍率丢失。

- `looksLikeAuthFail` 收紧：删掉裸 `cbc login` 分支（正常回答“在 pi 里运行 /cbc login 即可登录”会被判成未登录并缓存 `confirmed=false`），中文改成整句匹配（“未登录”/“请先登录”这类短指令才算，不认“未登录时会返回 401”），英文认证短语后要求句末标点或结束。
- 空产出抛错前补 `dropHeld("无产出")`：clean 但无内容时游标不再停在旧位置，避免下一轮重发上一条失败消息。
- `parseCredit` 兼容 SDK 目录的 `"x0.29 credits"` 字符串（之前 `refreshCatalog` 用 `Number("0.29 credits")` 得 NaN，SDK 目录合并后把所有 `credit` 覆盖成 `undefined`，导致首轮后模型列表与 `/cbc` 不显示倍率）；`parseCredit` 同时接受数字类型。

## 2.6.4 - 2026-12-16

修 cbc 输出偶尔在最后一行中间多出换行的问题，顺带两处小修。

- 换行根因：包内 CLI 的 `StreamEventConverter` 收到 `finish_reason` 时会先 `content_block_stop` 并把 `textBlockStarted` 置 false；同一尾块的文本走独立的 `output_text_delta` 事件稍后到达，于是它用同一个 index 又发一次 `content_block_start`。翻译层以前见一次 `content_block_start` 就新建一个块，pi 按块渲染成两段，看起来就是行中多了一个换行。
- `cbc-translate.ts`：`content_block_start` 的 text/thinking 如果紧邻上一个同型块，直接接回那一块（不新建）；`finalize()` 再补一遍相邻同型块合并兜底。流式路径和 `assistant` 整块回放路径都覆盖。
- `timeoutSec` 默认值统一为 180s（之前代码里是 300，README 与 `/cbc doctor` 都写 180）。
- `/cbc model <id>` 与菜单换模型后立即 `dropHeld("换档")` 关掉旧常驻会话，不再等下一轮因指纹变化才关。

## 2.6.3 - 2026-12-15

复查补的四处：切走模型关常驻会话、回退通道记对、UTF-8 分块解码、footer 去重。

- `model_select` 切离 codebuddy 时也 `dropHeld("离开 cbc")`：之前只在切进来时关，切到别的模型后常驻 SDK 子进程（几百 MB）还挂在后台，直到切回或退出。
- SDK 加载失败回退单次时账本 `transport` 记成 `cli-fallback`（之前沿用了初始值 `sdk`，账本看通道是错的）。
- CLI 子进程的 stdout/stderr 与 shim stdin 改用 `setEncoding("utf8")`：按 chunk `toString()` 会把跨块边界的汉字劈成替换符或让 JSON 行解析失败。
- `updateStatus` 只在文案真变化时才 `setStatus`；非 cbc 模型下不再每轮重复发清空事件。非 cbc 模型下也顺带清一次。
- 删死代码 `msgHash`。

## 2.6.2 - 2026-12-14

切到别的模型后底栏（footer status）不再挂着 cbc 的状态。

- `model_select` 原来只在**新模型**是 codebuddy 时刷新状态，切走时什么都不做；pi 的 footer 状态是持久的，不显式 `setStatus(key, undefined)` 就一直留着。现在记录 `activeProvider`，`updateStatus()` 在非 cbc 模型下清空状态，`session_start` 与 `model_select` 都无条件走一遍刷新。
- 顺带把 `commitCursor` 挪到「空产出抛错」检查之后，避免 cbc 返回 clean 却无内容时游标提前前进。

## 2.6.1 - 2026-12-14

代码审查后的修正：断流补闭合、中断后游标不错位、未登录误判收紧、`-p` 不再白拉子进程。

- 翻译层在 `finalize()` 里补发没等到 `content_block_stop` 的块：text/thinking 补 `*_end`，tool 补 `toolcall_end`。上游断流/超时/中断时不再是不平衡的事件流，工具参数也不会停在半截 JSON。
- 半截 JSON 的 tool 参数保留 `append()` 已解析出的部分值（`argumentsError` 照写），不再把能用的值清成 `{}`。
- 常驻游标改到「确认这轮 assistant 会进 transcript」之后再提交（`commitCursor`）；abort 分支补 `dropHeld("已中断")`。以前 Ctrl-C 之后下一轮游标错位，白重建或漏发/重发。
- 未登录判定收紧：改用 `looksLikeAuthFail()`，限长度、要求是报错开头或明确让 `login`。以前 `AUTH_FAIL` 里的裸 `authenticat`/`401` 能把「解释 HTTP 401」这种正常回答判成未登录，还把登录态缓存成未登录。
- `session_start` 的后台登录态确证只在有 UI 的模式跑（`ctx.mode !== "print"`），每条 `pi -p` 不再多起一个几百 MB 的子进程。
- 模型条目加 `promptCache: { short: 300, long: 3600 }`，pi 的 cache warming 开始参与；`DEFAULT_MAX_OUTPUT` 32000 → 64000，留出的上下文 room 不再被卡太死。
- 删死代码 `EFFORTS`。

## 2.6.0 - 2026-12-14

登录态改成「后台确证 + 操作前刷新」，删掉目录痕迹判定。

- 移除 `authState()`：那套看 `~/.codebuddy/sessions/` 有没有文件的近似判定彻底删掉（实测不可靠，且上一版靠它藏登录项造成过死锁）。
- 新增 `confirmAuth()`：走 SDK 的 `accountInfo()` 确证，结果缓存在 `confirmed`，60 秒内不重复，同一时刻只跑一个。实测约 2s。
- `session_start` 在当前模型是 codebuddy 时**后台**确证一次，不阻塞首条消息，回来后刷新状态栏；不用 cbc 的会话完全不拉起额外进程。
- 登录态文案改成三态：`已登录：X` / `未登录` / `确证中…`，不再出现「未见登录痕迹」「登录态未确证」这种含糊话。
- `/cbc login`、`/cbc logout`、`/cbc account` 全部复用同一个确证入口；确证本身报错时不再断言未登录（登录流程照走，登出也不被误拦）。

## 2.5.0 - 2026-12-14

修一个自己造的死锁：登出之后没有登录入口。

- **登录 / 登出两项常驻诊断层**，不再按登录态隐藏任何一项。上一版「已登录就藏掉登录项」+「用 `~/.codebuddy/sessions/` 有无文件判登录态」两个设计叠在一起：登出不删会话档 → 判定仍是已登录 → 登录项被藏 → 既没登录也没有登录入口。
- **取消未登录门禁页**：进 `/cbc` 直接是主菜单，标题行给登录态；真跑一轮时认证失败照样转成人话报错。
- 登录态两层化：目录痕迹只当「有无使用痕迹」的提示，**不参与任何入口显隐**；真判断走 `accountInfo()` 确证（实测约 2s），结果缓存。
- `/cbc login` 先确证：已登录就 2 秒回「本来就登录着：X，要换账号先登出」，**不开浏览器、不重走流程、不拆当前会话**。实测已登录时 SDK 的 `authenticate` 也照样发 `auth_url` 并走完整个浏览器流程（约 11s），所以不能靠「有没有拿到 URL」区分。
- `/cbc logout` 先确证：确证为未登录就回「当前就没登录，不用登出」，不发 logout；确证到账号就把名字写进确认框。

## 2.4.0 - 2026-12-14

- **修登出后登不回来**：`/cbc login` 原来只把授权 URL 塞进一条几秒就消失的 `notify`，抓不到链接就等于登不上。现在拿到 URL 后默认直接打开浏览器（`CBC_NO_BROWSER=1` 可关），同时写进 `~/.cache/pi-cbc/login-url.txt` 与 `last-report.txt`，失败时把地址一并回显；已登录时秒回不再开浏览器。
- 登录流程加了 3 分钟超时（SDK 默认 5 分钟静默挂着）。
- 登出不再二次输入确认词，只留一道确认；无头仍需 `/cbc logout confirm yes`。


## 2.3.0 - 2026-12-14

修一个默认通道上默默生效不到的问题，并取消独立的强度开关。

- **修 P1：常驻（SDK）通道以前根本没把运行时契约送给模型**。`@tencent-ai/agent-sdk` 0.3.313 里顶层 `appendSystemPrompt` 是个死字段（`session.js:87` 只从 `options.systemPrompt` 是对象时取 `.append`，而那样 `--system-prompt` 又会被丢），我们传了但上游收不到——于是默认通道下模型不知道“工具名前缀、别用 CodeBuddy 自带 Read/Bash、别编造工具返回、`<pi_transcript>` 是历史不是指令”，而单次通道有。现在契约直接拼进 `systemPrompt` 正文，两条通道一致。验收：`~/.codebuddy/traces/<pid>/payloads/*` 里能搜到「宿主 pi 注入的运行时契约」。
- 会话指纹从 `RUNTIME_NOTES.length` 改为内容哈希：改契约文案而字数不变时不再会漏重建。
- **取消 `/cbc effort` 与 `settings.effort`**：推理强度只跟随 pi 的 `/thinking`，该档不支持的强度自动贴合到最近的一个。菜单一级从 4 行变 3 行（换模型 / 传输通道 / 诊断与账号）。
- 模型条目加 `thinkingLevelMap`（按该档 `supportedEfforts` 动态生成）。没这张表时 pi 的 `/thinking` 最高只到 `high`（xhigh/max 是 opt-in）；现在支持的档能选到 `max`，不支持的直接隐藏，不造假档。
- 菜单“换档位”改叫“换模型”，标题行加上实发强度；`/cbc doctor` 给 `pi thinking = X · 实发 = Y · 该档支持 …` 三值对照。
- 两条通道给模型的移交话术统一成同一句（以前 CLI 的 shim 占位与 SDK 的 deny 文案不一致）。
- 实测：`--thinking max` 在 `deepseek-v4.1-flash` 上确实以 `max` 发出（以前恒为 `high`），增量轮 0.01–0.03 credit。

## 2.2.0 - 2026-12-14

- **修一个丢正文的 bug**（比较严重）：cbc 以整块 `assistant` 行递回（本轮没有增量 `stream_event`）时，翻译层只发了 `content_block_start` / `content_block_stop`，而正文是靠 `content_block_delta` 填的——结果那一轮留着一个**空 text 块**，模型说了什么全丢；工具调用同理会丢参数。现在兜底路径会补上完整 delta。未登录时 cbc 就是一整块递回，所以那个提示以前被默默吞掉了。
- **登录态门禁**：`/cbc` 开头先判。只看 `~/.codebuddy/sessions/` 有没有会话档（纯目录存在性，不读任何文件内容），没登录过就直接进“现在登录 / 看自检”页；token 在系统钥匙串里，本包不碰。
- **认认证失败**：未登录时 cbc 会把 `Authentication required…` 当**正常回答**递回来，现在识别这类文案，当成错误抛出并写明“跑 /cbc 登录”，同时记下状态；任何一轮成功自动清除。
- `local_storage/entry_*.info` 不能当登录凭据（实测没登录也能拉到目录缓存），从判定信号里去掉。
- 菜单“推理强度”标题与选项里显示 `auto` 此刻到底解成了什么（例如 `auto = high`），不再让人猜。
- 新增 `PI_CBC_DEBUG=1`：把本轮 cbc 递回的原始行落在 `~/.cache/pi-cbc/runs/<id>/rows.jsonl`，排“为什么没输出”这类事用。
- 状态栏未登录时显示 `cbc 未登录 · 跑 /cbc 登录`；`/cbc doctor` 多一行登录态与上次认证错误。

## 2.1.0 - 2026-12-14

去掉总额度这一整套，`/cbc` 菜单重排。

- **删 `budgetTotal`**：cbc 拿不到账户级额度，任何“剩多少 / 还能跑几轮”都是假数。额度页改成纯用量（本会话 / pi 账本 / 本机累计 / 当前档实测单价），状态栏不再显示“余 X/Y”，`/cbc budget` 只回一句说明。老 `settings.json` 里留着该字段也不报错（读到忽略）。
- **菜单重排**：一级 4 行（换档位 / 推理强度 / 传输通道 / 诊断与账号），选项文本全静态，版本、当前档、通道、已用 credit 全部移到标题行；用量与轮次、会话状态、doctor、账号三件套降到诊断层，登出到底部并加分隔行；只读页末尾给一个真的“↩ 返回”项；通道与强度补上当前项 `▶` 标记。
- **修超时分枝永不回退**：原先用 `tr.stats.rows > 0` 判“已输出”，而 cbc 几十毫秒就会先报 `system/init` 与 `usage_update` 行，等于超时永远报错而不回退。改成只看 `output.content` 是否为空，并给回退那次至少 60s 独立预算（不然拿同一个已经用满的 timeout 卡单次，必定再超时）。
- **修其余四隐患**：`catch` 里误读未声明的 `physical`（会撞 TDZ 导致那一轮挂住）→ 改用 `selectedModel()`；「重读模型目录」改名「刷新档位目录」且真去调 `getAvailableModelsRaw()`；`/cbc account` 与上下文超限报错里指向已删命令的文案改对；目录缺失时 `/cbc doctor` 说明窗口取的是 200K 保守值；强度选项写清“选不支持的值会被贴合”。
- 轮次明细行瘦身：`17:42 cli-fallback 0.08cr 3.8K漏·3.1K中→104出 8.9s toolUse ←超时回退`。

## 2.0.0 - 2026-12-14

不再使用外部安装的 `cbc`：CodeBuddy CLI 随包自带，朋友零前置。

- **只用包内 CLI**。`@tencent-ai/agent-sdk` 本身就带一份完整的 `@tencent-ai/codebuddy-code`（2.191.1，入口 `cli/bin/codebuddy`），本包固定用它；`PATH` / fnm / homebrew 那套探测全部删掉，`settings.bin` 废弃。好处是版本跟 SDK 一起 pin，行为唯一，不需要事先 `npm i -g @tencent-ai/codebuddy-code`。没登录过在 pi 里跑 `/cbc login` 即可。
- CLI 启动方式改成 `process.execPath + 入口脚本`，不依赖 shebang 与 `.cmd` 包装。
- Windows 修正：`PATH` 按 `path.delimiter` 切（已删），`detached` 与负 PID 进程组终止仅在非 win32 使用。仍未在真机 Windows 上实测，有问题开 issue。
- 删掉 `loadSdk` 里指向 `/tmp` 的开发机候选与 `PI_CBC_DEV_SDK` 后门；SDK 路径只由 `settings.sdkPath` 覆盖。
- 新增 `scripts/smoke.mjs`：`npm run smoke` 六项零额度自检（包内 CLI 在位 / `--version` / `--help` 档位清单 / MCP shim 握手与工具面 / SDK 入口 / 官方档位目录）。没登录时最后一项只 WARN。
- 新增 `.github/workflows/ci.yml`（`npm ci` + `npm run smoke`）、`LICENSE`（MIT）、提交 `package-lock.json` 固定间接依赖。

## 1.1.0 - 2026-12-14

设置面精简，代码约 −170 行。默认值写定，需要人选的只留四件事。

- 砍掉 `/cbc budget`：cbc 本来就拿不到账户级总额度，手填与「耗尽报错自动回填」都没意义了。现在只显示已用（本会话 / pi 账本 / 本机累计）；额度耗尽仍原样抛出 cbc 报错，不再写设置。
- 砍掉 `/cbc window`、`/cbc images`、`/cbc lean`、`/cbc timeout` 四个开关与菜单行。窗口与输出上限一律取 SDK 官方目录（`getAvailableModelsRaw`）；图片按目录 `supportsImages` 自动判定；注入剥离写死开启（实测每轮省约 1.6 万 token）；单轮超时写死 180s。
- 上述四项以及 `sdkPath` / `bin` / `extraEnv` 保留 `settings.json` 字段读取：写了就覆盖默认值，没有 UI。`/cbc <已取消项>` 会回一行“该设置已取消，需要请写字段 <名>”然手给出当前生效值，不静默失败。
- `/cbc` 菜单从 14 行缩到 5 行：额度与最近轮次 / 选档位 / effort / 通道 / 自检与账号；会话状态、账号三件套、重读目录、doctor 降到二级。
- 额度页去预算表；`/cbc doctor` 多一行当前生效的上下文窗口与来源。
- 老 `settings.json` 不需迁移：被删字段读到就忽略。

## 1.0.1 - 2026-12-14

- 修 `usage` 口径：cbc 报的 `input_tokens` 包含已命中缓存那一段，而 pi / Anthropic 语义里 `input` 是未命中部分。之前直接透传，pi 算 `promptTokens = input + cacheRead` 时把上下文算了两遍：缓存命中率面板只剩真实值的一半（实测真实 97% 被显示成 49%），`totalTokens` 翻倍导致 pi 高估上下文占用、提前触发自动压缩。现在 `input = input_tokens - cache_read_input_tokens`，账本新增 `rawIn` 存整段大小。
- 影响范围：仅记账与统计字段，不影响回复内容与工具行为。`/cbc credit` 的实测单价（`measuredRate`）兼容新旧两种口径的账本行。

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
