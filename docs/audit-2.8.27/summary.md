# 2.8.27 发布审计留档

- 版本：2.8.27（基线 v2.8.26 = c78be2e0；提交 398a9919）
- 采集：`node scripts/audit-collect.mjs --version 2.8.27 --base v2.8.26 --coverage --crash-bundle <temp>/client-2.8.24.js`
- 变更范围：`scope/changed-paths.diff`、`scope/changed-files.txt`（代码/测试 9 个；元数据由 check-text + MR-01 覆盖）
- 反证：`counterproof/paths.json`（9/9 EXECUTED）、`counterproof/summary.json`（verdict=PASS）
- 命令：7 条全部符合预期（`commands/results.jsonl`；崩溃包 negative exit=1）

## 门禁

| 项 | 结果 |
| --- | --- |
| unit-test | 808 tests / 805 pass / 3 skip / 0 fail |
| coverage-node-test | exit 0（`coverage/coverage-node-test.log`） |
| check-text / plugcheck / pack-check / smoke-client | exit 0（pack 190 文件 / 1,747,434 B） |
| check-release-audit | 本文件生成后跑（`commands/release-audit.log`） |

## 本轮新增/变更（3 类）

1. **preset 兼容（AUD-03）**：`lib/worker/config.js` 把 legacy `agentPreset: default` 在未显式配置 `allowedPresets` 时迁移为 `standard` 并 warning；显式白名单优先、不迁移。
2. **doctor 诊断**：`lib/index.js` 在 `agentEnabled` 且 preset 不在白名单时输出 `preset-not-allowlisted` error（含白名单、实际值与 hint）。
3. **CI/跨平台修复入包**：`lib/worker/maint-verbs.js`（POSIX 路径）、`scripts/dispatch-recovery-smoke.mjs`、`test/worker/exec-auto-allowlist.test.mjs`（8.3 短名 native realpath）等。

## D 矩阵

2.8.27 不改派工/模型预检/板子路由，仅变更 preset 归一化与 doctor 文案；沿用 2.8.26 真机结论，并在升级到 2.8.27 后复跑 D3/D8。

| 项 | 结论 | 机器/任务 | 备注 |
| --- | --- | --- | --- |
| D1 本机 exec | BLOCKED | host / 本地等价 | 板子 hub 无 host 节点，无法经板派发；本地 probe-exec-ok.ps1 exit=0（playbook 已写明） |
| D2 worker-1 exec scriptPath | PASS | worker-1 / d2-2826 | stage=exec exit=0 dur=1265ms |
| D3 worker-1 agent 默认模型 | PASS（2.8.27） | worker-1 / d3-2827 | answer="2" dur=1188ms preset=standard，实例 worker-1/33688-46c28e81 |
| D4 worker-1 agent 本机模型 qwen35-2b | PASS | worker-1 / d4-2826 | blocked agent-model-unavailable，含可用清单 |
| D5 worker-1 agent 云模型 deepseek-flash | PASS | worker-1 / d5-2826 | done，有 answer |
| D6 worker-3 agent | PASS | worker-3 / d6-2827 | 2.8.27（inst worker-3/39944-f6c63503）preset=standard，done answer="2" dur=1345ms |
| D7 worker-1 不存在模型 | PASS | worker-1 / d7-2826 | blocked agent-model-unavailable（宿主无目录时统一码） |
| D8 worker-1 版本探针 | PASS（2.8.27） | worker-1 / maint-ver2827-a | plugin=2.8.27 node=v24.21.0 workerMode=on allowlist=1 agentAllowlist=1 |

## 残余风险

- worker-1 / 主机 / worker-3 均已于 2026-12-08 升级到 2.8.27：worker-1 复跑 D3/D8（PASS），worker-3 复跑 D6（PASS，answer="2"）；主机 doctor version=2.8.27 installed=2.8.27。
- 模型预检保留两个码：`agent-model-unavailable`（不在宿主/provider 可用清单）与 `agent-model-unknown`（宿主有目录但模型名不在其中）；playbook 按此口径。
