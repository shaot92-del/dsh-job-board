# 威胁模型（v2.10.5）

> 适用版本：`@wfcj/dsh-job-board` v2.10.5（发版准备 Stage 1，源码基线 `5daf63578d191a10abd0fa0fed08d5bf0d08bff8`；已合入 v2.10.3 的 H-01..H-10、U-01..U-04 基础及 PR #13～#26，含 B1-A～E、backlog=64、跨端脱敏、F-01 短期版+NEW-02、DEF-05+NEW-08；仅记录当前源码事实，不声称已发版）；文档日期：2026-12-19，同步日期：2026-12-28。
> 范围：单包插件（Host / worker /浏览器面板）、`tools/board_server.py` 板子服务、`lib/solo-board.mjs` 本机板、维护通道与发布/审计证据链。
> 方法：按资产 → 信任边界 → 攻击面（威胁 / 现有控制 / 残余风险）梳理；只记录可从本工作树代码、测试与已审阅报告核对的事实。标为「待验收 / 未验证」的项不得在对外材料中表述为已通过。

## 1. 资产清单

| 资产 | 位置 / 形态 | 受损影响 |
| --- | --- | --- |
| 作业板状态与任务内容 | `state.json`：任务 `goal/note/result/artifact/reason`、机器 `caps/live`、事件、设备与配对码 | 任务被篡改/伪造、凭据与业务信息泄露、调度被误导 |
| admin 凭据 | `GP_BOARD_TOKEN_MAP.admin` 或旧 `GP_BOARD_TOKEN(S)`（环境变量） | 全板读写、建任意任务、吊销设备、生成配对码；等价最高权限 |
| 机器绑定 token | `GP_BOARD_TOKEN_MAP` 非 admin 键 | 以该机器身份领/改本机任务、上报能力与事件 |
| 设备令牌（operator / viewer） | 配对后由 App 保存；板子只存 SHA-256 与 `device_id`、`expires_at`、`admin_fp` | operator 可读全板、建受限 agent 单、对 operator 任务发言；viewer 可读全板 |
| 一次性配对码 | `state.pair_codes`（未消费码持久化） | 在 TTL 内被抢兑为 operator/viewer 设备令牌 |
| 维护签名私钥 / 已签票据 | Host `~/.dsh/maint/maint-key.json`（或 `maintAuthKeyFile`）；票据随任务字段 `maint_ticket` 下发 | 私钥泄露可伪造写动作；票据泄露可能在有效期内被重放（受 nonce/taskId 绑定约束） |
| 维护写能力 | 副机 `maintenanceWriteEnabled` + `maintAuthPublicKeys` | 远程升级/改配置/重启/审批，等价受控主机写权限 |
| exec 白名单与脚本 | `worker.allowlist`、`execAutoAllowlist`、`execCwdRoot`、脚本目录 | 白名单脚本即任意代码执行权限；目录配置过宽等于放开主机 |
| Worker 主机文件与进程 | `execCwdRoot`、`agentCwdRoot`、`stateDir`、重启/升级助手 | 文件被读/写/覆盖、进程被杀、服务中断 |
| Worker 本地 journal / outbox | `<stateDir>/journal/w-*.json` 与 `journal/payloads/<key>/outbox-*.json` | 本地任务元数据与已脱敏结果滞留（默认 TTL 24 小时）；损坏或降级影响终态补写；维护票据重启缺口见 R-12 |
| Agent 会话与宿主凭据 | DSH 的 `agentLoop`/`sessions`、provider 凭据（由 DSH 管理）、预算/审批状态 | 提示词注入导致越权工具调用、额度消耗、数据外带 |
| 共享盘 / 升级包 | `maintenancePkgDir`、离线 `.tgz`、部署脚本、`install-manifest.json` | 恶意或被替换的包/脚本进入主机；半覆盖混合树 |
| 浏览器 UI 与会话令牌 | DSH Web 面板、每进程 `UI_SESSION_TOKEN`、`x-dsh-team-ui` 头、localStorage | CSRF/点击劫持/跨站读写、面板注入、会话令牌被本机同用户进程读取 |
| 日志、追踪与事件 | Host `trace`、worker 环形日志、板子事件流、`maintenanceOutDir` payload、重启日志 | 凭据、个人路径、任务内容进入日志或看板 |
| 发布链与证据 | 源码仓库/git 历史、npm 包、GitHub Release、共享盘镜像、`docs/audit-*`、发布归档 | 测试树与发布树不一致、凭据/隐私进入公开包或证据、审计结论失真 |

## 2. 信任边界与假设

1. **浏览器 ↔ DSH Host**：假设 DSH 自身完成用户登录态与同源隔离；本插件在其上叠加 `uiGuard`。浏览器运行环境（扩展、同用户本机进程）不完全可信。
2. **DSH Host / Worker 进程 ↔ 板子 HTTP**：假设主控机与各副机 OS 账号、DSH profile 配置与本地文件权限可信；板子连接默认明文 HTTP，仅在受信内网使用或由外部 TLS 反代保护。`GP_BOARD_TRUSTED_PROXIES` 配置时假设反代**覆写**（非透传）客户端 `X-Forwarded-For`。
3. **Worker 本机配置 ↔ 远程任务**：`cordis.patch.yml` / `worker` 配置、白名单脚本、已安装公钥、`trustedPackages` 属于本机管理员信任锚；看板任务书（`goal`、`title`、`note`）与 operator 输入视为不可信数据。
4. **DSH agent 会话 ↔ 宿主工具/模型 provider**：DSH 提供 `tools.restrict` 与事件订阅；Agent 模型与 provider 的可用性/计费由宿主管理；worker 拉起的 `worker-*` 会话需被限制为只读工具面。
5. **共享盘 ↔ 升级执行器**：共享盘 ACL 与 `trustedPackages` 是包来源信任的根；`allowUntrustedPackages: true` 明确放弃本地白名单这一层保护。
6. **发布机 / CI ↔ 公网**：npm/GitHub/插件市场与 GitHub API 视为外部不可信输入（更新检查与 `verify:public` 只读请求，带超时、拒绝重定向或受限响应大小）；发布凭据由用户/CI secret 管理，不入库、不入证据。
7. **本机同用户进程**：与 DSH 宿主处于同一 OS 用户信任域；插件不承诺隔离同用户恶意进程（`sh_*`、配置存档、`/api/board/ui/session` 引导均在此边界内）。

