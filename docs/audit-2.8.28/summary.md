# 2.8.28 发布审计留档

- 版本：2.8.28（基线 v2.8.27 = 20c5c23；提交 `c672e07`）
- 采集：`node scripts/audit-collect.mjs --version 2.8.28 --base v2.8.27 --coverage`（6 条命令，全 exit=0）
- 变更范围：`scope/changed-paths.diff`、`scope/changed-files.txt`（lib/scripts/test 15 个）；**`tools/board_server.py` 是 P0/P1 修复点，但 audit-collect 的 `--` 范围只有 lib/scripts/test，故在 `counterproof/paths.json` 由人工补入 CP-01..CP-05**
- 反证：`counterproof/paths.json`（20/20 EXECUTED）、`counterproof/summary.json`（verdict=PASS）
- 外部审计：`2.8.28-audit-report.md`（13 条 SEC-2828-01..13）→ `2.8.28-audit-recheck.md` → `2.8.28-audit-final.md` → `2.8.28-audit-final-recheck.md`（结论：P0/P1/P2 + P3-09/12/13 已修；边界放行与 smoke 抖动由主控裁定）

## 门禁

| 项 | 结果 |
| --- | --- |
| unit-test | 826 tests / 823 pass / 3 skip / 0 fail |
| coverage-node-test | exit 0（`coverage/coverage-node-test.log`、`coverage/raw/`） |
| check-text / plugcheck / smoke-client / pack-check | exit 0；plugcheck routes=38；pack 196 文件 / 1,780,484 B |
| npm run smoke | 15/15 passed（`commands/smoke-all.log`；dispatch-recovery-smoke 按既有 SKIP） |
| npm run gate:stable | 3/3 ok 27.2 / 26.5 / 26.7s（`commands/gate-stable.log`；此前两轮失败均为非本版抖动，已留痕） |
| check-release-audit | 本文件生成后跑 |

## 本轮内容（4 类）

1. **手机扫码接板（新功能）**：板子 `POST /api/pair/code` + `POST /api/pair`（免 token 兑换，6 位 Crockford 码、TTL 120s、活跃码 ≤5、按 IP 5/min）；`operator` 角色只读全板 + 仅能 `POST /api/create`、`/api/say`（maint/exec/票据与所有状态写面 403）；`viewer` 只读 `health`/`board`；派生 token 只暴露哈希。
2. **插件侧**：`/api/board/ui/pair`（POST-only、host+peer 双回环校验、UI 会话守卫、solo 拒绝）；面板二维码弹窗；新增 `lib/board-pairing.js`、`lib/board-net.js`、`lib/vendor/qrcode.js`；`docs/pairing-protocol-v2.md` + playbook 章节。
3. **安全收口（SEC-2828）**：P0 `operator` 空 mode 归一 `agent`（服务端 + `migrate_operator_tasks()` 旧 state 迁移 + `lib/worker/executor.js` 纵深兜底 `blocked / operator-mode-forbidden`）；P2 QR 回环地址补全；P3 非字符串 mode → 400、vendor 来源可核验、受信代理 XFF 前提提示。
4. **边界放行（主控裁定）**：`lib/worker/executor.js`（P1 安全修复必需，工单 §6 未列）与 `test/worker/board-token-map.test.mjs`（工单 §4 明确要求扩展、§6 漏列）放行；`scripts/reload-smoke.mjs`、`scripts/worker-merge-smoke.mjs` 仅路由计数 37→38。

## D 矩阵

2.8.28 只新增扫码配对通道与 operator 角色，**不改** exec 通道、agent 派工、模型预检与现有板子读写契约；三台机器在本次审计时仍运行 2.8.27，故 D 矩阵沿用 2.8.27 真机结论，部署 2.8.28 后逐项复跑（升级判据仍是副机回报 `plugin=2.8.28`）。

