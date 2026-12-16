# 2.8.25 审计留档（发布后补档）

- 版本：`v2.8.25`，commit `82db253`，基线 `v2.8.24`（`5fcae0e`）
- 审计时间：2026-12-06（`audit-collect` 于 21:50 采集；D1–D8 于 21:53–21:55 实派）
- 说明：本轮 npm 发布先于本目录生成（发布时仓库里尚无 `docs/audit-2.8.25/`），此处为发布后补档；发布物与门禁数值均与已发布版本一致。

## 1. 门禁命令与结果（7/7 符合预期）

| 命令 | 结果 | 证据 |
|---|---|---|
| check-text | exit 0（1018ms） | `coverage/check-text.log` |
| plugcheck | exit 0（913ms），tools=18 routes=37 | `coverage/plugcheck.log` |
| smoke-client | exit 0（547ms），76/76 | `coverage/smoke-client.log` |
| unit-test | exit 0（24144ms），796 tests / 793 pass / 0 fail / 3 skip | `coverage/unit-test.log` |
| pack-check | exit 0（1535ms），189 文件 / 1,739,149 B | `coverage/pack-check.log` |
| coverage-node-test | exit 0（30132ms） | `coverage/coverage-node-test.log` + `coverage/raw/` |
| smoke-client-crash-bundle（负向） | exit 1（符合预期） | `coverage/smoke-client-crash-bundle.log` |

补充（发布门实测，非 audit-collect 采集）：`gate:stable` 3/3（20.7/20.9/20.7s）；`smoke` 15/15；`check-maintenance-rules` 10/10；`check-deploy-defaults` 在同步共享盘 5 个脚本后 PASS。

## 2. 发布核验

- npm：`@wfcj/dsh-job-board@2.8.25`，`dist-tags.latest=2.8.25`
- `dist.shasum = ed035bf049c59c8aa3095e38c1360eefbe61ccde`（= 本地 tgz SHA1）
- `dist.fileCount = 188`；从 registry 重新下载 1,737,598 B，sha256 `878702787dc627da512901f41a64b25f8df539d11b9563a687f7aa7c7484aa94` 与本地一致
- Git：`main=82db253`，tag `v2.8.25`（`cace1ee`）
- GitHub Release：id 471220527，`releases/tag/v2.8.25`
- 市场 PR：`awesome-dsh-plugin/awesome-dsh-plugin#21431`（open，CI 运行中；不影响安装）

## 3. 真机

- 本机 host：`doctor.version=2.8.25`，两 profile 各 188 文件、manifest 2.8.25、逐文件 sha 0 mismatch
- worker-1：维护通道 `maint-up2825-d` 升级，`plugin=2.8.25`，实例 `worker-1/5912-7d249b90 → worker-1/19924-ce24a7ed`
- worker-3：仍 **2.6.20**（未升级）

## 4. D1–D8 派工矩阵（实派结果，含未通过项）

| 格 | 机器/模式/模型 | task_id | 实际终态 | 是否满足 WI 预期 |
|---|---|---|---|---|
| D1 本机 exec | host / exec | — | **BLOCKED（工具限制）**：板子 hub 无 host 节点（“host 是主控自己”），无法经板派工；本地等价执行 `L:\...\probe-exec-ok.ps1` = `PROBE-EXEC-OK`、exit 0 | 否（记录为 BLOCKED） |
| D2 worker-1 exec | worker-1 / exec / scriptPath | `bd-bwjici-a984` | done，`stage=exec exit=0 dur=641ms` | 是 |
| D2 负向（内联命令） | worker-1 / exec / 内联 | `bd-bwfoy5-16cc` | blocked，`inline-command-not-allowed`（符合设计） | 是（预期拒绝） |
| D3 worker-1 agent 空模型 | worker-1 / agent / auto | `bd-bwfp48-489c` | done，`answer="OK"`，`remote_id=""` | 是 |
| D4 worker-1 agent 本机清单模型 | worker-1 / agent / `qwen35-2b` | `bd-bwg7sq-e9e8` | **failed**：provider 报 `The supported API model names are deepseek-flash, deepseek-v4-pro, but you passed qwen35-2b` | **否** |
| D5 worker-1 agent 云模型 | worker-1 / agent / `deepseek-account/deepseek-flash` | `bd-bwg7w7-1162` | done，`answer="OK"`，`remote_id=""` | 是 |
| D6 worker-3 agent 云模型 | worker-3 / agent / `deepseek-account/deepseek-flash` | `bd-bwg7zu-300e` | blocked，`agent-not-allowlisted`（worker-3 2.6.20 旧 allowlist 语义） | 否（版本不匹配，记为 BLOCKED） |
| D7 不存在模型 | worker-1 / agent / `no-such-model-xyz` | `bd-bwg836-c05a` | **failed**（250ms）：provider 直报模型名不支持；未按预期“秒级 blocked + 在线清单提示” | **否** |
| D8 maint version | worker-1 / maint / version | `bd-bwfp1c-1f1a` | done，`plugin=2.8.25`，实例 `worker-1/19924-ce24a7ed` | 是 |

结论：门禁与发布链 PASS；D2/D3/D5/D8 PASS；**D1/D4/D6/D7 未满足**（分别为工具限制、模型路由、worker-3 版本、缺前置校验）。

## 5. 审计发现（进入 2.8.26）

- **AUD-01（D4，中）**：worker-1 的 agent 请求实际路由到云 provider，`caps.models` 里列出的本机模型（`qwen35-2b` 等）在 agent 路径不可用。建议：`agent-runner` 在派发前按 provider 支持列表预检，或让 caps 标注“本机可用/仅探测”。
- **AUD-02（D7，中）**：不存在的模型未被前置校验，直接打到 provider 后 `failed`。建议：worker 侧先按在线模型清单判断，返回可操作 `blocked`（含“不在在线清单”提示）。
- **AUD-03（D6，低）**：worker-3 仍 2.6.20，`agentAllowlist` 语义与 2.8.x 不同，矩阵不能作为 2.8.25 证据。建议：升级 worker-3 后重派 D6。
- **AUD-04（D1，低）**：hub 节点列表不含 host，本机 exec 无法经板派工；本轮以本地等价执行记录。建议：为 host 增加本地 exec 自测入口（或文档明确 D1 走本地）。

## 6. 残余风险

- `rollback-worker-1.ps1` 本轮仅 `check-deploy-defaults` 静态校验，未做破坏性真机回滚演练。
- `maint-ticket.mjs` 默认 `taskId` 语义未改（findings REL-24-03 部分闭环）；已在 CLI help 要求显式 `--task-id`，修复版在 `D:\dsh-job-board-2.8.26-copy-1` 待合入。
- 市场 PR 未合并前，市场页面描述仍是旧文案；npm 安装不受影响。

## 7. 产物

- 审计目录：`docs/audit-2.8.25/`（commands / counterproof / coverage / negative / scope）
- 反证摘要：`counterproof/summary.json`（PASS，24/24 EXECUTED）、`counterproof/paths.json`
- 变更范围：`scope/changed-paths.diff`
- 包：`<share>\wfcj-dsh-job-board-2.8.25.tgz`（1,737,598 B，sha256 `87870278…`）
