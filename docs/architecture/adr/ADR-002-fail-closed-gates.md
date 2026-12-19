# ADR-002：默认 fail-closed 与分层门禁

- 状态：已采纳（现行实现，v2.10.3 回溯记录）
- 日期：2026-12-19（整理日期）
- 相关：`lib/worker/config.js`、`exec-runner.js`、`agent-gate.js`、`maintenance.js`、`maint-verbs.js`、`lib/index.js`、`lib/shell.js`、`tools/board_server.py`、`cordis.patch.yml`、`scripts/check-maintenance-rules.mjs`

## 背景

本项目连接多台主机执行远程任务，安全事件复盘反复表明「默认放行 + 事后打补丁」会造成真实越权/远程代码执行风险（例如默认工作目录回退用户主目录、内联命令放行、空 allowlist 视为不限、未配置升级白名单仍安装、维护只读被扩成命令面等）。维护期规则要求任何默认安全策略不得静默放宽。

## 决策

1. **配置默认 fail-closed**（`cordis.patch.yml` 与 `lib/worker/config.js`）：`workerMode: 'off'`、`autoDispatch: false`、`allowInline: false`、`agentEnabled: false`、`approvalMode: 'manual'`、`agentApproval: 'confirm'`、`allowedRoots: []`（空拒绝，除非 `allowAllRoots: true`）、`maintenanceWriteEnabled: false`、`allowUntrustedPackages: false`；`execCwdRoot`/`agentCwdRoot` 未配置时任务直接拒绝（`cwd-root-unset`/`agent-cwd-unset`），仅在显式 `allowUnscopedCwd: true` 时放开并在 `worker_status` 持续告警。
2. **exec 纵深**：只接受绝对 `.ps1`、`..` 拒绝、realpath 目录边界白名单（`isWithin`）、`approvalMode: auto` 仅放行 `execAutoAllowlist`、内联默认拒绝（显式允许上限 64 KiB）、只解析绝对可用的 `pwsh.exe`（不回退裸命令名）、子进程环境过滤敏感键、超时杀进程树、输出限流与脱敏。
3. **agent 纵深**：`agentAllowlist`、`agentPromptGate`（默认规则 + `extraRules`、硬上限 256 KiB）、`agentTools`/`agentPreset`、模型与 cwd 校验、每日预算、人工审批（128-bit 指纹绑定 model/provider）、`worker-*` 会话 `tools.restrict` 拒绝写工具；`tools.restrict` 不可用或根事件订阅失败即 drain 停止认领。
4. **维护通道分层**：只读动词固定表（`version/status/config/logs`）不 spawn、不读任意路径、不接命令；写动词默认关闭，须副机本地写开关 + 公钥信任锚 + 签名票据（见 ADR-005）；`config-set` 只允许 5 个冻结键且默认 `dryRun=true`；升级默认要求 `trustedPackages` 白名单与 64 位 sha256；`approve` 只允许本机、agent 模式、对应 `agent-approval-required` 的任务。
5. **服务端鉴权与路由 fail-closed**：板子无 token 拒绝启动；POST 路由分类互斥（未分类 500）；机器 token 禁 admin 路由，task 路由缺失归属视为拒绝；operator 仅能建受限 agent 任务；请求体/字段类型/容量前置校验；写盘失败回滚内存并返回 500 而不继续。
6. **发布门禁 fail-closed**：
   - `check-identifiers --require-rules` / `pack-check --require-rules`：无真实外部规则时严格模式拒绝；默认模式并入 20 条内置凭证规则。
   - `check-deploy-defaults`：`share` 检查三态，未设 `DSH_SHARE_DIR` 默认 exit 1；仅显式 `DSH_ALLOW_SHARE_SKIP=1`/`--allow-share-skip` 且非严格时输出 `INCOMPLETE — share: SKIPPED`；`prepublishOnly` 用 `--require-share` 强制真实共享盘。
   - `check-release-audit --strict`：禁止 `DSH_SKIP_RELEASE_AUDIT=1` 绕过，要求真机新鲜证据（见 ADR-006）。
   - `check-public-channels`：三渠道任一 FAIL/超时即 exit 1（见 `docs/release-work-instruction.md` §6.5）。
   - `prepublishOnly` 与 `gate` 串接上述强制开关（由 MR-09 机械对账）。
7. **显式放宽必须留痕**：如 `allowUnscopedCwd`、`allowUntrustedPackages`、`approvalMode: auto`、`agentApproval: auto`、`allowInline: true` 等均需运维显式配置并在文档/运行态中可见；不得通过删断言、放宽默认值或调低门禁换绿。

## 后果

- 新装/升级默认不会自动执行任意任务；但用户首次配置必须显式填写 `execCwdRoot` / `agentCwdRoot` / `allowlist` / 角色与 token，否则任务会被拒（有明确 reason 与文档可查）。
- 发布机环境要求更高：必须配置真实外部标识规则与共享盘目录，否则 `prepublishOnly` 拒绝；本地无共享盘调试需显式 `DSH_ALLOW_SHARE_SKIP=1` 且不能冒充发布通过。
- 残余风险：白名单脚本/agent 本身不是沙箱、显式放宽开关、模式化脱敏与外部规则覆盖范围有限；已登记于 [../threat-model.md](../threat-model.md) §5。

## 证据

- `cordis.patch.yml`（6 项默认值，MR-06 锁）；`lib/worker/config.js`（`CONFIG_LIMITS`、`resolvePwshPath`、`normalizeConfig`）。
- `lib/worker/exec-runner.js`（`checkScriptAccess`、`isWithin`、`buildChildEnv`、`MAX_INLINE_CHARS`）。
- `lib/worker/agent-gate.js`、`lib/worker/agent-approval.js`、`lib/worker/index.js`（`WORKER_SESSION_DENY`、restrict fail-closed）。
- `tools/board_server.py`（`_role_allows`、`_POST_ROUTE_CLASSES`、`do_create`/`do_claim`/`do_mark`、容量与限速）。
- `scripts/check-release-audit.mjs`、`scripts/deploy/check-deploy-defaults.mjs`、`package.json`、`scripts/check-maintenance-rules.mjs`（MR-05/06/09）。