## 3. 攻击面与现有控制

### 3.1 浏览器面板与 Host UI 路由

| 威胁 | 现有控制（代码事实） | 残余风险 / 待验证 |
| --- | --- | --- |
| 跨站请求伪造（CSRF）写操作、`<img>` 等简单请求打写路由 | 非 GET/HEAD 需自定义头 `x-dsh-team-ui: 1`、`Content-Type: application/json`、`x-board-ui-session`；`UI_WRITE_PATHS`（25 条）禁止 GET/HEAD（返回 `method`）；Origin 若存在必须与 Host 同源 | 同源 XSS 或本机同用户进程不在防护范围；新增写路由若漏登记 `UI_WRITE_ROUTES` 会失去方法闸 |
| DNS rebinding / 非回环访问面板 | `uiGuard` 要求 Host 为回环或 `uiAllowedHosts` 命中；真实 socket 对端须回环，除非 Host 显式命中白名单；回环 Host 但远端 peer 被拒（`peer`） | 把内网 Host 加入 `uiAllowedHosts` 后，非回环客户端仍拿不到 `/session` 令牌，但静态/读路由暴露面增大，需明确评估 |
| 窃取 UI 会话令牌 | `UI_SESSION_TOKEN` 每进程随机 16 字节 hex、不落盘、常量时间比较；`/api/board/ui/session` 只对回环 peer 下发，非回环返回 `loopback-only` | 本机同用户任意进程可访问 `/session` 获取令牌（已知边界，非进程级鉴权）；若设置 `DSH_UI_SESSION_TOKEN` 环境变量则需保护进程环境 |
| 面板 XSS / 恶意任务文本 | React 文本渲染；`pet.png` 仅扩展名白名单且按文件魔数判定 PNG/JPEG/WebP MIME；升级指引外链使用 `rel="noopener noreferrer"` | 任务 `goal/note/answer` 只做展示与复制，仍需防社工诱骗用户复制执行恶意命令；`dangerouslySetInnerHTML` 等如未来引入需安全评审（当前未核验到使用点） |
| 畸形回包/异常拖垮面板 | `PanelSafe` 真实 React 类 `ErrorBoundary`；`normalizeSummaryPayload` 归一非数组/`null` 项；异步锁与 `panelAliveRef` 守卫；副本/旧实例占用路由时降级加载并 doctor 告警 | 仍需真实 GUI/多视口/读屏验收；当前自动测试仅覆盖有限 DOM/无头布局（见 §6、`docs/ui-guidelines.md`） |

### 3.2 板子 HTTP API、鉴权与角色

