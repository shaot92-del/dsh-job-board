# DSH 0.3.0-rc.2 → rc.4 更新对 @wfcj/dsh-job-board 2.10.2 的兼容性审查

- 审查人：compat-reviewer（独立只读审查；本会话未修改任何插件源码、DSH 安装目录或 profile 文件，未重启进程，未 push/tag/publish）
- 审查时间：2026-12-18 20:02–20:18（Asia/Shanghai）；运行中宿主为 rc.4（19:57:14 `--updated` 重启）
- 审查对象：`@wfcj/dsh-job-board` 2.10.2（worktree `<AUDIT_WORKSPACE>/dsh-job-board-remediation-20261217` HEAD `5b89989`；安装副本 `%USERPROFILE%\.dsh\profiles\desktop\node_modules\@wfcj\dsh-job-board`，与 `profile-b` 同名路径内容一致）
- 本报告唯一写入文件：`<AUDIT_WORKSPACE>/release-evidence-2.10.2/lead/dsh-rc4-compat-review.md`
- 说明：本审查**没有修复任何代码**；以下所有"建议"均为待办建议，不代表已落地。

---

## 0. 结论摘要

| 项 | 结论 |
|---|---|
| 阻断级风险 | **无**（0 项） |
| 中级风险 | **无**（0 项） |
| 低级风险 / 需留意 | 2 项：① 历史文档/脚本中"`/api/board/ui/doctor` 免鉴权"的表述与桌面宿主实际行为不符（插件路由未显式声明 `auth: 'anonymous'`，桌面 Host 默认 `required`）；② `package.json` 无 `engines.dsh` / `peerDependencies` 上界声明（不影响本次加载，只是没有版本门禁） |
| 2.10.2 在 rc.4 上是否实际加载并工作 | **是**：rc.4 宿主进程 `pid 47072` 已 `module imported` → `apply start` → `ready`；安装清单校验 `ok checked=4`；**38 条** `/api/board/ui/*` 路由注册成功、无降级；**14 个** board 工具 + **4 个** shell 工具注册；`caps reported ok=true`；lead 侧 `board_status`/`board_list` 在本会话（rc.4 宿主）正常返回 |
| 2.10.2 是否可发布 | **可以发布**。rc.2→rc.4 在插件触及的契约面上**没有发现破坏性变化**；不存在发布前必须修的 rc.4 兼容问题。建议把"医生端点鉴权口径"与"engines/peer 声明"作为可选的文档/清单改进，而非发布阻断 |
| 是否需要改 engines/peer | **非必须**。若要加，需按宿主 `engines.dsh` 的语义选择兼容区间并真机验证一次安装/升级路径（本审查未验证具体区间语法，见 §6） |
| 是否需补测试/文档 | 建议补：文档/升级脚本修正 `ui/doctor` 鉴权口径（或明确它只对带桌面会话凭据的 GUI 可用）；补一条 rc.4 真机冒烟记录（路由数/工具数/`caps ok`/UI 面板）；其余无需 |

**401 / 404 定性（核心问题）**：`http://127.0.0.1:11799/api/board/ui/doctor` 无凭据访问返回 `401 unauthorized`（body 纯文本 `unauthorized`，`Cache-Control: no-store`）是 **Desktop Host 的 `dsh-host-webserver` 默认鉴权（`auth ?? "required"`）在 `webserver/authorize` 拦截的结果**，不是插件 UI guard 的 403，也**不是 rc.4 新引入的**：`dsh-host-webserver`、`dsh-client-connection`、`dsh-host-authentication-desktop`、`dsh-host-authentication-token` 四个包在 rc.2 与 rc.4 之间除 `package.json` 版本字段外**逐字节相同**。`11800` 返回 `404 Not Found`（`text/plain` `not found`，`Cache-Control: no-store, private`，`X-Content-Type-Options: nosniff`）来自同一宿主进程（同一个 `pid 47072`）的另一个非插件路由监听；该端口上不注册插件路由，404 属正常现象。详见 §4。

---

## 1. 已验证的运行态事实（rc.4 生效证据）

### 1.1 进程与版本

