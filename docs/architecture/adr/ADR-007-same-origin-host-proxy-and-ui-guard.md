# ADR-007：浏览器只访问同源 Host 路由与三层 UI 守卫

- 状态：已采纳（现行实现，v2.10.3 回溯记录）
- 日期：2026-12-19（整理日期）
- 相关：`lib/index.js`（`uiGuard`、`UI_WRITE_ROUTES`、`UI_SESSION_TOKEN`、`/api/board/ui/*`）、`lib/client.js`（`API`、`getJson`、`UI_HEADERS`、`sessionReady`、403 `session` 重试）、`lib/solo-board.mjs`、`scripts/ui-guard-smoke.mjs`、`scripts/check-ui-post-headers.mjs`

## 背景

DSH Host 的 webServer 自带用户登录态，但面板路由是同一台机器上的执行/调度入口：`/api/board/ui/create` 能建任务并派发到副机，`/node-upgrade`、`/worker-control` 等能触发写动作。浏览器里任意网页若能用简单请求（表单/`<img>`/`fetch no-cors`）命中这些路由，就构成跨站请求伪造 → 远程执行风险；同时面板也会被通过 `uiAllowedHosts` 暴露给内网浏览器，需区分回环与远端。

## 决策

1. **同源 Host 代理**：浏览器静态 bundle 只调用相对路径 `/api/board/ui/*`（`credentials:'same-origin'`, `cache:'no-store'`），不直接跨网访问板子、不接触 `x-board-token`；板子 token 只保存在 Host/worker 侧配置中，由 Host 的 `call()` 转发。
2. **`uiGuard` 逐请求校验**（所有注册 UI 路由统一前置）：
   - **Host 闸**：`host` 头去掉端口后必须是回环（`127.0.0.1`/`localhost`/`[::1]`/`::1`）或在 `uiAllowedHosts`（否则 `why:'host'`）——抵御 DNS rebinding。
   - **Origin 闸**：带 `Origin` 时必须与 `Host` 同源（否则 `'origin'`）；无 `Origin` 的非浏览器客户端按其他闸继续校验。
   - **Peer 闸**（有真实 socket 时）：回环 Host 要求 socket 对端为回环（`127.0.0.1`/`::1`/`::ffff:127.0.0.1`），否则 `'peer'`；只有 Host 显式命中 `uiAllowedHosts` 时才允许非回环对端访问（内网放行场景仍需后续 session/token/Origin）。
   - **方法闸**：`UI_WRITE_ROUTES`（25 条冻结清单）对 GET/HEAD 返回 `'method'`。
   - **自定义头 + Content-Type 闸**：非 GET/HEAD 必须带 `x-dsh-team-ui: 1`（否则 `'token'`）且 `Content-Type` 含 `application/json`（否则 `'content-type'`）——浏览器跨站请求无法携带自定义头且会触发预检，服务端又不放行 CORS。
   - **会话令牌闸**：非 GET/HEAD 必须带 `x-board-ui-session`，与进程内 `UI_SESSION_TOKEN` 做常量时间比较（先比长度再 `timingSafeEqual`），否则 `'session'`。
   - 拒绝统一 `403 {ok:false,error:'forbidden',why}`，并做 60 秒节流的 trace。
3. **每进程 UI 会话令牌**：`UI_SESSION_TOKEN` 取 `DSH_UI_SESSION_TOKEN` 环境变量（运维可设）或进程启动时 `randomBytes(16).toString('hex')`，不落盘、不写日志。`GET /api/board/ui/session` 只对回环 peer 返回 `{ok:true,token}`（非回环返回 `{ok:false,error:'forbidden',why:'loopback-only'}`）；用于没有宿主注入点的本机面板引导。前端 `sessionReady`/`getJson` 在写请求收到 403 `session` 时重新引导一次并重试，`UI_HEADERS` 置于头部末尾避免旧头覆盖（MR-07 回归）。
4. **状态与错误统一**：所有 handler 的同步异常/异步拒绝由 `replyHandlerError` 收口为 500 `{ok:false,error:'internal'}`，不冒泡成 unhandledRejection；路由注册失败（旧实例仍占用）记录 `degradedRoutes` 并在 doctor 告警而不是让宿主崩。
5. **不把它说成进程级隔离**：本机同用户进程可以访问 `/session`，也能读配置存档；`uiGuard` 的目标是防跨站、防远端浏览器滥用与防 DNS rebinding，而非隔离同用户恶意程序。此边界在 README、playbook §5 与威胁模型中一致声明。

## 后果

- 面板写操作必须经由同源 JS 客户端；简单跨站表单/图片请求无法命中写路由。
- 内网访问需显式配置 `uiAllowedHosts`；但非回环客户端拿不到 `/session` 令牌（仍不能写），若需内网浏览器真正操作面板需由宿主注入会话或额外方案——当前实现是「仅回环可写」的保守方向，属预期。
- 运维排障：403 的 `why` 值集合为 `host` / `origin` / `peer` / `session` / `method` / `token` / `content-type`（旧版 playbook 曾把 `token` 误写为 `header`，已更正）。
- 残余风险：同源 XSS（若未来引入不安全渲染）、被放行的内网读暴露面、本机同用户进程读取会话或配置；漏登记 `UI_WRITE_ROUTES` 会使新写路由失去方法闸（由 `check-ui-post-headers.mjs`、`check-invariants.mjs`、回归测试尽量兜底）。

## 证据

- `lib/index.js`：`uiGuard(req)`、`UI_WRITE_ROUTES`（25 条）、`UI_WRITE_PATHS`、`UI_SESSION_TOKEN`、`uiSessionMatches`、`/api/board/ui/session`、`replyHandlerError`、`for (const r of routes)` 前置调用。
- `lib/client.js`：`API`、`UI_HEADERS`、`getJson` 的 403 `session` 重试、`refreshUiSession`。
- `scripts/ui-guard-smoke.mjs`、`scripts/check-ui-post-headers.mjs`、`test/worker/maintenance-guardrails.test.mjs`（MR-07）。
- `docs/operator-playbook.md` §4/§5、`README.md` 面板章节与 `docs/api-contract.md` 鉴权边界。