| 威胁 | 现有控制（代码事实） | 残余风险 / 待验证 |
| --- | --- | --- |
| 未授权读写 / 暴力猜 token | 板子强制至少一个 ≥16 字符 token 才可启动；`_extract_token` 先读 `x-board-token`，为空时回退 `Authorization: Bearer <token>`（大小写不敏感），两条来源都做常量时间比较并走同一角色校验；solo 板子采用同一优先级；非公开 POST 先鉴权后读 body；无 token `/api/health` 只回 `{ok:true}`；未认证 `/api/board` 401；`state.json` 顶层非对象时按损坏恢复（H-06） | 板子自身无 TLS、无登录失败锁定；依赖 token 熵与网络边界；Bearer 回退只是兼容手段，不改变明文 HTTP 可被嗅探的事实；非法 `Authorization` 方案/空 Bearer 不会放行或绕过角色检查 |
| 角色越权（machine / operator / viewer） | `_role_allows` + `_POST_ROUTE_CLASSES` 四类互斥（启动自检 I11，未分类路由 500）；机器绑定 token 禁 admin 路由，task 路由要求任务 `machine` 非空且与绑定机一致；operator 仅 `/api/create`（限 agent、32-hex task_id、无 maint_ticket，6 次/分钟、30 次/小时、活跃 ≤20）与 `/api/say`（仅可对 `created_by_role=operator` 的任务发言，同板 operator 设备视为同一操作员；按令牌指纹默认 20 次/分钟、120 次/小时）；viewer 仅 GET | 旧 `GP_BOARD_TOKEN(S)` 仍是 admin（`legacyAdminActive` 回显，运维应迁移到 `GP_BOARD_TOKEN_MAP`）；多 admin token 共存时任一泄露即全权；机器 token 可读本机完整任务（含目标文本/结果）；同板 operator 设备之间不做任务级细分隔离；Bearer 回退不会降低任何角色的归属校验 |
| 任务归属伪造 / 抢单 / 重放终态 | claim 原子占位并要求同 holder 续租，板端推进并发放单调 `lease_epoch`；fenced attempt（`lease_protocol>=2`）的 beat/mark/release 必须带当前非负整数 `lease_epoch`，缺失/旧 epoch 返回 409 `lease-epoch-required`/`lease-epoch-stale` 且不改状态；旧 epoch 延迟写被 fence，不覆盖新 attempt；fenced 归属以 `(machine, lease_epoch)` 为准，`holder` 仅观测。`mark` 白名单状态，**取消本机回环豁免**：已有执行机任务必须带 `machine` 或 `holder`，都缺失返回 400 `identity-required`；**活跃任务保护**：`claimed/running` 禁止 `mark superseded`，含当前 epoch 持有者在内一律 409 `task-active`，须先 `release` 或等结束；fenced 同 epoch 重复提交同一终态返回 200 `idempotent`，不改状态、不覆盖首次 `note/result/reason/remote_id`、不追加事件；回 `queued` 清理 `remote_id/result/...`；`untake` 拒终态；`claim` 拒终态 | 持有 admin token 的调用方仍可直接改任务；旧协议/`allowLegacyWorkers` 兼容路径与缺字段旧状态迁移为 epoch 0 仅用于升级过渡，需评估旧 Worker 风险；延迟写保护依赖 Worker 正确携带当前 epoch 与板端时钟/租约；fenced 下 holder 仅观测不代表操作者不可伪造 admin 调用 |
| 请求体炸弹 / 资源耗尽 | `MAX_BODY_BYTES=1 MiB` 超限 413+`Connection: close`；`MAX_CAPS_BYTES=8 KiB`、`MAX_METRICS_BYTES=4 KiB`、`MAX_SEED_ITEMS=200`、`MAX_TASKS=5000`（先淘汰终态）；非法 JSON/类型前置 400；`MAX_TASKS` 满 413；失败回滚 | 公网/大内网暴露下仍可能受连接级 DoS（Python 线程模型、无限流除配对/operator 建单外）；单机单实例写锁与单实例锁 fail-closed |
| 配对码猜测 / 重放 / 重启 | 6 位 Crockford Base32 一次性码、TTL 120 秒、最多 5 个活跃码、按 IP 5 次/分钟限速、未消费码落盘恢复；兑换/换码失败回滚内存；设备令牌 256 位随机、服务端只存 SHA-256 | 明文 HTTP 下局域网嗅探可截获配对码/设备令牌；`GP_BOARD_TRUSTED_PROXIES` 配置不当时 XFF 可被伪造影响限速/审计 IP；旧静态派生 App 令牌开关 `GP_BOARD_LEGACY_APP_TOKENS=1` 仍在内测兼容中需关闭 |
| 设备令牌长期有效/不能吊销 | 默认 7 天过期；`POST /api/revoke` 单设备吊销；`admin_fp` HMAC 绑定 admin，admin 轮换/移除后旧设备令牌 fail-closed 失效；设备 `last_seen` 300 秒粗更新 | 轮换 admin 会令所有设备需重新配对；设备令牌明文仅存于客户端，客户端存储安全不在板子控制内 |
| 事件/快照信息泄露 | `redact_obj`/`_SECRET_RULES` 脱敏长 hex、密钥形态与 URL 凭据；机器绑定 token 的 `events` 先按机过滤再取尾 30；非 owner 的 `maint` 任务在快照中剥离 `maint_ticket` 且 `goal` 置空；`created_by_fp` 不出现在快照；`/` HTML 仅 admin 且脱敏；嵌套 `caps`（含 `mode:'maint'` 对象）也递归脱敏（H-06）；solo 快照采用同源脱敏规则 | admin/operator 本来就可读全板任务文本；脱敏规则可能漏掉未知格式或过度脱敏（如 40–128 hex 非 `sha256/digest` 标签会被替换），不能当作数据分类/DLP 的替代；solo 仍无角色体系，只适合本机 `127.0.0.1` 使用 |
| 管理接口滥用 | `/api/prune`、`/api/revoke`、`/api/pair/code`、`/api/seed` 等 admin-only；配对码签发 5 次/分钟且限 5 个活跃码；operator 建单 6 次/分钟、30 次/小时、活跃 ≤20；404/500 不回显路径或堆栈 | admin token 泄露是最高风险，无内置 MFA/审计告警；事件日志仅进程内 200 条，不足以作为长期 SIEM 证据 |

### 3.3 Token、配置与日志/追踪脱敏

- **存储**：Host 第二层配置 `~/.dsh/dsh-team/config.json` 以 `0o600` 临时文件 + rename 写入；worker 预算/审批/nonce/journal/outbox 在 `%LOCALAPPDATA%\dsh-job-worker`（或配置 `stateDir`，journal 位于其下 `journal/`）；维护私钥由 `ensureMaintKeyPair` 生成并留 Host；设备令牌在板子只存 SHA-256。`lib/worker/worker-journal.js` 的 claims 元数据不存 goal 原文/env/board token/maint_ticket，结果正文为已脱敏 payload 并单独写入受限文件（目录 0700/文件 0600 为 best-effort，Windows chmod 语义有限），默认 TTL 24 小时、单 payload 默认 ≤64 KiB、最多 500 条；损坏文件隔离为 `*.corrupt-<ts>`，不可写时降级内存并明确告警。**残余风险**：这些文件/环境变量依赖本机 OS 用户与文件权限；journal payload 在 TTL 内仍可能含业务结果；备份/拷贝配置（如 `cordis.patch*.yml` 含 `channelSecrets` 等）可能绕过插件进入证据或外发材料；maint 完成票据只在内存暂存，重启补写缺口见 R-12。
- **日志/追踪**：`lib/worker/log.js` 的 `maskText`、`lib/index.js` 的 `sanitizeTraceLine`/`trace` 与 `scripts/worker/secret-patterns.mjs` 共享同一组凭证形态规则（JWT、Authorization 任意 scheme、x-board-ui-session、AWS、Slack、GitLab、npm、Stripe、URL userinfo、通用 key-value、PEM、Notion、GitHub、sk-、Google AQ、MC4CA 等 20 条），并处理 token、home 路径替换；v2.10.3 后续提交修复了通用 `Authorization` 与 `x-board-ui-session` 覆盖回归（H-02），并覆盖 JSON 转义后的 home 路径与日志中的 `boardUrl`；结果/备注先脱敏再截断（H-04，4096 边界），避免秘密前缀在截断处漏出。**残余风险**：脱敏基于模式，未知格式或编码变形可能漏检；日志环形缓冲与 `trace` 文件仍可能包含任务标题/错误摘要等业务信息，需按日志数据管理。
- **看板侧脱敏**：`redact_obj` 对 maint 任务的 `goal`/`maint_ticket` 在写路径保留原文以验证签名，但快照只对目标机器（`?machine=<自己>` 或机器绑定 token）返回；其他读取方剥离。**残余风险**：`/api/board` 的 admin/operator 读取面本身能看到 maint 任务元数据（非 owner 时 goal 置空，但 title/note 仍在）；脱敏前数据会短暂在内存与 `state.json` 中存在（明文落盘的 `maint_ticket` 直到任务清理），需保护 `state.json` 的磁盘/备份访问权。