| 项 | 结论 | 机器/任务 | 备注 |
| --- | --- | --- | --- |
| D1 本机 exec | BLOCKED | host / 本地等价 | 板子 hub 无 host 节点，无法经板派发到本机；2.8.27 用本地 `probe-exec-ok.ps1` 等价验证 exit=0，playbook 已写明，本轮不变 |
| D2 worker-1 exec scriptPath | PASS（2.8.27 沿用） | worker-1 / d2-2826 | stage=exec exit=0 dur=1265ms；exec 通道本版未改 |
| D3 worker-1 agent 默认模型 | PASS（2.8.27 沿用） | worker-1 / d3-2827 | answer="2" dur=1188ms preset=standard；worker-1 审计时离线，待升 2.8.28 复跑 |
| D4 worker-1 agent 本机模型 qwen35-2b | PASS（2.8.27 沿用） | worker-1 / d4-2826 | blocked agent-model-unavailable，含可用清单 |
| D5 worker-1 agent 云模型 deepseek-flash | PASS（2.8.27 沿用） | worker-1 / d5-2826 | done 且有 answer |
| D6 worker-3 agent | PASS（2.8.27 沿用） | worker-3 / d6-2827 | 2.8.27 实例 worker-3/39944-f6c63503，done answer="2" dur=1345ms；worker-3 在线，待升 2.8.28 复跑 |
| D7 worker-1 不存在模型 | PASS（2.8.27 沿用） | worker-1 / d7-2826 | blocked agent-model-unavailable（宿主无目录时统一码） |
| D8 版本探针 | PASS（2.8.27 沿用） | worker-1 / maint-ver2827 | plugin=2.8.27 node=v24.21.0 workerMode=on allowlist=1 agentAllowlist=1；2.8.28 部署后必须重取 `plugin=2.8.28` 才算升级成功 |

## 已知放行项与残余风险

- **SEC-2828-06 / SEC-2828-10（放行）**：`test/worker/board-token-map.test.mjs` 与 `lib/worker/executor.js` 在工单 §6 的 13 文件清单外；前者工单 §4 明确要求扩展（§6 漏列），后者是 P1 安全修复必需的执行层兜底。主控放行并在 CHANGELOG/findings 留痕。
- **SEC-2828-07 / SEC-2828-11（环境抖动）**：`scripts/rescue-lifecycle-smoke.mjs` 20s 阈值偶发（与基线逐字节相同，非本版引入）；本轮主仓 `npm run smoke` 15/15、单跑 3/3，按环境抖动处理，后续单独修等待逻辑。
- **`test/worker/transport.test.mjs` 超时用例抖动**：本轮发现「timeoutMs:50 + 不响应」在负载高时会拿到 `fetch failed` 而非「请求超时」，该文件与基线逐字节相同（预置抖动）。已留痕，未在 2.8.28 内修改。
- **SEC-2828-12（未 pinned）**：`lib/vendor/qrcode.js` 只记录上游 URL + 本地 SHA256，没有可核验的 commit；不再声称不存在的 commit，后续换 pin 版本时再补。
- **SEC-2828-13（部署前提）**：配了 `GP_BOARD_TRUSTED_PROXIES` 才信任 XFF，启动已提示「前置代理必须覆写 X-Forwarded-For」；行为未强制。
- **QR DNS 别名边界**：`127.0.0.1.nip.io` 这类解析型别名不做 DNS 解析拦截（属域名解析层边界），字面回环已全覆盖。
- 仓库根有 2026-12-05 遗留的未跟踪 `install-manifest.json`（2.8.24，gitignore 覆盖），gate 会打印安装完整性告警，不影响门禁；下次部署会覆盖。

## 手机扫码真机联调（发版后）

1. 主机 DSH 重启后 `docs/operator-playbook.md` 的扫码入口在面板右上「手机图标」；
2. 手机与主机同一局域网，扫 operator 码 → 手机端 `/api/board` 可读；
3. 手机建一条 agent 单 → host 认领执行；`mode=exec` / maint / beat / take → 403；
4. 码复用 → 409、过期 → 410、第 6 个活跃码 → 429；
5. admin 换密后旧派生 token 失效。
