# 当前交接状态（仅保留最新快照，≤40 行）

> 更新时间：2026-12-28 | 更新人：AI Lead
> 规则：只写当前真实状态，每次阶段收尾直接覆写，不保留历史流水账；禁止写入本机绝对路径、账号名或凭据。

## 1. 最新主线基线
- 仓库版本：`v2.10.5`（`release/v2.10.5` 发版准备 Stage 1；**未发版、未取得发布授权、未 push**）。
- 源码基线：`5daf63578d191a10abd0fa0fed08d5bf0d08bff8`（本地 `main`，六处版本号与当前文档已同步）；`docs/audit-2.10.5/` 尚未创建。

## 2. 已合入变更（PR #13～#26）
- PR #13～#17：公开目录 JSON 上限 64 MiB（`PUB-07`）、`gate`/`prepublishOnly` 顺序固化（PR #14）、发布状态卡与 §6.6 外部锚点（PR #15）、`AGENTS.md`/`HANDOFF.md` 与 DSH Forge 合并入口（PR #16～#17）。
- Batch 1（PR #18～#22）：B1-A `NEW-01` 发布门直接执行仓库脚本与 `PUB-08`～`10` 守卫；B1-B `lib/safe-port.mjs` 与 solo-board fail-closed 绑定；B1-C `createUpdateChecker()` 隔离与测试安全端口迁移；B1-D `lib/bounded-exec.js`（4 MiB / 整树强杀）与 doctor 2000ms / workload 异步有界探针；B1-E 11 份纯文档收口。
- PR #23：`BoardServer.request_queue_size = 64` 与测试 `fetch` `err.cause` 脱敏诊断。
- PR #24（`588e36a`+`a9e5db6`）：DEF-01..04 + NEW-03 跨端脱敏（引号键、保留键名、Digest/OAuth、`PWD` 过脱敏、活跃 token 字面脱敏）。
- PR #25（`ae88fe2`+`ebc5277`+`379af89`）：F-01 短期版（403 maint done outbox 隔离）+ NEW-02（solo maint receipt 校验）+ reasonCode 白名单与先脱敏后截断。
- PR #26（`cac4b37`）：DEF-05（refund 失败不误报 `budget=refunded`）+ NEW-08（`writeStateJson`/`atomicWriteJson` 随机唯一临时名）。

## 3. 已闭环移出项
- `TODO-2104-01..04`（B1-B/C）、`TODO-2104-05` + `NEW-04`（B1-D，heavy skip 边界仍单列）。
- `F-01` 短期版（PR #25）、`DEF-01..05`、`NEW-01..03`、`NEW-08`（PR #18/#24/#25/#26）。

## 4. 当前 OPEN 与已知限制（不得计为 PASS）
- **`TODO-2104-07`（OPEN，Track B/P2）**：版本徽标/升级入口点击反馈未通过真实人工验收，延期至下一版。
- **`TODO-2104-06`（OPEN）**：工具 64 MiB 上限与离线测试已完成；真实公网三渠道 `verify:public` 待正式发版后由发布门闭环。
- **已接受/范围外残余**：PR #24 已知非阻断 P3 引号格式差异（无秘密泄漏）已接受不返工；`F-01` 未实现跨重启持久 completion capability；`NEW-08` 范围外旧临时名（如 `agent-budget.js`）未改。
- **既有告警与环境差异**：`check-text` 487 WARN 历史基线、deploy 旧脚本 15 WARN、plugcheck 旧 ignored `install-manifest.json` 摘要差异、默认档 `npm test` 4 条 skip（3 heavy + 1 符号链接权限）。

## 5. 审计边界与下一步
- **DSH 0.4.0 兼容审计范围**：2026-12-27 的 `0.4.0-rc.1` 基线取证与独立只读兼容审计裁决 `ZERO_INCOMPATIBILITY`（报告 `agy-0.4.0-compat-audit.md`，`dsh-hardgate` `379f9d4`）**仅针对 `dsh-hardgate`，不含 `dsh-job-board`**；本仓库未做 DSH 0.4.0 专项兼容审计。
- `docs/audit-2.10.3/` 与 `docs/audit-2.10.4/` 不追溯改写；本快照不含全量门禁、重型测试、跨物理机 D1–D8、新审计留档或发布授权。
- **下一步**：独立 tester 执行全量测试与门禁 → 完成 `docs/audit-2.10.5/` 归档 → 人类负责人授权后由 GitHub 发布门合并、打 tag、建 Release、`npm publish` 并闭环 `verify:public`。