### 3.4 Worker：exec 与任务模式

| 威胁 | 现有控制（代码事实） | 残余风险 / 待验证 |
| --- | --- | --- |
| 任意命令/脚本执行 | 默认 `allowInline: false`（内联命令拒绝，除非显式 `allowInline: true` 且 ≤64 KiB）；exec 只接受绝对路径 `.ps1`、无 `..`、realpath 位于 `execCwdRoot` 且命中 `allowlist`；`approvalMode: 'manual'` 时未命中需审批，`auto` 时仅 `execAutoAllowlist` 可自动放行；`pwsh.exe` 仅使用绝对可用路径（不回退裸 PATH 名）；任务输入的 `workspace`/cwd 不再展开不可信 `%VAR%`/`$env:`（`resolveCwd` 拒绝，H-01） | 白名单目录内的脚本即受信代码；`allowlist` 写盘根或 `approvalMode: auto` 会放大风险；`sh_run` 在操作员会话中不受命令内容限制（已知非沙箱）；本机受信任配置自身仍可声明变量路径 |
| 任务模式混淆 / operator 提权到 exec/maint | 板子对 operator 强制 `mode='agent'` 且拒 `maint_ticket`；worker `executor.js` 纵深检查 `created_by_role==='operator'` 时拒绝 exec/legacy/maintenance（`operator-mode-forbidden`）；`isMaintMode` 用前缀识别防截断 `maintenanc` | 若板子被替换为旧版/伪造实现，worker 仍依赖自身检查；admin/机器 token 建的任务不受该限制 |
| 子进程滥用 / 资源泄漏 | Worker exec-runner：`execTimeoutMs` 超时、`taskkill /T /F` 清理进程树（5 秒宽限）、stdout/stderr 各保留 256 KiB、`buildChildEnv` 过滤敏感环境变量；孤儿恢复保守标 `blocked` 不重放，`exec` 绝不自动重跑，`agent` 结果未知标 `blocked(agent-stale-unknown)`（`orphanPolicy:'requeue'` 对 `agent` 不再生效）。Host 探针（`lib/index.js` 的 doctor rescue 探测与 `runWorkloadProbe`）统一走 `lib/bounded-exec.js`：`runBoundedProcess` 统一超时、`AbortSignal`、stdout/stderr 各自流式 UTF-8 上限默认 **4 MiB**（严格 `>` 判溢出，等于上限允许）、退出确认与默认 3000ms 有界 grace；超时/取消/溢出调用 `killProcessTree` 整树强杀——Windows 先等绝对路径 `taskkill /F /T /PID` 完成（默认 3000ms 超时）再兜底 `child.kill('SIGKILL')`，避免先杀父使孙进程（如 ffmpeg）脱树；非 Windows 优先对 detached 进程组 `SIGKILL`，失败回退子进程 kill；终止后停止追加缓冲但继续排空管道防 EPIPE，最终清理流/监听/定时器。`sh_*` 拒绝保留设备名与 UNC/符号链接逃逸目标，`sh_write` 单次 ≤5 MiB（H-07） | 白名单脚本可在超时前做任意持久化操作；进程树清理失败依赖 taskkill，Windows 专属路径/行为在 POSIX 上未真实验证；B1-D heavy 集成用例仍可能被 skip，离线单测通过不等于整链/真机或所有深层孙进程场景已验收，skip 不计 PASS；`TODO-2104-05` 代码改造不记作整链已验收 |
| 任务书注入到 note/结果/看板 | `finishTask` 对 note/artifact/result/reason 脱敏并限长；结果结构清洗（`MAX_REASONS=5`、每项 120 字符、数值范围限制）；`DSH_RESULT` 由 stdout 控制但落板前脱敏；看板再次脱敏 | 截断的 note（面板 120 字、板子 500 字）可能丢失关键上下文；`answer` 抽取只作展示 |

### 3.5 Worker：agent 会话与提示词注入

