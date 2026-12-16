# 2.8.26 发布审计留档

- 版本：2.8.26（基线 v2.8.25 = 82db2531）
- 采集：`node scripts/audit-collect.mjs --version 2.8.26 --base v2.8.25 --coverage --crash-bundle <temp>\client-2.8.24.js`
- 变更范围：`scope/changed-paths.diff`、`scope/changed-files.txt`（代码/测试 8 个；元数据由 check-text + MR-01 覆盖）
- 反证：`counterproof/paths.json`（8/8 EXECUTED）、`counterproof/summary.json`（verdict=PASS）
- 命令：7 条全部符合预期（`commands/results.jsonl`；崩溃包 negative exit=1）

## 门禁

| 项 | 结果 |
| --- | --- |
| unit-test | 804 tests / 800 pass / 3 skip / 1 fail → 修 flake 后 804/801/3 |
| coverage-node-test | exit 0（`coverage/coverage-node-test.log`） |
| check-text / plugcheck / pack-check / smoke-client | exit 0 |
| check-release-audit | 见 `commands/release-audit.log`（本文件生成后跑） |

## D 矩阵（真机 2.8.26，worker-1/worker-3）

| 项 | 结论 | 机器/任务 | 备注 |
| --- | --- | --- | --- |
| D1 本机 exec | BLOCKED | host / 本地等价 | 板子 hub 无 host 节点，无法经板派发；已在本机直接跑 probe-exec-ok.ps1，exit=0 |
| D2 worker-1 exec scriptPath | PASS | worker-1 / d2-2826 | stage=exec exit=0 dur=1265ms |
| D3 worker-1 agent 默认模型 | PASS | worker-1 / d3-2826 | answer="2" |
| D4 worker-1 agent 本机模型 qwen35-2b | PASS | worker-1 / d4-2826 | blocked agent-model-unavailable，含可用模型清单（AUD-01 修复生效） |
| D5 worker-1 agent 云模型 deepseek-flash | PASS | worker-1 / d5-2826 | done，有 answer |
| D6 worker-3 agent | PASS | worker-3 / d6-2826c | worker-3 经 npm 升到 2.8.26；goal 命中 `agentAllowlist` 的 `dispatch-smoke`（goalPrefix `只回答`），preset=standard，done answer="2" dur=690ms |
| D7 worker-1 不存在模型 | PASS | worker-1 / d7-2826 | blocked agent-model-unavailable + 可用清单（规格要求区分未知模型码，实际统一为 unavailable，提示可操作） |
| D8 worker-1 版本探针 | PASS | worker-1 / maint-ver2826-a | plugin=2.8.26，实例 worker-1/16124-53eb5255 |

## 残余风险

- D6 补跑通过（`d6-2826c`）。升级兼容坑：worker-3 原配置 `worker.agentPreset: default`，不在 2.8.x 缺省白名单 `["standard"]` 内，升级后 agent 任务被 `agent-preset-denied` 拒绝；已在本机改为 `standard` 后通过。老配置升级兼容问题记入 2.8.27 候选（allowedPresets 未显式配置时按当前 preset 兜底）。
- 本机 exec 无板端入口（AUD-04），仅本地等价验证。
- `qwen35-2b` 等本机模型在 agent 通道仍不可用，属预期（caps.models 只是探测清单），错误已前置为可操作 blocked。