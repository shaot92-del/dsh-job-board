# 2.9.0 发布审计留档

> Historical correction（2026-12-13）：2.9.1 提交曾顺带更新本文件里的 pack 指纹与测试数字；这里保留当年原始记录、不做改写，仅以本句标注该历史变更，后续审计以对应版本的留档为准。

- 版本：2.9.0
- 基线：v2.8.28（8ff2773）；审计范围 v2.8.28..de708a7（最终发布提交；tag v2.9.0 已重打指向该提交）
- 采集：`node scripts/audit-collect.mjs --version 2.9.0 --base v2.8.28`（骨架；门禁命令由主控补录 9 条，见 `commands/results.jsonl`）
- 范围：`scope/changed-files.txt`（28 项：20 个 lib/scripts/test 文件 + `tools/board_server.py` + docs/audit 留档）
- 反证：`counterproof/paths.json` 30 条 CP 全部 EXECUTED（CP-30 = 审计 P2-1 回归）；`counterproof/summary.json` verdict=PASS（UNEXECUTED/UNKNOWN=0）
- 外部审计：`full-audit-report.md`（2.8.28，150 行）+ 沙箱实测；安全/代码双审见 REVIEW-sec01b-*.md；2.9.0 独立复审 `full-audit.md`（BLOCKED + 处置记录）

## 门禁

| 门禁 | 结果 |
|---|---|
| `npm run check-text` | PASSED（818 文件 / 479 warning，均为 long-line） |
| plugcheck（38 路由 / 插件可加载 / 18 工具） | PASS |
| `npm run smoke-client` | PASS |
| `npm run unit-test` | PASS 850 / 847 pass / 0 fail / 3 skip（独立 `node --test`：852/849/0/3） |
| pack-check | PASS 203 文件 / 1,812,488 B（unpacked 3,959,043 B） |
| `npm run smoke` | 15/15 |
| `npm run gate:stable` | 3/3（101s；33.4/34.7/33.0s；日志 `coverage/gate-1..3.log`） |
| `npm run check-release-audit` | PASS |
| `npm run check-maintenance-rules` | 10/10 PASS（MR-10 tests=98 registered） |
| `npm run gate`（复合） | PASS exit=0（30.6s；含 850 测试 + pack-check） |
| 负向门禁（旧 bundle） | 33/63 FAIL exit=1（符合预期；`negative-gate.txt`） |

## 本轮内容

- **批次 1**（LOG-01 P1）：taker 不一致 400、holder 前缀优先认领者判定、孤儿 stale 重占租、续接不清 status。
- **批次 2**（LOG-02/03/04 + UI-01/02）：holder/taker 续接矩阵、running 心跳即时落盘、单实例锁 host|pid、扫码弹窗清码/seq 防旧响应、三弹窗 a11y。
- **SEC-01**（P2）：每设备随机令牌（sha256 落库、7d TTL、`/api/revoke`）、`admin_fp` HMAC 绑定、fail-closed、devices 自愈与 256 上限、body 编码 403；**破坏性变更**：旧静态派生 app token 默认 401。
- **CR-2828 补漏**：operator 建单锁内上限、鉴权先于读体、内部字段剥离、路由分类自检 + 9 个回归用例。
- **DOC-01**：MR-01 安装示例版本一致检查，四份文档对齐到 2.9.0。
- **复核修复（审计 P2-1）**：operator `/api/say` 归属改为按身份（同一板子 operator 视为同一操作员），换机/令牌过期后仍可对旧任务发言；`board-pairing` R-2829-01 回归 10/10；`findings.json` 登记 R-2829-01。

## D 矩阵（2.8.27 真机结论沿用；2.9.0 部署后重测版本探针）