- **现有控制**：`agentEnabled` 默认 false；`agentAllowlist` 需命中 title/model/goal 前缀之一；`agentPromptGate` 默认 4000 字符、2048 base64 run、内置危险 prompt 规则（shell 解释器调用含大写 `CMD /C` 与 `WSL --exec`、编码命令、环境变量拼接、凭证形态等）+ `extraRules`，硬上限 256 KiB；agent-runner 拒绝任务 `workspace` 中不可信的 `%VAR%`/`$env:` 展开并不回显展开路径，取消时及时解除等待、`waitIdle` 拒绝向上传播（H-01）；`agentTools`/`agentPreset` 白名单校验；`agentCwdRoot` 限制 cwd；`agentBudgetMaxPerDay`（默认 20，UTC 日）与 `agentApproval`（默认 `confirm`，128-bit 指纹绑定 goal+model+provider+extras，TTL 24h，最多 200 条，旧 64-bit 前缀仅兼容一次）；预算文件损坏时 fail-closed（`budget-corrupt`），仅文件不存在视为新一天（H-09）；`worker-*` 会话在 `agent/created` 时 `tools.restrict({deny: WORKER_SESSION_DENY})`，拒绝 `worker_control`、`board_dispatch`、`board_claim`、`board_beat`、`board_done`、`board_fail`、`board_retry`、`board_attach`、`board_say`、`board_assess`、`sh_run`、`sh_write`，仅保留 `worker_status`、`board_status/list/options/caps/metrics`、`sh_read/sh_list`；`tools.restrict` 不可用或事件未挂根上下文时 `markRestrictBroken` → drain 停止认领；`approve` 只允许宿主层 `worker_control` 且校验任务为本机、agent 模式、处于 queued 或 blocked(`agent-approval-required`)，并拒绝跨机/归属为空任务。
- **残余风险**：agent 会话本身不是沙箱（模型仍可读取允许工具返回的内容并产生任意文本/外带）；`agentApproval: 'auto'` 跳过人工审批；`agentAllowlist` 过宽（如 `matchAll`）会放行任意 prompt；提示词门禁基于规则/模式，不能保证覆盖所有越狱或间接注入；`caps.models` 与 `caps.agentModels` 若被误解可能误派模型，但最终准入在 worker；审批记录落盘在 `stateDir`，写盘失败仅内存生效并暴露 `agentApprovalsWriteFailed`，重启后失效；DSH 0.3.0 作用域派发下若根事件订阅失败，启用 agent 的 worker 会 drain（exec 不受影响，但仍需运维修复）。

### 3.6 维护通道（只读 / 写动作）

| 威胁 | 现有控制（代码事实） | 残余风险 / 待验证 |
| --- | --- | --- |
| 只读动词被当作命令面 / 信息泄露 | `MAINTENANCE_VERBS` 冻结为 `version/status/config/logs`；不 spawn 子进程、不读任意路径；`logs.lines` 仅接受 1..200 纯整数；`config` 重建输出（token 类键不出现，URL userinfo/query/fragment 凭据参数打码）；`status` 只读 worker 状态；`maintenanceOutDir` 路径做 slug 净化；reason/note 限长脱敏 | 只读通道仍会向任何可派 maint 任务的调用方暴露版本、生效配置（白名单/路径等）、日志尾部与运行态，属于运维元数据泄露面；`config`/`logs` 的脱敏基于规则，未知格式可能漏检 |
| 未授权写动作（upgrade/config-set/restart/approve） | 默认 `maintenanceWriteEnabled` false；副机本地须写入主控公钥（`enable-maint-write.ps1`，写前备份、写完复核）；票据 Ed25519 签名绑定 `v/taskId/machine/verb/payloadHash/notBefore/notAfter/nonce`，TTL 窗口 ≤60 分钟，nonce 16–128 字符且已用写入 `maint-used-nonces.json`；票据只能随建单下发并只对目标机器可见；错误票据不执行动作；重启/升级助手脚本以 `\uFEFF` UTF-8 BOM 落盘（兼容 Windows PowerShell 5.1） | 私钥文件被窃可取任意签票能力；`enable-maint-write.ps1` 写配置的本地权限与热重载时机属部署信任；nonce 表上限 1000 条 FIFO，极端高频签发时最早 nonce 可能在票据有效窗口内被淘汰（理论重放窗口，需监控/限制签票频率）；只读通道默认免签仍是设计选择 |
| config-set 改坏配置 / 远程扩大权限 | 仅 5 键（`shellTimeoutMs`、`maxOutputBytes`、`maintenanceEnabled`、`agentBudgetMaxPerDay`、`agentTimeoutMs`），值类型校验；默认 `dryRun=true`，仅显式 `false` 写盘；拒绝相对 `profileDir` 与符号链接/缺失锁文件，写入经文件锁 `withFileLock(staleMs:15000, waitMs:3000)` 串行化；写入前备份、写后回读复核、失败回滚；allowlist/workerMode/agent* 等不在白名单（H-03） | `maintenanceEnabled` 可被远程关闭；`dryRun` 默认行为被调用方误解时可能误以为已生效；YAML 解析/回写依赖文本结构，遇到手改格式会拒绝或需人工确认 |
| 恶意升级包 / 供应链替换 | `upgrade` 强制 64 位 hex sha256、拒绝 >128 MiB 与非普通文件、**解包前先做本地 `trustedPackages` 预检**（未配置/为空/哈希不匹配即拒绝），再读取入内存校验并解包（消除 TOCTOU）、tgz 解包限 5000 条目/256 MiB；`pickLatestTarball` 同样 fail-closed；重启/升级后状态机以实例号变化自证，升级未重启给 `pending-restart` | `allowUntrustedPackages: true` 显式绕过本地白名单；`trustedPackages` 配置本身若被本机不可信者改写则失守；共享盘可写者可造成拒绝服务/磁盘替换（被哈希拦下但会告警）；回滚/升级助手脚本完整性依赖 `install-manifest.json` 与文件权限 |
| 重启/审批被滥用 | `restart` 由真实 pwsh 解析器校验生成的受控脚本语法，核对重启脚本与安装清单 sha256，延迟 3–60 秒夹取；`restart`/`upgrade` 的 spawn 带超时（默认 30 秒确认、`spawnTimeoutMs` 控制），超时清理子进程；`approve` 只接受 `{verb:'approve',taskId}`，校验机器归属、agent 模式、审批原因、非终态，写本机审批记录并绑定当前 prompt/model/provider 指纹（H-03） | 批准的 prompt 若在批准后被改需重新批准；`approve` 依赖看板快照读取；维护动作只留摘要不保留票据/签名（排障信息有限） |

