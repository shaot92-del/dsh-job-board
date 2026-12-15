# v2.9.7 — 修复自检横幅含错误时无法折叠（UI 热修）

## 修什么

1. **自检横幅含 `error` 级检查项时无法折叠、缺少「收起 ▴」按钮**（`lib/client.js`）
   - 根因：服务端 `/api/board/ui/doctor` 在存在 `error` 级检查项时返回 `ok: false`（同时仍带 `version` 与 `checks`），客户端原将 `doctor.ok === false` 一律当作「自检不可用」，把折叠态单行条与「收起 ▴」按钮全部拦住。
   - 修复：改用同文件已有 `doctorOffline = Boolean(doctor && doctor.ok === false && !doctor.version)` 判定；仅在真正自检不可用（接口请求失败或插件未加载、无 `version`）时强制展开且不显示收起按钮；自检可达但含 `error` 级检查项时照常显示「收起 ▴」，点击或刷新命中折叠记忆时折叠为 `dsb-doctor-collapsed` 单行摘要条（保留错误与警告计数）。
2. **补齐前端渲染回归测试**（`scripts/client-render-smoke.mjs`）
   - 保留 U1-d（真正自检不可用强制展开且无「收起 ▴」）；更新 U1 静态负向门禁为校验 `doctorOffline` 与两处对称条件；新增 U1-g1 / U1-g2 / U1-g3 覆盖可达含错自检的展开按钮、点击折叠落盘记忆与初始记忆折叠态。
3. **版本与文档同步 `2.9.7`**（`package.json`、`lib/worker/version.js`、`lib/client.js`、`docs/operator-playbook.md`、`CHANGELOG.md` 五处同步）。

## 怎么验

- `npm run gate`：**PASS**（`exit=0`）— 877 tests / 874 pass / 0 fail / 3 skip（26.3s）；pack-check **205 文件 / 1,811,598 B**（unpacked 3,969,211 B）。
- 前端渲染 smoke（`scripts/client-render-smoke.mjs`）：**PASS** — **97/97 项**（含 U1-d 与新增 U1-g1/g2/g3，插件 `v2.9.7` 常显于面板标题区）。
- 审计留档（`docs/audit-2.9.7/`）：
  - `audit-collect --version 2.9.7 --base v2.9.6`：5/5 命令 exit=0（check-text / plugcheck tools=18 routes=38 / smoke-client 97/97 / unit-test 877 / pack-check）。
  - `counterproof/summary.json`：`verdict=PASS`（6/6 EXECUTED）。
  - 独立复审 `review-297`：**PASS**（无 P0/P1/P2）。
- 面板与环境手测：
  - 部署并重建 profile `install-manifest.json` 后确认自检恢复；
  - 在自检存在 `error` 级检查项时确认展开态显示「收起 ▴」按钮，点击后折叠为单行摘要条，刷新页面后折叠记忆生效、再点单行条可展开。

## 已知限制

- 本版为纯 UI 热修，无后端逻辑改动；真机 D1–D8 派工矩阵待发布部署后由主控补跑回填（见 `docs/audit-2.9.7/summary.md` 五节）。
- 本地 profile 若存在「安装完整性异常」`error` 告警，需确保该 profile 目录下的 `install-manifest.json` 已随当前安装版本同步重建。
- 本轮为增量复审（`review-297`），未执行全量独立审计；码道全盘审计（`codearts-audit-296`）因上游 900s 超时未产出报告，待拆分任务重跑。

## 回滚方式

1. **npm**：发布更高补丁版覆盖 `latest`，并用 `npm deprecate @wfcj/dsh-job-board@2.9.7 "<原因>"` 标记坏版本（已发布版本不可撤销）。
2. **本地 / 副机回滚**：重装 `2.9.6` tgz（或将插件目录回退至升级前 `.bak-<ts>` 备份）并重启 DSH，同步确认 `install-manifest.json` 与回退版本一致。
3. 回滚后请在板上 `board_say` 留一句并补记 `docs/audit-2.9.7/summary.md`。