| # | 项 | 结论 | 证据 |
|---|---|---|---|
| D1 本机 exec | BLOCKED（host / 本地等价） | 板子 hub 无 host 节点，无法经板派发到本机；2.8.27 以本地 `probe-exec-ok.ps1` 等价验证 exit=0 |
| D2 worker-1 exec scriptPath | PASS（2.8.27 沿用） | stage=exec exit=0 dur=1265ms |
| D3 worker-1 agent 默认模型 | PASS（2.8.27 沿用） | answer="2" dur=1188ms preset=standard |
| D4 worker-1 agent 本机模型 | PASS（2.8.27 沿用） | blocked agent-model-unavailable 含可用清单 |
| D5 worker-1 agent 云模型 | PASS（2.8.27 沿用） | done 有 answer |
| D6 worker-3 agent | PASS（2.8.27 沿用） | worker-3/39944-f6c63503 done answer="2" dur=1345ms |
| D7 worker-1 不存在模型 | PASS（2.8.27 沿用） | 宿主正确返回 blocked agent-model-unavailable（无该模型，属预期拒绝） |
| D8 版本探针 | PASS（2.8.27 沿用） | plugin=2.8.27 node=v24.21.0 workerMode=on allowlist=1 agentAllowlist=1；2.9.0 部署后必须重取 `plugin=2.9.0` 才算升级成功 |

## 已知放行项与残余风险

- **BREAKING**：旧静态派生 app token（`ui/<role>/<fp>` 派生）默认拒绝；用户需重新扫码或临时 `GP_BOARD_LEGACY_APP_TOKENS=1`。升级说明已写 `docs/operator-playbook.md`。
- **LOG-03 迁移兜底保留**：心跳即时落盘已修根因，`load_state` 的 1h 容差兜底仅作边界防御（安全复核已实测「删兜底仍绿」，保留不减风险）。
- **`maint-verbs-restart-script.test.mjs` 超时 20s→90s**：并发负载下 exec 测试自身稳定性，非放宽断言。
- **`transport.test.mjs` 预置抖动**（与基线逐字节相同）：偶发 `fetch failed`，已在 2.8.28 留痕，未在本版修改。
- **admin_fp 为 64-bit 截断**：可离线校验但非密钥语料，已知回归面；不改格式。
- **设备表上限 256 条按 last_seen 淘汰**；`x-board-device-id` 头非必需（旧客户端兼容）。
- **单实例锁**：跨主机默认 exit=2，`GP_BOARD_ALLOW_MULTIHOST=1` 打印 warn 后继续（多机共盘需显式开启）。
- **D1 未真机复测**：host 无 hub 节点，沿用本地等价验证。
- 仓库根遗留未跟踪 `install-manifest.json`（2.8.24）告警不影响门禁。

## 手机扫码真机联调（2.9.0 发版后）

1. 主机 DSH 重启后面板右上「手机图标」出码（admin 会话）；
2. 手机同局域网扫码 → 自动进应用态，`/api/board` 可读、可建 agent 单、`/api/say`；
3. 手机端 exec/maint/beat/take → 403；`/api/revoke` 仅 admin；旧静态 token → 401；
4. 码复用 409、过期 410、第 6 个活跃码 429；admin 换密后旧手机设备令牌仍有效（按设备发），admin 被移除后设备令牌失效（fail-closed）；
5. 关闭弹窗再开：旧码不显示、旧请求不覆盖新码；Tab 在弹窗内循环、Esc 关闭。

## 发布判定（2026-12-13 复核后）

**结论：代码与证据链已闭合，但整体仍按 BLOCKED 处理，未发布。**

- 已关闭：P2-1（operator 发言归属）、P2-2 六件留档与 coverage 悬空引用、base-head 与 tag 不一致（tag 重打到 de708a7）、P3-1/P3-6 数字、R-2829-01 登记。
- 未关闭（WI §0）：D1 本机 exec 无 host 节点；D 阶段副机未装 2.9.0（无 `plugin=2.9.0` 探针）；npm 未发布（需 OTP，发布后核对 sha1）；真实面板三态与七路径截图未采集（见 `usability.md`）。
- 发布动作前置：用户授权重启本机 DSH + 副机升级窗口 + 提供 npm OTP；全部就绪后重跑 `npm run gate` 与 `gate:stable`，再按 `release-checklist.md` D 段执行。