### 3.7 共享盘、安装包与混合树

- **现有控制**：`scripts/deploy/upgrade-worker.ps1` / `install-agent-worker.ps1` 采用解包 → 校验 → `.stage-<ts>` → 写 `install-manifest.json` → 旧目录改名 `.bak-<ts>` → 换名 → 复核（版本、文件数含清单、关键文件 SHA256）→ 失败回滚并拉起 DSH；旧 `robocopy` 覆盖半棵树会产生混合树（`install-manifest.json` 抽检告警，doctor 报红）；`check-deploy-defaults.mjs --require-share` 在发布链强制校验共享盘镜像。
- **残余风险**：共享盘 ACL 与升级脚本目录权限仍是信任根；`.bak-*` 备份旧版本可能被误当运行目录；部署脚本是 PowerShell，跨平台/POSIX 未验证；发布机与真实机器上是否使用同一包由共享盘哈希核对，但离线手工拷贝仍可能绕过；证据/运维文档中出现的 UNC/私盘路径不得带入公开包。

### 3.8 发布链、依赖与证据

- **现有控制**：`gate` 的尾部顺序为 `npm test` → `check-release-audit --strict` → `pack-check --require-rules`（PR #14 GATE-ORDER：先测试、再顶层严格审计、最后打包严格校验）；`prepublishOnly` 按序强制 `check-identifiers --require-rules` → `check-text --require-git` → `npm run gate`（内含上述 `npm test` → 严格审计 → pack-check）→ 顶层 `check-release-audit --strict` → `check-deploy-defaults --require-share` → `npm run smoke` → 顶层 `pack-check --require-rules`，即先嵌套 gate，再做顶层严格审计与其余强校验。默认启用 20 条内置凭证规则；版本同步点共 **6 处**：`package.json`、`lib/worker/version.js` 的 `VERSION`、`lib/client.js` 的 `CLIENT_VERSION`、`CHANGELOG.md` 首标题、`tools/board_server.py` 的 `SERVER_VERSION`、`lib/solo-board.mjs` 的 `SOLO_SERVER_VERSION` 回退常量；`check-text --require-git` 只校验前 **4 处**及 BOM/CRLF/重复短语/拼写，其余两处由 `check-maintenance-rules` 的 MR-01 校验全部 6 处，不得把 6 处同步归给 `check-text`。`pack-check` 基于 tracked 文件与真实 `npm pack` 解包校验，并阻断未跟踪文件被期望集合漏算。`verify:public` 三渠道闭环：URL 仅允许 HTTPS（测试夹具 loopback 例外），响应体上限 **JSON 64 MiB**（B1-A 因公开目录增长从 16 MiB 提高）/ 文本 **8 MiB** / tarball **64 MiB**；**单次 HTTP 请求默认 15 秒超时（含 tarball 下载）**，由 `AbortController` 中止请求/挂起流与响应体；本地 `git` 调用超时 30 秒、`npm pack` 60 秒，`--wait-market` 重试退避从 2 秒起指数增长并封顶 30 秒（不超过剩余等待）。发布门 workflow（`contents: read`、`timeout-minutes: 15`/`20`）直接执行仓库脚本 `scripts/check-public-channels.mjs` 且关键参数完整，不从临时目录执行副本（PUB-07 覆盖 64 MiB 边界，PUB-08/PUB-09 守卫直接执行）；tarball 按解包条目内容摘要比较（H-10）。运行时零第三方 npm 依赖；Python 板子仅标准库（降低供应链面，但信任 Node/Python/DSH 宿主自身）。
- **残余风险**：
  1. `--require-rules` 的外部规则来自环境变量/未入库本地文件，CI/发布机若未正确配置 secret 会 fail-closed（安全方向）但会阻塞发布；外部规则值必须不入库、不打印。
  2. 自动扫描的声明范围有限：当前 tracked 文本/包内容通过规则检查 ≠ git 历史、未跟踪/忽略文件、外审副本、发布归档、tarball 缓存、日志均已清零。历史 git 对象中可能留存已轮换作废的旧凭据字符串；对外只能声明实际扫描范围与规则，不得写「全仓清零/零明文」。
  3. 证据归档卫生：正式证据/报告不得收录原始 `cordis.patch*.yml` 备份（可能含 `channelSecrets`）、真实 token/Authorization、个人主目录/内网地址/主机名；发现真实凭据按事件处置（先轮换/吊销 → 删除/脱敏 → 重扫 → 记录回执），仅删文件不算闭环。证据写入后须对整个证据目录递归扫描。
  4. 发布审计与证据状态：`docs/audit-2.10.3/` 与 `docs/audit-2.10.4/` 已跟踪存在且不追溯改写；当前 main 增量（含 PR #13～#26）尚未形成新的正式版本发布归档，未做跨物理机 D1–D8，未做发布后 `verify:public`；本次文档同步未执行完整 `npm run gate` / `prepublishOnly` / `verify:public`。本文不替代独立审计与人类发布授权，也不把「通过」写成既成事实；发布负责人按 `docs/release-work-instruction.md` 处理修订、豁免四元组与授权。`TODO-2104-06` 工具 64 MiB 上限与离线测试已完成但真实三渠道待正式发版后由发布门闭环（OPEN）；`TODO-2104-07`（Track B/P2，版本徽标/升级入口未通过真实人工验收）不纳入本批实现、不计 PASS；`F-01` 短期版已由 PR #25 落地（403 done outbox 隔离与脱敏加固），跨重启仍不自动补写（见 R-12）。
  5. 真实 DSH GUI、多视口、屏幕阅读器、浅色/深色/200% 缩放/减弱动效与产品任务签收未完成（见 §6）。

