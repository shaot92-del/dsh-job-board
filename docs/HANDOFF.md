# 当前交接状态（仅保留最新快照，≤40 行）

> 更新时间：2026-12-27 | 更新人：AI Lead
> 规则：只写当前真实状态，每次阶段收尾直接覆写，不保留历史流水账；禁止写入本机绝对路径、账号名或凭据。

## 1. 最新主线基线
- 仓库版本：`v2.10.4`（维护模式）；本快照仅做文档同步，不表示已发版或已取得发布授权。
- 最新 `origin/main`：`dedaa090ed553f3b5563228ce3970744483f4b5a`
- PR #14 已落地门禁顺序：`npm test` 后 `check-release-audit --strict`，再 `pack-check --require-rules`；`prepublishOnly` 先跑嵌套 `gate`，再做顶层严格审计。
- PR #15 已落库发布状态卡模板与 sidecar 外部锚点口径（`docs/templates/release-status-card.md`、`docs/release-work-instruction.md` §6.6）。

## 2. Batch 1 已合入（PR #18～#21）
- B1-A（PR #18）：NEW-01 公开发布门直接执行仓库脚本，覆盖 PUB-07/08/09/10 守卫；目录 JSON 上限 64 MiB、文本 8 MiB、tarball 64 MiB，HTTP 默认 15 秒且由 `AbortController` 取消，git 30 秒 / npm pack 60 秒 / 市场退避封顶 30 秒。
- B1-B（PR #19）：新增 `lib/safe-port.mjs` 统一 WHATWG 禁用端口，`lib/solo-board.mjs` 绑定前 fail-closed，测试基建共用。
- B1-C（PR #20）：测试侧统一安全端口与隔离，消除固定端口冲突类偶发因素。
- B1-D（PR #21）：新增 `lib/bounded-exec.js`（默认 4 MiB 输出上限、超时/取消整树强杀），doctor rescue/workload 探针改异步有界且 fail-closed；rescue 默认超时 2000ms。

## 3. 当前未闭环（不得记为 PASS）
- **`TODO-2104-06`（OPEN）**：工具 64 MiB 上限与离线测试已完成；真实公网三渠道 `verify:public` 留待下次正式发版后由发布门闭环，本地不记作通过。
- **既有告警**：`check-text` 487 WARN 仍为历史基线（旧审计目录长行 JSON），未清零；deploy 旧分发脚本 15 WARN、plugcheck 关于旧 ignored `install-manifest.json` 与当前 `lib/index.js`/`lib/client.js` 大小哈希不符的 stderr 告警属环境差异，不计无告警通过。
- **B1-D 验证边界**：heavy 集成用例仍可能被 skip，整链/真机证据未在本批形成，skip 不计 PASS；`TODO-2104-05` 的 doctor 探针代码已改造，但本快照不把 heavy 整链记为已验收。
- **`TODO-2104-07`（OPEN，Track B/P2）**：版本徽标/升级入口点击反馈未通过真实人工验收，不纳入本批实现、不计 PASS，保留至后续维护版本。
- **内部安全审查 `F-01`（P2，未修）**：maint done outbox 在板确认前遇 Worker 重启，内存票据丢失致 403 `maint-ticket-required` 被当永久拒绝而清理 outbox；建议后续以可恢复 completion capability 修复并补故障回归，不计 PASS。

## 4. 审计与证据边界
- `docs/audit-2.10.3/` 与 `docs/audit-2.10.4/` 已跟踪存在且不追溯改写；当前 main 增量未形成新的版本发布归档，未做跨物理机 D1–D8，未做发布后 `verify:public`；本文不替代独立审计与人类发布授权。

## 5. 下一步
- 待正式发版获授权并执行后，按 `docs/release-work-instruction.md` §6.5 与 `docs/templates/release-status-card.md` 由发布门闭环真实三渠道校验、状态卡与归档；之前保持 OPEN 标注。