| 证据 | 值 | 来源 |
|---|---|---|
| 桌面主进程 | `DeepSeek Harness.exe` pid **7760**，启动 `2026-12-18 19:57:14`，命令行含 `--updated` | `Win32_Process`（lead 复核一致） |
| Host 子进程 | `node`/宿主 pid **47072**，启动 `19:57:15`，命令行 `--expose-internals "...\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\index.js" "...\app.asar\dsh" %USERPROFILE%\.dsh\profiles\desktop "...\resources\runtime\primary-runtime" ...` | `Win32_Process` |
| Host 监听 | `127.0.0.1:11799` 与 `127.0.0.1:11800`，OwningProcess 均为 **47072** | `Get-NetTCPConnection -State Listen` |
| Board 本体 | `python.exe` pid 23080，监听 `0.0.0.0:8965`（12/16 12:42 启动，独立于 DSH） | 同上 |
| 桌面版本 | `resources\runtime\primary-runtime\runtime.json`：`desktopVersion: 0.3.0-rc.4`、`node: 24.22.3`、`pnpm: 11.28.5`、`python: 3.12.14`；`resources\runtime\versions.json` 同步 | 文件读取 |
| CLI 版本 | `resources\runtime\cli\bin\dsh.cmd --version` → `0.3.0-rc.4` | 执行输出 |
| asar 内版本 | `app.asar` 根 `package.json`：`@deepseek-ai/dsh-desktop` `0.3.0-rc.4`，`dshBuildCommit 63fc956a03bd0f5959dc06614651ee8016a6b53e`；`dsh/package.json` → `@deepseek-ai/dsh-desktop-runtime 0.3.0-rc.4`；`@deepseek-ai` 下共 **391** 个包；cordis `4.2.1`、schemastery `3.20.1`、cosmokit `1.10.1` | asar 头解析读取 |
| 更新包 | `%USERPROFILE%\AppData\Local\@deepseek-aidsh-desktop-updater\pending\`：`update-info.json` → `fileName: deepseek-harness-0.3.0-rc.4-win-x64.exe`、`isAdminRightsRequired:false`；exe 312,770,288 B，mtime 19:56:38 | 目录/文件读取（lead 初查路径为 `@deepseek-aisd-desktop-updater`，实际以 `ls` 为准为 `@deepseek-aidsh-desktop-updater`） |

### 1.2 插件 2.10.2 在 rc.4 宿主上的加载证据（`_runtime.log`）

桌面 profile 安装副本 `_runtime.log`（14,125 B，mtime 20:07:22，日志内部为 UTC）共 183 行，首行 `2026-12-18T00:39:30.717Z`，末行 `12:07:22.523Z`。一次完整生命周期如下（均为插件 `lib/index.js` 的 `trace()` 输出，时间已换算为 Asia/Shanghai = UTC+8）：

**更新前（rc.2 宿主，旧 pid 25396）**
- `00:47:57Z → 08:47:57` `module imported`
- `00:48:00Z → 08:48:00` `apply start pid=25396`；`install-manifest: ok checked=4`；`ensureManifest: ok=true action=ok`；`shell tools registered (4)`；`tools registered 14`；`agent/created listener bound on root ctx`；38 条 `route registered /api/board/ui/*`；`ready`
- 00:39–11:48 每 10 分钟 `caps reported ok=true machine=host shell=true took≈11ms`
- `11:56:42.550Z → 19:56:42` `dispose start resources=71` → `dispose released resources=71` → `dispose done`（旧宿主于更新时卸载插件）

**更新后（rc.4 宿主，新 pid 47072，19:57:15 启动）**
- `11:57:19.080Z → 19:57:19` `module imported`
- `11:57:21.968Z → 19:57:21` `apply start pid=47072`
- `11:57:21.971Z` `install-manifest: ok checked=4`；`.972Z` `ensureManifest: ok=true action=ok`；`.977Z` `shell tools registered (4)`；`.978Z` `tools registered 14`；`agent/created listener bound on root ctx`；`.979Z` `agent/created 订阅完成`；`.993Z` `ready`
- 38 条 `route registered /api/board/ui/*`（末条 `/api/board/ui/pet.png` 于 `.993Z`）；**日志中无任何 error / degraded / 失败标记**
- `11:57:23.695Z` `caps reported ok=true … took=258ms`；随后 12:00、12:02、12:07 多次 `caps reported ok=true machine=host shell=true`，末条 `12:07:22.523Z`
- 新会话注册工具：11:57:31（`session-01e3294a…`）、11:58:38、11:58:49、11:58:58、12:00:05、12:02:17、12:07:02（本审查会话 `dd09c564…`：`tools registered 14 (agent:dd09c564…)` + `agent shell tools registered (4)`）

**lead 侧功能证据（来自 lead 消息，未由本审查重复执行）**：rc.4 宿主下本会话调用 `board_status` 返回 `待办 2 · 进行 0 · 完成 482 · 打回 16 · 状态更新于 3 秒前`，`board_list` 返回 `bd-s9hgi8-d213 done remote-a` —— 说明工具注册与 board 状态读取正常。

**结论（已验证）**：rc.4 宿主（pid 47072）上 2.10.2 被正常导入、`apply()` 执行完成、cleanup 释放旧资源（71→0）、安装清单校验通过、38 路由 + 14 工具 + 4 shell 工具全部注册、caps 上报成功。`profile-b` profile 路径下同名副本的 `package.json` 版本、文件哈希与 `_runtime.log` 字节数与最后 4 行均与 `desktop` 一致。

### 1.3 安装副本与候选源码一致性（已验证）

| 文件 | 哈希前缀 / 值 | 说明 |
|---|---|---|
| worktree `package.json` | `version: 2.10.2`，`name: @wfcj/dsh-job-board` | — |
| worktree vs 安装副本 `lib/index.js` | SHA256 前缀 `BB7ED4664FB5`（两边一致） | 运行中的即候选源码 |
| worktree vs 安装副本 `lib/client.js` | SHA256 前缀 `CA3D74689668`（两边一致） | — |
| 安装副本 `install-manifest.json` | 11,399 B，mtime 12-18 08:36:51 | 内容校验见 §2.7 |
| worktree `git status` | 仅 `?? docs/audit-2.10.2/`（未跟踪），无改动 | HEAD `5b89989` |

---

## 2. rc.2 → rc.4 在插件触及面上的变化

方法：从 npm registry 拉取 `@deepseek-ai/<pkg>` 的 `0.3.0-rc.2` 与 `0.3.0-rc.4` tarball，内存解包逐文件 SHA256 对比（`%TEMP%\compat-diff\pkgdiff.cjs` 等只读辅助脚本，不写入仓库）；离线侧用 asar 头解析直接读运行中 `app.asar`。**限制**：定向对比了约 30 个与插件面相关的包，未对 391 个包逐一穷尽；rc.4 的发布说明（changelog）离线不可得——`app.asar` 内 `dsh/docs/upgrade-guide/` 只有 `v0.3.0-rc.2`（chat-tools、computer-use-skill、cua-default-enabled、cua-native-cleanup）等条目，**没有 rc.3/rc.4 的升级指南条目**，故 rc.4 变化结论以包级代码 diff 为准，不引用未见的官方 release notes。

### 2.1 包级对比结果

**A. 插件直接相关、rc.2→rc.4 逐字节相同（仅 `package.json` 中版本字段不同）**

| 包 | 对插件面的意义 |
|---|---|
| `dsh-host-webserver` 0.3.0-rc.2 = rc.4 | `ctx.webServer.register` 契约、`auth` 默认值、401 响应体、重复路由报错全部不变 |
| `dsh-client-connection` 0.3.0-rc.2 = rc.4 | IPC/HTTP 准入、`webserver/authorize` 挂钩、trusted-host 校验、共享通道 404 不变 |
| `dsh-host-authentication-desktop` 0.3.0-rc.2 = rc.4 | 桌面私有凭据 `dsh-desktop-session` Cookie 校验不变 |
| `dsh-host-authentication-token` 0.3.0-rc.2 = rc.4 | 浏览器登录 token 鉴权不变 |
| `dsh-plugin-manager` 0.3.0-rc.2 = rc.4 | 插件安装/清单/兼容版本拒绝逻辑不变 |
| `dsh-app-boot` 0.3.0-rc.2 = rc.4 | 启动/加载 profile、`loadProfileDirectory` 不变 |
| `dsh-api-gateway` 0.3.0-rc.2 = rc.4 | 路由/网关闭不变 |
| `dsh-settings` / `dsh-session` 0.3.0-rc.2 = rc.4 | 设置/会话服务不变 |
| `dsh-web` 0.3.0-rc.2 = rc.4 | 静态前端入口不变（`dsh-web-app` 有变，见 B） |
| `dsh-client-script-realm` / `dsh-client-script-realm-iframe` 0.3.0-rc.2 = rc.4 | 脚本 realm / iframe 契约不变（本插件不使用 iframe） |
| `dsh-client-ui-chat` / `dsh-client-ui-settings` 0.3.0-rc.2 = rc.4 | 仅版本字段不同 |
| `cordis` **4.2.0 → 4.2.1** | npm 两版逐文件对比：仅 `package.json` 不同，生命周期/注册实现无变化 |
| `schemastery` 3.20.0 → 3.20.1 / `cosmokit` 1.10.0 → 1.10.1 | 同上，仅 `package.json` 版本字段不同（本插件也不直接 import） |

**B. 有实际内容变化的包（均与插件当前用法无交集）**

| 包 | 变化内容 | 对插件影响 |
|---|---|---|
| `dsh-cordis-client-runner` | `src/client/slot-catalog.ts` **纯新增 49 行**：新增 keyed slot `app-cast.overlay`（`shell.overlay` 的 app-cast 预览浮层）；既有 slot 未删未改（rc.4 目录中 `key: 'main'` 在 L4204、`key: 'sidebar.panellist'` 在 L6537 仍存在）；`lib/client.js` 体积 514,423→516,569 B（构建产物随源码） | 无。插件用的 `sidebar.panellist`、`main` slot 仍存在且签名未变 |
| `dsh-cordis-host-runner` | `lib/index.js` 1,179,030→1,182,153 B，diff 集中在 `SERVICE_API`/`TYPE_API` 目录：新增 `appCastOverlays.register`；`userQuestions` 新增 `@Remote watchTimeout`/`holdTimeout`，`askTimed` 改为带可选 `timeoutMs: never` 的重载；`AskUserQuestionRequest` 类型调整；工作目录文档微调。cordis 加载/插件注册/host 生命周期代码无变化 | 无。不涉及 `tools.register`、`webServer.register`、`inject`、生命周期 |
| `dsh-api-remotes` | `lib/client.js` 新增 `userQuestions/holdTimeout`、`userQuestions/watchTimeout` 两个 remote 方法定义（与 host runner 的 ask 超时功能对应） | 无 |
| `dsh-client-ui-tool` | 仅 `terminal-card-model.ts`（终端卡片模型）改动 + 版本构建戳；`lib/client.js` 175,228→175,295 B | 无（插件工具结果走通用卡片，非终端卡片改动面） |
| `dsh-client-ui-sidebar` | `lib/client.js` 45515 B 字节数不变；唯一差异是构建戳字面量 `0.3.0-rc.2-7196f87` → `0.3.0-rc.4-63fc956` | 无 |
| `dsh-client-ui-settings-general` | `lib/client.js` 102080 B 不变，1 行差异（构建戳） | 无 |
| `dsh-client-modules` | `lib/index.js` 62151 B 不变；**唯一差异 `const commit = "7196f87"` → `"63fc956"`**（构建提交号） | 无。`dsh.client` 解析/加载实现未变 |
| `dsh-web-app` | `package.json` 内各 `@deepseek-ai/*` 依赖版本号统一从 rc.2 升 rc.4；`presets/chat.patch.yml` 1131→1455 B：新增 `optional-working-directory-context`（`required:false`）与 `tool-registry-native`（`allow: [web_search, web_fetch]`）；README 更新 | 无。预设变更只影响默认 chat preset 的插件行；插件注入 `team` 行由 profile patch 独立控制 |
| `dsh-tools` / `dsh-agent-loop` | 仅 README/README.zh/README.i18n 变更（README.md 2247/2634 B 包仅文档差异）；`dsh-tools` 包共 72 文件、`dsh-agent-loop` 38 文件，`lib/index.js` 均与 rc.2 相同 | 无。`ctx.tools.register`、`ctx.agentLoop` 服务实现不变 |

### 2.2 Cordis / host 插件注册与生命周期

- `cordis` 4.2.0→4.2.1 只改版本字段；`@deepseek-ai/cordis-plugin-{group,include,loader}` 1.2.1、`cordis-plugin-timer` 1.3.1 在 asar 内为 rc.4 自带；`dsh-cordis-host-runner` 的实现差异只在 API 目录。
- 插件 `lib/index.js` 第 329 行 `export const name = '@wfcj/dsh-job-board'`；第 1140 行 `export function apply(ctx, config = {})`；第 1483/2988/3029/3081 行经 `ctx.tools.register` 注册；第 5809 行 `ctx.inject(['cli'], …)` 注册 CLI 子命令；第 5937–5943 行用 `ctx.effect` + `ctx.on('dispose', cleanup)` 统一释放（dispose 日志证实 rc.4 上 71 个资源全部释放）。
- 运行日志证实 rc.4 下 `apply` → `ready` → `dispose` 完整链路正常。

### 2.3 client bundle 契约（`package.json` `dsh.client` / 导出 / React / iframe / 全局注入）

- 候选 `package.json` 的 `dsh` 字段（已验证）：`{"bundle":{"patch":"./cordis.patch.yml"},"client":{"platform":"web","immediately":true,"inject":[]}}`；`exports` 含 `.`、`./client`、`./shell`、`./package.json`、`./cordis.patch.yml`。
- `dsh-client-modules/lib/index.js` rc.2→rc.4 **仅构建 commit 常量变化**，对 `dsh.client.platform/inject/external/immediately` 的解析与校验实现未变；`dsh-client-modules/lib/client.js` 的模块加载器形态 `window.__ModuleLoader__.load({id, factory: require => {...}})` 未变。
- 插件 `lib/client.js`（5151 行）第 11–17 行：`window.__ModuleLoader__.load({ id: '@wfcj/dsh-job-board', factory: (require) => { const React = require('react'); …`，**只 `require('react')`**；不使用 iframe、不 import 任何 `@deepseek-ai/*`。
- rc.4 的 `slot-catalog.ts` 仍含 `main`（L4204）与 `sidebar.panellist`（L6537）；插件第 5050 行 `ctx.slots.inject('sidebar.panellist', …)`、第 5057 行 `ctx.slots.inject('main', …)` 对应的 slot 键存在。
- 全局：插件 client 第 616 行读取 `window.__DSH_UI_SESSION__ || window.__dsbUiSession`，第 625 行 `fetch(API+'/session', {cache:'no-store', credentials:'same-origin'})` 获取 UI 会话 token，之后第 652/664 行 `getJson` 走同源 fetch。**未验证**：rc.4 前端是否仍注入 `window.__DSH_UI_SESSION__`、以及本插件侧栏面板/主视图在 rc.4 Electron 渲染器内的实际渲染效果（本审查没有操作 GUI，只读探测无法带会话访问；需真机打开面板确认，见 §6）。
- 结论：client 契约面无破坏性变化；`dsh-client-ui-sidebar`、`dsh-client-ui-settings-general`、`dsh-client-modules` 客户端相关改动均只有构建戳。

### 2.4 工具与路由注册

- `dsh-host-webserver` 逐字节未变：`ctx.webServer.register(route)` 支持 `kind: 'exact'`（插件 38 条路由全部用 exact）；重复路由报 `webserver: duplicate ${kind} route "${path}"`（插件 5679 行按 `/duplicate .* route/i` 降级为 `degradedRoutes`）；`register()` 返回 disposer。
- rc.4 上插件实际注册 **38 条**路由（`route registered /api/board/ui/*`，含 `/api/board/ui/doctor`、`/api/board/ui/summary`），`ready` 无 degraded。
- `dsh-tools`、`dsh-agent-loop` 代码未变；rc.4 日志显示 14 个 board 工具 + 4 个 shell 工具（`sh_list`/`sh_read`/`sh_run`/`sh_write`）注册成功；lead 实测 `board_status`/`board_list` 返回正常。本会话系统工具清单里亦含全部 `board_*` 工具。
- 结论：无变化、无风险。

### 2.5 HTTP 鉴权 / 来源校验 / CORS / header 策略

**rc.4 侧相关实现（已从 asar 读取源码）**

- `dsh-host-webserver/lib/index.js`：
  - L653–655 `authPolicy(auth, request) { return typeof auth === "function" ? auth(request) : auth ?? "required"; }`
  - L656–663 `authorize()`：`policy === "deny"` → 403；否则 `this.ctx.bail(this, "webserver/authorize", request, policy) ?? (policy === "anonymous" ? {kind:"allow"} : {kind:"deny", status: 503})`
  - L501–506 HTTP 请求先 `authorize(request, responder.auth)`，被拒则 `res.writeHead(admission.status, { "Cache-Control": "no-store" }); res.end(admission.status === 401 ? "unauthorized" : admission.status === 503 ? "authentication unavailable" : "forbidden")`，不会进入插件 handler
  - L509 `responder.handler(req, res, admission.peer)`
  - L378–385 `register(route)`（重复抛错、返回 disposer）；L650–652 `responderFor(pathname)` 先 exact、再最长 prefix、再 fallback
  - `README.md` L63–77 亦说明：裸 handler 默认 `required`；`anonymous` 路由仍需 active Connection
- `dsh-client-connection/lib/index.js`：
  - `ctx.on("webserver/authorize", (request, policy) => { … if (!this.isTrustedRequest(facts)) return {kind:"deny", status:403}; if (policy === "anonymous") return {kind:"allow"}; const admission = this.authentication.authenticate(facts); … })`（L385–403 区间）
  - L454 / L512：未匹配的 RPC / 共享通道 Fetch 返回 `new Response("not found", {status:404})`
- `dsh-host-authentication-desktop/README.md`：桌面 Host 使用 Electron 主进程与 Host 之间的私有内存凭据，`dsh-desktop-session` Cookie 与之匹配才放行；重复/畸形/不匹配 cookie 被拒。

**观察到的 rc.4 实际响应（只读探测，未携带任何 Cookie/token）**

| 目标 | 方法/路径 | 结果 |
|---|---|---|
| 11799 | `GET /api/board/ui/doctor`、`/api/board/ui/summary`、`/api/board/ui/session`、`/api/board/status`、`OPTIONS /api/board/ui/doctor`（带 `Origin: http://127.0.0.1:11799` + `Access-Control-Request-Method: GET`） | 全部 **401 Unauthorized**；响应头 `Cache-Control: no-store`；body 纯文本 `unauthorized`（`u n a u t h o r i z e d` 字节） |
| 11799 | `GET /` | 401，text/html "Connect to this Host" 登录页（CSP `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'`；`Referrer-Policy: no-referrer`；`X-Content-Type-Options: nosniff`；提示 "Use one of the methods below to sign in / Open the app / Enter a login token or link …"） |
| 11800 | `GET /`、`/api/board/ui/doctor`、`/api/board/ui/summary`、`/api/board/status`、`/healthz` | 全部 **404 Not Found**；`Content-Type: text/plain`，body `not found`；`Cache-Control: no-store, private`；`X-Content-Type-Options: nosniff` |
| 8965 | `GET /health` → 401 `{"error":"unauthorized","hint":"这个板子开了鉴权，读写请求都必须带 x-board-token 头"}`；`GET /api/health` → 200 `{"ok":true}`；`GET /status`、`/api/status` → 401 | board 本体自己的 token 鉴权（正常） |

**插件侧 ui guard（rc.2、rc.4 相同代码）**：`lib/index.js` L5578–5624 `uiGuard(req)`：Host 必须 loopback 且 Origin 与 Host 一致；非 loopback socket 需 `uiAllowedHosts`；非 GET 或 socket 请求须带 `x-board-ui-session` 等于进程内 `UI_SESSION_TOKEN`（L5607–5608；token 来自环境变量 `DSH_UI_SESSION_TOKEN` 或 `randomBytes(16)`，L5565）；写路径还须 `x-dsh-team-ui: 1` + JSON。被拒时 L5647–5657 返回 **403** `{"ok":false,"error":"forbidden","why":…}`，并在 60s 节流下写 trace `ui guard 拒绝 <method> <url>：<why>（Host=… Origin=…）`。**它与宿主 401 是两个不同的拦截层**。

**CORS**：插件未自行注册 OPTIONS/预检；实测 rc.4 下对 `/api/board/ui/doctor` 的 OPTIONS 预检在宿主鉴权层即被 401 拦截。插件面板运行在 GUI 同源上下文，走 same-origin fetch，不依赖跨域 CORS 头；rc.2→rc.4 webserver/connection 没变，行为一致。

**历史先例核对（是否 19:57 前已有 401）**
- 插件从未在 `webServer.register` 中声明 `auth` 字段（`git log -S` 对 `auth`/`anonymous` 无命中；两个 profile 与 worktree 的 `_runtime.log` 中 `ui guard` 历史拒绝全部是插件自身对**非 loopback peer** 的 403：`2026-12-17T01:25:36.240Z ui guard 拒绝 GET /api/board/ui/session：peer（Host=127.0.0.1:2980 Origin=）` 等 3 条，无一条是对 401 的记录）。因此从历史日志只能证明"插件 handler 被外层宿主挡在 401 时不会留下 trace"，不能证明历史上某个时刻 `ui/doctor` 曾对匿名 HTTP 返回 200。
- `handoff-dsh-job-board-2.6.12.md` L42、L72 与 `scripts/deploy/upgrade-worker.ps1` L138（`Invoke-RestMethod "http://127.0.0.1:$p/api/board/ui/doctor"`，外层 `try/catch` 失败仅提示"未检测到（可能没开）"）、L314（提示"复查 GET …/ui/doctor — version 应为新版"）都建立在"`/api/board/ui/doctor` 免鉴权"的旧口径上；`release-evidence-2.10.2` 下未找到 doctor 匿名 200 的 Http 响应记录（仅有 UI walkthrough 日志提及 doctor 字样）。`upgrade-worker.ps1` 这个探测在桌面 Host 上失败会被 `catch` 吞掉，不影响升级流程，但会打印"运行中 DSH：未检测到"。
- 结论：**401 不是 rc.4 鉴权变化引入**（相关四个包逐字节相同）；它是桌面 Host 在更早就生效的默认 `required` 策略，只是旧文档基于非桌面/早期环境的经验写成"免鉴权"。**"doctor 免鉴权"这一旧口径在桌面版 rc.4（很可能在 rc.2 亦然）不成立**；用带桌面会话凭据的 GUI 或测试夹具直调插件 handler 不受影响。是否在 rc.2 实测过匿名 200：**无证据，无法追溯**（未在本审查中回滚验证）。

**11800 端口的定性**：同一 Host 进程 47072 的第二个 loopback 监听；该端口对任意路径（含插件路由 `/api/board/ui/doctor`、`/api/board/ui/summary`、`/api/board/status` 与 `/healthz`）统一返回 `text/plain 404 not found`、`Cache-Control: no-store, private`、`X-Content-Type-Options: nosniff`；不注册、也不代理插件的 `/api/board/ui/*` exact 路由。它属于宿主内部的共享通道/文件响应类端点（最相近的响应形态是 `dsh-client-connection` 未匹配时 `Response("not found",{status:404})` 与 `dsh-api-session-controller` 媒体文件 404 的 header 组合），**精确的监听归属未在本次审查中完全定位（标注：推断/未完全验证）**；但"11800 上找不到插件路由 → 404"是预期行为，不是故障，也与 rc.4 无关（`dsh-client-connection`、`dsh-api-session-controller` 的该路径代码在 rc.2/rc.4 无变化）。

### 2.6 配置 schema / `cordis.patch.yml` 行为

- `schemastery` 仅 3.20.0→3.20.1 的 `package.json` 版本差异；cordis 4.2.1 同上 → 配置校验/加载行为无变化。
- 插件 `lib/index.js` L329–333 附近的注释明确：**故意不导出 schemastery schema**，`apply(ctx, config)` 直接接收原始配置（因为 `@deepseek-ai/schemastery` 在 profile 之外不可解析）；`cordis.patch.yml` 的 `config` 整块传给 `apply`。rc.4 下 `apply start pid=47072 config={...}` 正常、`ready` 说明该路径未被 rc.4 影响。
- 桌面 profile `cordis.patch.yml`（5,779 B，mtime 20:06:13，会话期间有修改但非本审查所改）：存在对 bundle insert 行 `- id: team` 的 override（无 `name` 字段），config 为 `worker` 扁平键（`boardUrl: http://127.0.0.1:8965`、`machine: host`、`timeoutMs: 8000`、`allowedRoots`、`shellTimeoutMs`、`maxOutputBytes`、`dispatchRole: owner`、`remoteSyncMs`、`dispatchApproval: auto`、`dispatchAsk: true`、`uiAllowedHosts: []`、`maintenancePkgDir` 等；含 token 字段，本文不复制其值）。profile `cordis.yml` 为 `[]`（mtime 19:57:16）。
- 工作区约定"改 patch 必须整块重述 `config`、改后重启"仍然成立，且本次更新未改该 YAML 语法/合并语义；rc.4 启动后能读到该 row 并完成 apply 即实证。
- 结论：无变化。

### 2.7 插件安装 / 清单 / 兼容版本拒绝逻辑（engines.dsh / peer deps / package manager）

- `dsh-plugin-manager` rc.2 = rc.4（逐字节，除版本字段）：仍通过 `pnpm view … name version engines peerDependencies deprecated dsh --json`（L1785–1800）读取清单，并在 L524/546–547 说明按 `engines` 与 `peerDependencies` 判断 DSH 需求，L347–353 `incompatiblePlugin()` / L714–746 `incompatible-version` 拒绝未豁免的不兼容包。**没有新增拒绝规则**。
- 候选 `package.json`：`engines: {"node": ">=22"}`；**无 `engines.dsh`、无 `peerDependencies`、无 `dependencies`**；`dsh.bundle.patch: ./cordis.patch.yml`、`dsh.client: {platform: web, immediately: true, inject: []}`。因此宿主兼容检查不会对本插件触发 `incompatible-version`（无声明 → 无需求可判）；这是一把双刃剑（低风险备注）：以后若宿主出现破坏性变更，清单层不会提前拦截。
- 运行时 node 24.22.3 ≥ 22，满足 `engines.node`。
- 安装清单：插件 `ensureManifest` 在 rc.4 上 `ok=true action=ok`，`install-manifest: ok checked=4`；`_runtime.log` 证明安装副本文件可读、清单自检通过。**未验证**：从 npm registry 全新安装/升级 2.10.2 的路径（本审查不装包、不改 profile）。
- profile 层：`%USERPROFILE%\.dsh\profiles\desktop\package.json` 仍把 `@deepseek-ai/*` 核心包钉在 `0.3.0-rc.2`（cordis `~4.2.0`、schemastery 3.20.0、cosmokit 1.10.0），profile 的 `node_modules/@deepseek-ai` 下 21 个目录是 pnpm 装下的 rc.2 完整文件树（如 `dsh-agent` 894 文件、`dsh-session` 61、`dsh-tools` 72），并非空壳；而 Host 进程 47072 实际运行的是 `app.asar` 内 rc.4。两者关系见下节。

### 2.8 客户端加载（`immediately` / `inject`）与"实际加载哪份 @deepseek-ai"

- 客户端：候选 `dsh.client.immediately: true`、`inject: []`；`dsh-client-modules` 解析/校验代码 rc.2→rc.4 未变（仅 commit 常量和 `dsh-cordis-client-runner` 构建产物变化）；`slot-catalog` 仅增 `app-cast.overlay`。故立即加载语义与依赖注入契约无变化。插件 client 仅 `require('react')`，React 由宿主模块加载器提供（模块加载器实现未变）。
- 服务端 `@deepseek-ai/*` 解析：**已验证**运行中的 Host 进程命令行入口与运行时根均来自 `resources\app.asar\dsh`（`@deepseek-ai` 391 个包为 rc.4），桌面主进程 19:57:14 以 `--updated` 重启、旧 Host 于 19:56:42 正常 dispose、新 Host 19:57:15 起在同一 profile 上加载插件并工作 → 运行时实际加载的是 **app.asar 内 rc.4**。profile 的 rc.2 副本是 pnpm 为 profile 依赖树（含本插件 `file:` 依赖）留下的 on-disk 安装，供第三方包/Node 常规解析路径可见；**桌面版 Host 并不从 profile 的 `@deepseek-ai` 目录运行核心服务**（否则不会出现 rc.4 的 `app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\index.js` 命令行与 `desktopVersion: 0.3.0-rc.4`）。
- 对本插件的影响：**零直接依赖**——插件 `lib/*.js` 不 import 任何 `@deepseek-ai/*`，只使用宿主注入的 `ctx` 服务（`webServer`、`tools`、`agentLoop`、`sessions`、`cli`）与原生 Node 模块；client 仅 `require('react')`。因此 profile 里 rc.2 残留不会造成本插件的版本错配。**未验证/提示**：若将来插件直接 `import '@deepseek-ai/...'`，或 profile 里其它第三方插件（如 `@deepseek-ai/dsh-subagent-acp@0.3.0-rc.2` 由 `@local/dsh-subagent-kit` 引用）按 Node 解析拿到 profile 的 rc.2 包而与 rc.4 Host 混跑，可能出现跨版本接口错配；这不在 2.10.2 的责任面内，仅登记为环境观察。profile `package.json` 把 `@wfcj/dsh-job-board` 声明为 `file:<AUDIT_WORKSPACE>/dsh-job-board`（主仓路径）而实际运行的是 profile `node_modules` 下的副本（与候选 worktree 哈希一致）——分发/升级仍以安装副本为准，与既往部署约定一致。

---

## 3. 插件是否实际加载、能否工作（综合判定）

| 维度 | 证据 | 判定 |
|---|---|---|
| 模块导入/应用启动 | pid 47072 的 `_runtime.log`：`module imported`（19:57:19）→ `apply start pid=47072`（19:57:21）→ `ready`（19:57:21.993） | ✅ 已验证 |
| 安装清单 | `install-manifest: ok checked=4`、`ensureManifest: ok=true action=ok` | ✅ 已验证 |
| 路由 | 38 条 `route registered /api/board/ui/*`，含 `doctor`、`summary`；无 degraded | ✅ 已验证（注册层面） |
| 工具 | `tools registered 14`、`shell tools registered (4)`；lead 实测 `board_status`/`board_list` 正常返回；本会话工具清单含 `board_*` | ✅ 已验证（board_* 读取类；写/派工类未在 rc.4 上逐项实测） |
| 后台循环/上报 | `caps reported ok=true machine=host shell=true`（19:57:23 起至 20:07:22 多次） | ✅ 已验证 |
| HTTP 匿名访问 | 11799 全部 401（宿主要求桌面会话凭据）；11800 全部 404（非插件路由）；8965 按自身 token 鉴权 | ✅ 已验证响应；属宿主正常策略，见 §2.5/§4 |
| GUI 内实际功能（面板渲染、通过 GUI 会话调 doctor/summary 返回 200、发起派工/写操作） | 本审查只读、未带凭据探测、未操作 GUI | ⚠️ **未由本审查直接验证**；由 `ready` + 38 路由注册 + 工具/ caps 成功间接支撑；建议真机点一次面板 |
| 旧宿主 dispose 正常性 | 19:56:42 `dispose start resources=71` → `dispose released` → `dispose done`，无残留错误 | ✅ 已验证（证明插件在 rc.2→rc.4 更替时清理正常，无重复路由） |

---

## 4. `401` / `404` 的定性（直接回答 lead 的问题）

1. **11799 `/api/board/ui/doctor` 401 = 桌面宿主默认鉴权的正常表现，不是 rc.4 变更引入，也不是插件缺陷。**
   - 机制：`dsh-host-webserver` `authorize()` 对未声明 `auth` 的路由取 `"required"` → `webserver/authorize` 由 `dsh-client-connection` 处理 → 校验 trusted host 后调 `this.authentication.authenticate(facts)`（桌面场景由 `dsh-host-authentication-desktop` 校验 `dsh-desktop-session` Cookie）→ 无凭据返回 401；HTTP 层直接 `res.writeHead(401, {"Cache-Control":"no-store"}); res.end("unauthorized")`，**不进入插件 handler**。
   - 插件 `lib/index.js` L5675 `ctx.webServer.register({ kind:'exact', path: r.path, write: …, handler })` 没有 `auth:'anonymous'`，所以宿主按默认 `required` 拦截。插件自身只做 `uiGuard`（403，非 401）。
   - 为什么不是 rc.4：`dsh-host-webserver`、`dsh-client-connection`、`dsh-host-authentication-desktop`、`dsh-host-authentication-token` rc.2 vs rc.4 逐文件哈希仅 `package.json` 版本字段不同。
   - 历史："`/api/board/ui/doctor` 免鉴权"只见于旧交接文档与 `upgrade-worker.ps1`（且该脚本用 `try/catch` 吞失败），未见任何 rc.2 匿名 200 的响应留档；插件历史 trace 里只有 `ui guard 拒绝 … peer`（非 loopback socket 的 403）先例，没有宿主 401 的 trace（因为被 401 时根本不进 handler）。结论：**旧口径不可作为"rc.4 回归"的依据**；如需恢复"免鉴权 doctor"，那是插件侧要不要显式声明 `auth:'anonymous'` 的安全策略选择（须评估信息暴露面），不是本次更新引发的必修项；本审查不建议在 2.10.2 发布前为此改代码。
   - 顺带：`upgrade-worker.ps1` L138 用 `$ports[0]` 取最小端口号来探 doctor，在双监听（11799/11800）下更稳妥的是明确取 GUI 端口或忽略失败；属可选脚本加固，不是 2.10.2 阻断。
2. **11800 404 = 同一 Host 进程的第二监听不是插件 webserver 路由表，正常。** 该端口所有路径（含 `/api/board/ui/doctor`、`/api/board/ui/summary`）统一 `text/plain 404 not found`；同一 pid 47072 在 11799 上已挂出 38 条插件路由。11800 未注册插件路由故 404 是预期，不是路由丢失。精确监听归属（共享通道/媒体响应）未完全定位，但相关包在 rc.2/rc.4 无变化。
3. **8965 `/health` 等 401** = board 本体自身 token 鉴权（`python.exe` pid 23080，独立进程，12/16 起运行），与本更新无关；`/api/health` 200 正常。

---

## 5. 风险分级与发布建议

### 5.1 风险清单

| 级别 | 项 | 说明 | 是否阻断发布 |
|---|---|---|---|
| 阻断 | — | 无 | — |
| 中 | — | 无 | — |
| 低 | L1：文档/升级脚本与桌面宿主鉴权现实不一致 | `handoff-dsh-job-board-2.6.12.md` L42/L72、`upgrade-worker.ps1` L138/L314 把 `ui/doctor` 当免鉴权探针；在桌面 rc.4（及 rc.2 同等代码）上匿名访问会 401，脚本探测会静默落到"运行中 DSH：未检测到"。影响的是运维可观测性与认知，不影响插件功能或升级结果 | 否 |
| 低 | L2：`package.json` 无 `engines.dsh` / `peerDependencies` | 宿主兼容门无法对本插件做版本判定；当前 rc.4 运行无问题，但未来宿主破坏性变更不会在清单层提前拒绝 | 否 |
| 信息/观察 | O1：profile `node_modules/@deepseek-ai` 仍为 rc.2 完整副本 | 核心运行时实际来自 app.asar rc.4；本插件零 `@deepseek-ai/*` import，无影响；仅提醒其他直接依赖 `@deepseek-ai/*` 的第三方插件/安装操作（例如更新 profile package.json 或运行 `dsh plugin` 相关命令触发 pnpm 重新解析）时注意版本漂移 | 否 |
| 信息/观察 | O2：`dsh-web-app` 默认 chat preset 新增两个行（`optional-working-directory-context`、`tool-registry-native` allow web_search/web_fetch） | 与本插件无交集 | 否 |

### 5.2 发布建议（2.10.2）

- **可以发布**：rc.4 兼容性方面无发布前必须修的项；本审查未发现任何 rc.4 引入的阻断/中风险。
- `engines` / `peerDependencies`：**无需为本次发布强制新增**。若计划补 `engines.dsh` 或 `peerDependencies`（如 `"@deepseek-ai/dsh": ">=0.3.0-rc.4"` 之类），请先核对宿主 `dsh-plugin-manager` 的区间判定实现并用真实 `pnpm view` 清单做一次安装门禁测试；本审查未验证具体区间写法与宿主对 prerelease 的 semver 处理，不建议在发布前临时加未经验证的约束。保持现有 `engines.node >= 22` 与运行时 node 24.22.3 相符即可。
- 测试：可选补一条 rc.4 真机冒烟清单（`_runtime.log` 关键行：module imported → apply start → ready、38 路由、14+4 工具、`caps ok`；GUI 面板打开；doctor 经 GUI 会话 200），作为发布后回执而非发布前阻断。
- 文档：建议在发布说明/交接档里把"`/api/board/ui/doctor` 免鉴权"修正为"经桌面 Host 提供，受宿主 `dsh-desktop-session` 鉴权保护；匿名 curl 得到 401 属正常；运维探活请用 `caps reported ok=true` / 插件 trace 或带 GUI 会话"。`upgrade-worker.ps1` 的 doctor 预检可改为容错并同时打印 401 提示（避免误导），并改取 GUI 端口；此改动属部署脚本改善，不改也不影响发布。
- 若产品上确实希望 doctor 对 loopback 匿名开放（像旧文档那样），那是独立的安全决策（需评估 doctor 输出是否包含敏感信息，如路径/版本/清单），应另开事项，不在本次审查范围，也不应作为本更新"回归修复"宣称。

---

## 6. 未验证 / 需真机再验（诚实边界）

1. **rc.4 GUI 内端到端**：侧栏/主视图面板由 `lib/client.js` 注入 `sidebar.panellist` / `main` 后的实际渲染、点击、`window.__DSH_UI_SESSION__` 是否仍由 rc.4 前端注入、通过 GUI 会话访问 `/api/board/ui/summary`、`/api/board/ui/doctor` 是否 200、写操作/派工（`dispatchApproval` 等）——本审查只读、未操作 GUI、未带凭据。
2. **11800 监听的精确归属**：已确认同 pid 47072、所有路径统一 `text/plain 404 not found`；未在 asar 代码中最终定位到具体哪个服务/路由构建它（推断为宿主内部共享通道/文件响应类端点，非插件面）。
3. **rc.2 匿名访问 doctor 的历史实测**：无留档；无法回滚验证。只能从包级字节一致 + 代码默认 `required` 推出旧版同为 401。
4. **从 registry 全新安装 / 升级 2.10.2 的路径**（`dsh plugin`/pnpm 兼容门、`incompatible-version` 的实际 manifest 读取）：未执行（不改 profile、不装包）。
5. **rc.4 官方 release notes / 全量 391 包穷尽 diff**：离线不可得 / 未逐一对比；结论基于定向 30 余个包与运行日志。
6. **插件写/派工类工具在 rc.4 上的行为**：lead 仅实测 `board_status` / `board_list` 读取；`board_dispatch`、`board_retry`、`board_attach`、`board_done` 等写路径未在本次审查中实测（代码层不依赖 `@deepseek-ai/*`，`ctx.tools.register`/`ctx.agentLoop` 未变，风险低但属未验证）。
7. **profile 里其它 rc.2 插件与 rc.4 宿主的兼容性**（如 `@deepseek-ai/dsh-subagent-acp@0.3.0-rc.2`）：超出本审查范围，仅登记观察。

---

## 7. 证据索引（复核路径）

- **运行进程/监听**：`Win32_Process`（pid 7760 / 47072 / 23080）、`Get-NetTCPConnection -State Listen`（47072 → 11799、11800；23080 → 8965）。
- **插件 trace**：`%USERPROFILE%\.dsh\profiles\desktop\node_modules\@wfcj\dsh-job-board\_runtime.log`（与 `profile-b` 同名路径一致；183 行；关键时间戳见 §1.2）。
- **插件源码**（worktree 与安装副本哈希一致）：`lib/index.js` L300–333（trace/name/无 schema 说明）、L1140（apply）、L1483/2988/3029/3081（工具注册）、L5533–5624（UI_WRITE_ROUTES / UI_SESSION_TOKEN / uiGuard）、L5644–5685（handler 包装、`ctx.webServer.register` L5675 无 auth 字段、duplicate 降级 L5679）、L5809（cli inject）、L5937–5943（dispose/cleanup）；`lib/client.js` L11–17（`__ModuleLoader__.load`、仅 require react）、L616/625（`__DSH_UI_SESSION__`、`/session`）、L652/664（同源 fetch）、L5050/5057（slot 注入）；`package.json`（version 2.10.2、engines、无 peerDeps、dsh 字段、exports）；`cordis.patch.yml`（insert 行 inject/config）。
- **宿主 rc.4 asar 内**：`dsh/node_modules/@deepseek-ai/dsh-host-webserver/lib/index.js` L493–512、L650–663、L378–385；`dsh-client-connection/lib/index.js` L385–403、L454、L512；`dsh-host-authentication-desktop/README.md`；`dsh-plugin-manager/lib/index.js` L347–353、L524、L546–547、L714–746、L1785–1800；`dsh-client-modules/lib/index.js`（commit 常量）与 `lib/client.js`（加载器）；`dsh-cordis-client-runner/src/client/slot-catalog.ts`（`main` L4204、`sidebar.panellist` L6537、新增 `app-cast.overlay`）；`dsh/package.json`、asar 根 `package.json`（版本、`dshBuildCommit`）。
- **包级对比**：npm registry tarball `0.3.0-rc.2` vs `0.3.0-rc.4`（逐文件 SHA256；辅助脚本位于 `%TEMP%\compat-diff\`：`pkgdiff.cjs`、`npmdiff.cjs`、`minor.cjs`、`slotdiff.cjs`、以及 asar 读取脚本，均为只读、未入库）。
- **版本/更新器**：`resources\runtime\primary-runtime\runtime.json`、`resources\runtime\versions.json`、`resources\cli\bin\dsh.cmd --version`、`%USERPROFILE%\AppData\Local\@deepseek-aidsh-desktop-updater\pending\update-info.json`。
- **旧口径出处**：`handoff-dsh-job-board-2.6.12.md` L42/L72、`<AUDIT_WORKSPACE>/dsh-job-board/scripts/deploy/upgrade-worker.ps1` L138、L314。
- **安全说明**：探针未携带 Cookie/Authorization/x-board-token；本文不包含任何 token、密钥或 Cookie 值。

---

## 8. 一句话总结

rc.4 对 `@wfcj/dsh-job-board` 2.10.2 是一次**非破坏性的小步更新**（核心插件面相关包逐字节相同，变化集中在 app-cast 浮层、userQuestions 超时 remote、终端卡片与默认 chat preset）；插件已在 rc.4 宿主 pid 47072 上完成导入、应用、注册 38 路由 + 14+4 工具、caps 正常上报并由 lead 实测 board 读取成功；11799 的 401 是 Desktop Host 既有的默认 `required` 鉴权（非 rc.4 新增、非插件缺陷），11800 的 404 是该第二监听不承载插件路由的正常现象；**2.10.2 可以发布**，无 rc.4 阻断/中风险，仅建议修正旧文档/脚本中"doctor 免鉴权"口径并按需在后续版本评估 `engines.dsh` 声明；GUI 内端到端与写工具路径留待真机再验。