## 4. 隐私、日志与证据卫生

- **最小化收集**：板子任务记录含 `goal`、`title`、`note`、`result`、`artifact`、`answer`（面板 300 字符截取）、`progress`、`workspace`、`model`、`machine` 等，可能包含代码片段、文件路径、业务信息；事件流保存近期事件（最多 200 条，每条标题/goal 前 120 字）。不应把无关个人数据写入任务书/备注；任务清理按终态 30 天 TTL 与容量淘汰。
- **日志**：worker 日志环形缓冲（`logLimit` 默认 200 条）与 Host `trace` 输出均做模式脱敏；`/api/board/ui/emergency-commands` 只生成命令文本、不执行；`maintenanceOutDir` 完整 payload 是运维敏感数据，应放受控目录并限制访问。
- **脱敏不是分类**：不要用「扫描 0 命中」推导「无敏感数据」。评估、值班与发布报告引用扫描结果时必须写清范围、文件数/提交数、规则版本、排除项、检查时间与证据路径（可参考 `docs/maintenance-rules.md` 与发布作业指导书）。
- **已知历史遗留（不写具体值）**：复盘材料指出旧 git 历史中存在已作废 token 的字符串、正式发布证据归档曾出现未脱敏的渠道密钥备份、以及部分历史文档/测试夹具含隐私或内网样式占位。这些遗留的理由与处置进展以发布负责人/独立复核的最新记录为准；**本工作树未对全历史/全部归档做重新扫描，不能给出「全仓/全部证据零明文」结论**。真实凭据一旦确认外泄，按「轮换/吊销 → 删除/脱敏 → 重扫 → 记录」处理。

## 5. 已知残余风险登记（v2.10.5 发版准备现状）

| 编号 | 残余风险 | 现状 / 影响 | 处置建议 / 后续 |
| --- | --- | --- | --- |
| R-01 | 板子默认明文 HTTP（局域网） | 令牌、任务内容可被同网段嗅探；仅靠受信内网或外部 TLS 反代 | 绑定回环或前置 TLS；配置 `GP_BOARD_ORIGINS`、`GP_BOARD_TRUSTED_PROXIES`；公网不暴露 |
| R-02 | 单 admin token 即最高权限；旧 `GP_BOARD_TOKEN(S)` 兼容 admin | token 泄露可全控；旧变量不迁移会长期保留 | 迁移 `GP_BOARD_TOKEN_MAP`，`/api/health.legacyAdminActive=false`；按环境分工发 token 并定期轮换；admin 轮换后记得设备需重新配对 |
| R-03 | UI 会话令牌经本机回环 `/session` 下发 | 同用户本机进程可读；不构成进程级鉴权隔离 | 依赖 DSH 宿主登录态与 OS 用户隔离；高敏环境不放任不可信本机进程；`uiAllowedHosts` 最小化 |
| R-04 | `exec` 白名单脚本/`sh_run`/`agent` 均不是沙箱；`approvalMode: auto`、`agentApproval: auto`、`allowUnscopedCwd`、`allowUntrustedPackages` 等显式放宽开关存在 | 配置不当等于放弃对应层保护；agent 提示词注入仍可能造成业务风险 | 保持默认 fail-closed；按最小权限配置 allowlist/白名单/根目录；开启 auto 类开关需受控环境与审批；定期复核 `worker_status` 告警 |
| R-05 | 维护写通道：nonce 表 FIFO 上限 1000；私钥/公钥安装为本机信任根；票据有效窗 ≤60 分钟（CLI 默认 10 分钟，面板默认 15 分钟） | 极端高频签票下旧 nonce 可能在有效窗内被淘汰；私钥或副机本机权限受损可绕过 | 控制签票频率与私钥文件 ACL；轮换公钥按 playbook §3.5；监控异常 maint 任务 |
| R-06 | 模式化脱敏不保证未知格式/编码；看板 `state.json` 落盘含明文 `maint_ticket`（直至清理）与任务内容 | 日志/状态文件若被非授权读取可能泄露；未知凭证格式可能漏出日志 | 限制 `state.json`/状态目录 ACL 与备份访问；发现泄露按事件处置；外部规则扫描在发布机上保留 |
| R-07 | 板子管理面无限流（除配对/operator 建单/签发码外）与无登录失败锁定；Python 线程模型可被连接层 DoS | 暴露在不可信网络时风险上升 | 板子仅在内网/回环+反代 TLS 后暴露；网络层限流/防火墙；单实例锁防双写 |
| R-08 | UI/无障碍残余待验收项：主面板机器卡仍仅点击（派工弹窗机器卡已键盘化）、按钮最小触达高度仍为 28px 待按 44px 评估、全站对比度审计未做、真实读屏/多视口/200% 缩放/减弱动效未人工验证；`TODO-2104-07`（Track B/P2）版本徽标/升级入口点击反馈未通过真实人工验收，不纳入本批实现、不计 PASS | U-01..U-04 已在 `8a4ca69` 修复并配 `ui-consolidated-v2103.test.mjs` 自动断言：整页滚动/主区保底高度/窄屏隐藏桌宠、派工失败在弹窗内 `role=alert` 并关联确认按钮且锁释放、加载/离线/空态 `data-state` 区分与离线不降透明度、畸形回包归一、切机保留模型并提示、配对弹窗移除假密码框、浅色桌宠收起条随主题、`prefers-reduced-motion`、桌宠主题事件同步与拖拽/切换状态机。自动断言不等于真实体验验收；旧 26/26 记录不是现行快照，以独立 tester 最新日志为准 | 仍按 `docs/ui-guidelines.md` §8 做真实 GUI/多视口/读屏/键盘签收；`TODO-2104-07` 留待后续维护版本；未验证项不得写成已通过 |
| R-09 | 发布审计与证据状态 | `docs/audit-2.10.3/` 与 `docs/audit-2.10.4/` 已跟踪存在且不追溯改写；当前 main 增量未形成新的版本发布归档、未做跨物理机 D1–D8、未做发布后 `verify:public`，本次文档同步未复核新候选的 D 矩阵、strict 审计输出或发布门禁结果 | 发布负责人以最新独立证据为准补齐证据/修订，或按规则取得用户书面豁免（四元组/版本绑定 waiver），不得口头视为通过；对外不宣称当前增量已发布/已全验 |
| R-10 | 历史 git 对象/旧证据中的凭据与隐私形态；当前 docs/audit-* 等历史归档不在本次修改范围 | 不能声称全历史/全归档清零；历史旧值需确认已轮换/用户风险接受 | 发布前由独立复核做范围明确的扫描并在对外说明中限定口径；真实外泄按流程轮换/清理/留痕 |
| R-11 | 跨平台/真机覆盖有限 | 自动测试/无头 Chromium 不能替代真实 DSH GUI、POSIX/多 Node 版本、不同 DSH 宿主版本与真机多机矩阵；本轮未在真实 GUI/读屏环境复跑 | 按发布作业指导书 D1–D8、真实 GUI/多视口矩阵与 CI 结果补齐证据；未验证项如实标注 |
| R-12 | `F-01`（PR #25 已落短期版；长期持久方案未实现）：maint done outbox 完成票据仍仅存于 Worker 内存 | PR #25 已实现 403 done outbox 隔离保留、`maint-ticket-*` reasonCode 白名单与先脱敏后截断，不再因 403 静默丢弃；残余边界为跨重启仍不自动补写（改由隔离保留供人工核对）；另注 PR #24 已知非阻断 P3 引号格式差异（无秘密泄漏） | 如需跨重启自动闭环，后续再以持久 completion capability 演进；不虚构为长期根治 |

