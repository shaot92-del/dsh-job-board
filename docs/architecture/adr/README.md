# 架构决策记录（ADR）索引

> 适用版本：`@wfcj/dsh-job-board` v2.10.5（源码基线 `5daf63578d191a10abd0fa0fed08d5bf0d08bff8`，PR #13～#26 已合入，发版准备中不虚构发版；v2.10.3 决策快照起点为 `b18c59980b39961fc0dd887f836ba22958a28a9f`，首版整理基线 `777855ade2ec17d37cce8466f65d2c9191fd9839`）；整理日期：2026-12-19，同步日期：2026-12-28。
> 说明：这些 ADR 是依据对应时点仓库代码、配置、测试与发布脚本回溯整理的**历史决策快照**，保留历史引入说明与当时的版本、路径语境；除明确标注的版本基线勘误外不重写正文。如未来改变实现，应新增 ADR 标明 supersedes 关系；当前版本常量与行为以最新代码和 MR-01 为准。

| ADR | 决策 | 状态 | 主要证据 |
| --- | --- | --- | --- |
| [ADR-001](ADR-001-single-package-dual-role.md) | 单包双角色与 worker 拉取模型（Host/面板与 worker 同包；不再经 remote-agent/hub 派发） | 已采纳 | `package.json`、`cordis.patch.yml`、`lib/index.js`、`lib/worker/worker.js`、`lib/worker/index.js` |
| [ADR-002](ADR-002-fail-closed-gates.md) | 默认 fail-closed 与分层门禁（exec/agent/maint/配置/路由/发布） | 已采纳 | `lib/worker/config.js`、`exec-runner.js`、`agent-gate.js`、`maintenance.js`、`lib/index.js`、`tools/board_server.py`、`scripts/check-maintenance-rules.mjs` |
| [ADR-003](ADR-003-board-id-and-server-metadata.md) | 板子稳定身份 `boardId` 与 `server { version, build }` 元数据（Python 主机板 + solo 本机板；H-05） | 已采纳 | `tools/board_server.py`（`_new_board_id`、`SERVER_META`、`board_snapshot`、`load_state`）、`lib/solo-board.mjs`、`docs/api-contract.md`、`test/worker/board-id-metadata.test.mjs`、`test/worker/v2103-allfix-regressions.test.mjs`（ALLFIX-H05-1） |
| [ADR-004](ADR-004-console-update-notice-boundary.md) | 控制台更新提示边界：只读检查、可操作升级指引、不自动安装、非模态 region 不设 Tab 陷阱（U-03） | 已采纳 | `lib/index.js`（`latestReleaseVersion`、`update-check`）、`lib/client.js`（版本徽标、`#dsb-update-guide-panel`）、`test/worker/console-update-notice.test.mjs`、`test/worker/ui-consolidated-v2103.test.mjs`（U-03） |
| [ADR-005](ADR-005-signed-maintenance-tickets.md) | 维护通道：只读默认开、写动作本地信任锚 + Ed25519 一次性票据；H-03 加固先验哈希/重启语法/锁/路径校验 | 已采纳 | `lib/worker/maintenance.js`、`maint-verbs.js`、`maint-ticket.js`、`scripts/maint-ticket.mjs`、`scripts/enable-maint-write.ps1`、`test/worker/v2103-allfix-regressions.test.mjs`（ALLFIX-H03-1～H03-4） |
| [ADR-006](ADR-006-audit-evidence-freshness-and-waivers.md) | 审计证据新鲜度与豁免限制（`check-release-audit --strict` + 版本绑定 waiver） | 已采纳 | `scripts/check-release-audit.mjs`、`scripts/check-deploy-defaults.mjs`、`package.json` 的 `gate`/`prepublishOnly`、`docs/release-work-instruction.md` |
| [ADR-007](ADR-007-same-origin-host-proxy-and-ui-guard.md) | 浏览器只访问同源 Host 路由，三层 UI 守卫与每进程会话令牌 | 已采纳 | `lib/index.js`（`uiGuard`、`UI_WRITE_ROUTES`、`/api/board/ui/session`）、`lib/client.js`（`UI_HEADERS`、会话重试）、`scripts/ui-guard-smoke.mjs` |
| [ADR-008](ADR-008-pairing-roles-and-device-tokens.md) | 手机扫码配对：只签发 operator/viewer 设备令牌，admin 不下发，admin 轮换即失效；operator `/api/say` 仅限 operator 角色所建任务（同板 operator 视为同一操作员）并受限流（H-05） | 已采纳 | `tools/board_server.py`（配对/令牌/角色分类/`do_say`）、`lib/board-pairing.js`、`docs/pairing-protocol-v2.md`、`docs/api-contract.md`、`test/worker/v2103-allfix-regressions.test.mjs`（ALLFIX-H05-2） |

## 相关但未单独立 ADR 的约束

- **单实例写板与双板语义**：`tools/board_server.py` 强制单机单实例写同一 `state.json`（锁文件 fail-closed、`SO_EXCLUSIVEADDRUSE`、写盘失败回滚），`lib/solo-board.mjs` 对齐关键安全基线（1 MiB body、413、唯一 `.tmp` + Windows 重试、脱敏、终端状态不回滚）；详见 `docs/architecture/architecture.md` §6 与 `docs/maintenance-rules.md` MR-03/MR-04。
- **版本号六处同步（MR-01）**：`package.json`、`lib/worker/version.js`、`lib/client.js`、`CHANGELOG.md` 首标题、`tools/board_server.py` 的 `SERVER_VERSION`、`lib/solo-board.mjs` 的 `SOLO_SERVER_VERSION` 回退常量；其中前四处由 `check-text` 校验，MR-01 校验全部六处。
- **维护期变更边界**：`docs/maintenance-rules.md` 的 MR-01～MR-10 与 L0～L3 准入矩阵是当前维护期治理约束；本文档任务只改文档，不改变这些规则。
- **最终合流后的残余口径**：U-01～U-04 已落地并有自动断言（`test/worker/ui-consolidated-v2103.test.mjs`）；后续不得以旧“U-05/U-06 未出现”口径推断其已实现或已验收，真实 DSH GUI/读屏/多视口与跨物理机 D1–D8 证据以独立 tester/安全审查的最新记录为准。`docs/audit-2.10.3/` 与 `docs/audit-2.10.4/` 已跟踪存在且不追溯改写；当前 main 增量未形成新版本发布归档、未做跨物理机 D1–D8、未做发布后 `verify:public`，本索引不替代独立审计与人类发布授权。
