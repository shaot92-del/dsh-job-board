# 2.9.0 发版对照 WI-001 逐项自检（2026-12-13）

> 依据 `docs/release-work-instruction.md`（WI-001 v1.0）。状态：✅ 已过 / ⚠️ 部分 / ❌ 未做。

## 0. 一句话判定（四项前置）

| 前置 | 状态 | 证据 |
|---|---|---|
| 有 `docs/audit-2.9.0/` 且反证无 UNKNOWN | ✅ | counterproof 29 条 CP 全 EXECUTED，summary.json verdict=PASS |
| 跑完 D1–D8 真机派工 | ❌ | 2.9.0 未在真副机安装；D 矩阵沿用 2.8.27 结论（summary.md 已注明） |
| 在真副机装过一次 | ❌ | 尚未执行（worker-3/worker-1 仍是旧版；host 仍 2.8.28） |
| npm 包 sha1 与本地 tgz 相等 | ❌（待发布后核） | 本地 sha1 `ad79ef57…`；发布后 `npm view dist.shasum` 比对 |

**当前判定：按 §0 不许发。**

## 1. 开工条件 ✅
- 工作树干净（`git status --porcelain` 空；AUDIT-BRIEF / changes-*.patch / docs/audit-2.8.29 已移出）。
- 版本三处一致：package.json 2.9.0 / lib/worker/version.js:10 / lib/client.js:262。
- 基线：v2.8.28（8ff2773）；本次 head 1523b5e，tag v2.9.0。

## 2. 阶段 A 开发自检 ✅
- `npm run gate`：845 tests / 845 pass / 0 fail / 3 skip；pack-check 203 文件 / 1,811,442 B。
- check-text PASSED（339 文件）；plugcheck PASS（23 路由 / 26 工具）。
- `npm run gate:stable` 见下方 latest 结果（3/3）。

## 3. 阶段 B 全量审计 ⚠️
- 证据骨架：scope 20 文件、commands 5 条 exit=0、counterproof 29 条、summary.md、ui-render.md。
- 独立审计员（新会话、全量、无上下文）：`AUDIT-2.9.0-RESULT.md` — 进行中，结论待回填。
- 负向门禁（旧包 FAIL / 新版 PASS）已补，见 ui-render.md。

## 4. 阶段 C UI 走查 ⚠️
- 负向门禁 ✅（crash.bak 33/63 FAIL exit=1；2.9.0 81/81 PASS exit=0）。
- 数据翻转三态 + 七路径 × 三态截图 ❌（需人工在面板截图；smoke 已覆盖空/有数据/失败/弹窗重开/乱序响应五类状态）。
- 降级占位可见（`window.__dsbCrash`）❌ 待人工。

## 5. 阶段 D 真机安装 + 派工矩阵 ❌
- 未在副机原子安装 2.9.0；未跑 2.9.0 的 D1–D8。
- 前置：worker-3/worker-1 在线（board_status 三机 online）；host 重启会结束当前会话。
- 待办：worker-3 先装（`prep-upgrade-2900.cmd`，共享盘 `\\fileserver\share\_tools`），再 D1–D8 取证；worker-1 同步。

## 6. 阶段 E 发布 ⚠️
- tag v2.9.0 ✅（2026-12-13 重打；指向最终留档提交，`git rev-parse v2.9.0` 为准）；包 `wfcj-dsh-job-board-2.9.0.tgz` 203 文件 / 1812385 B，shasum `2e9735bf…c2d82`；npm publish ❌（本机 token E401，等 OTP）；GitHub Release ❌（无 gh CLI，需 token）；商城无需改；deprecate 无。
- tag 移动记录：1523b5e（首发）→ 2026-12-13 重打到最终留档提交（审计 P2-2 要求 tag 与证据同提交）；移动前后 `npm run gate` 与 `gate:stable` 均重跑通过。

## 7. 阶段 F 观察/回滚（发版后）
- 观察首 24h：面板可开、派工不白屏、任务进终态、副机 note 带 `worker:<machine>`。
- 回滚路线：配置 .bak → 插件 .bak 目录回滚 → npm 更高补丁 + deprecate；动作后 board_say 留痕。
## 门禁复跑记录（2026-12-13，主仓 C:\work\dsh-job-board @1523b5e）

| 轮次 | 结果 | 说明 |
|---|---|---|
| 第 1 次 gate:stable | run1 FAIL | 5 项 python 依赖失败（`board exited 9009` / PyYAML 9009）+ `no-internal-identifiers` 命中 `docs/audit-2.9.0/ui-render.md:5 (share-drive)`。前者是本机 PATH 未前置真实 Python（环境问题，非代码），后者已把共享盘字面路径改成 `<共享盘>` 占位 |
| 第 2 次 gate:stable | run1 ok / run2 FAIL | 唯一失败 `maint 任务：worker 认领后原地采集…维护任务没有进入终态`，日志含 `[solo-board] save-failed: EPERM … rename solo-board.json.tmp -> solo-board.json`。`lib/solo-board.mjs` 的重试块与 v2.8.28 逐字相同（`git diff 8ff2773 HEAD -- lib/solo-board.mjs` 为空），属 Windows 文件占用/杀软偶发，非 2.9.0 回归 |
| 第 3 次 gate:stable | **3/3 ok**（30.8s / 30.9s / 30.6s） | 全绿收口 |

结论：2.9.0 门禁在真实 Python 前置后稳定通过；两次失败分别为环境（PATH）与既有重试窗口偶发，均有复跑证据。`solo-board` 的 4 次紧重试无退避，作为 2.9.1 的低风险改进项记录（不阻塞本版）。

## 8. 审计复核与补齐（2026-12-13，de708a7）

独立审计 `AUDIT-2.9.0-RESULT.md` 结论 BLOCKED，逐项处置如下：

| 审计项 | 处置 | 证据 |
|---|---|---|
| P2-1 operator `/api/say` 归属按设备令牌指纹，换机/令牌过期后 403 | 已修：按 `created_by_role="operator"` 归属；设备令牌只留限速/审计 | de708a7；`board-pairing` R-2829-01 10/10；findings R-2829-01 |
| P2-2 §1.2 缺六件 | 补 `full-audit.md`（含处置）、`usability.md`、`deploy.md`、`negative-gate.txt`、`gate.log`、`coverage/` 日志 | 本目录 |
| P2-2 coverage 悬空、命令只 5 条 | 补 `coverage/*.log`；`commands/results.jsonl` 扩为 9 条（gate/unit-test/gate-stable/negative-gate 等） | `commands/` |
| P2-2 base-head 与 tag 不一致 | 重打 tag：`v2.9.0` → de708a7；`scope/base-head.txt` 同步 | `git rev-parse v2.9.0` |
| P3-1 changed-files 漏 tools/board_server.py | 重生成 `git diff --name-status v2.8.28..HEAD`（28 项） | `scope/changed-files.txt` |
| P3-6 summary 数字陈旧 | 更新为实测：gate 850/847/0/3、gate:stable 3/3、pack 203/1,812,385 B | `summary.md` |
| R-2829-01 未登记 | 已登记 findings（fixed-in-2.9.0） | `docs/review/findings.json` |
| D1 / 副机 `plugin=2.9.0` / npm sha1 / 真机截图 | **仍未解决**：需用户授权重启与副机窗口、npm OTP、真机联调；见 `deploy.md`/`usability.md` | 本文件 §5/§6 |

**结论：代码与证据链闭合；发布仍待 D 阶段与 npm OTP 人工放行。**