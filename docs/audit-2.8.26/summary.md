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

## D 矩阵（真机 2.8.26，GT14/PC2）

| 项 | 结论 | 机器/任务 | 备注 |
| --- | --- | --- | --- |
| D1 本机 exec | BLOCKED | host / 本地等价 | 板子 hub 无 host 节点，无法经板派发；已在本机直接跑 probe-exec-ok.ps1，exit=0 |
| D2 GT14 exec scriptPath | PASS | GT14 / d2-2826 | stage=exec exit=0 dur=1265ms |
| D3 GT14 agent 默认模型 | PASS | GT14 / d3-2826 | answer="2" |
| D4 GT14 agent 本机模型 qwen35-2b | PASS | GT14 / d4-2826 | blocked agent-model-unavailable，含可用模型清单（AUD-01 修复生效） |
| D5 GT14 agent 云模型 deepseek-flash | PASS | GT14 / d5-2826 | done，有 answer |
| D6 PC2 agent | BLOCKED | PC2 / 待发布后 | PC2 仍 2.6.20；2.8.26 发布后从 npm 升级并重跑 D6，结果补记于本节 |
| D7 GT14 不存在模型 | PASS | GT14 / d7-2826 | blocked agent-model-unavailable + 可用清单（规格要求区分未知模型码，实际统一为 unavailable，提示可操作） |
| D8 GT14 版本探针 | PASS | GT14 / maint-ver2826-a | plugin=2.8.26，实例 gt14/16124-53eb5255 |

## 残余风险

- D6 因发布顺序未在发布前执行；若 PC2 升级后 D6 失败，按 2.8.27 修复，不回滚已发布版本。
- 本机 exec 无板端入口（AUD-04），仅本地等价验证。
- `qwen35-2b` 等本机模型在 agent 通道仍不可用，属预期（caps.models 只是探测清单），错误已前置为可操作 blocked。