## 6. 未验证 / 待验收声明（防止过度声称）

- 本文所引用的代码控制均有源码事实，但 **2026-12-28 的本次发版准备文档同步未执行完整 `npm run gate` / `prepublishOnly` / `verify:public` / 真机 D1–D8 / 真实 DSH GUI / 读屏 / 多视口验证**；只在隔离 worktree 运行了指定的轻量文档/守卫自检与定向测试，原始命令、退出码、WARN/skip 记录在交付回执中，不把局部自检写成整链通过。
- 自动测试（如 `client-render-smoke`、`console-update-notice.test.mjs` 的 CU-01～CU-04、`recheck-p2-fixes.test.mjs` R1/R3、`ui-consolidated-v2103.test.mjs` 的 U-01～U-04、`v2103-allfix-regressions.test.mjs` 等）仅覆盖其断言范围，不构成产品可用性/无障碍整体验收；本次文档收敛未重跑全部测试。
- 历史 U-05/U-06 的编号映射与关闭状态以独立 tester/安全审查最新原始记录为准，本文不将其写成已实现或已验收；`TODO-2104-07`（Track B/P2）开放且不纳入本批实现，`TODO-2104-06` 真实公网三渠道待正式发版后由发布门闭环，`F-01`（R-12）已落短期版但未实现跨重启持久 completion capability，不虚构为长期根治。
- B1-D 的 heavy 用例仍可能 skip、旧 ignored `install-manifest.json` 与当前文件摘要不符的环境告警、`check-text` 既有 WARN 基线均不被本文写成无告警通过；发布与凭据相关结论以发布机/独立复核的机器证据为准，本文件不替代 `docs/audit-<ver>/` 留档与独立审计、人类发布授权。

## 7. 事件响应速查

1. **疑似 token 泄露**：轮换对应板子 token（admin/机器/设备），撤销受影响设备（`/api/revoke`）或轮换 admin 使全部设备令牌失效；检查 `/api/health.legacyAdminActive`、事件与 worker 日志；清理/脱敏外泄材料并重扫；记录处置回执。
2. **维护私钥泄露**：按 `docs/operator-playbook.md` §3.5 生成新钥、逐台重装公钥、切换 Host `maintAuthKeyFile`、确认新票可用后删除旧公钥/旧钥；旧票在 TTL 后自然失效。
3. **恶意/异常任务**：用面板或 `board_fail`/`/api/mark` 置终态并留 note；worker 侧用 `worker_control cancel` / `drain`；保留 `state.json`、日志与任务快照作为证据，不在生产环境直接改源码。
4. **发布前发现真实凭据进入归档/包**：按 P0 处理——先轮换/吊销 → 删除/脱敏并重扫 → 记录闭环；不得以「稍后清理」带病发布。
5. **升级/重启异常**：查看 `node-op` 的 phase 与 note（`verified`/`pending-restart`/`failed`）、doctor 安装清单告警与 `%TEMP%\upgrade-<ver>-<host>.log` / `restart-*.log`；必要时用 `.bak-<ts>` 回滚并重启，再留痕。
