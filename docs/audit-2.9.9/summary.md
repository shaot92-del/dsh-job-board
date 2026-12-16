# 2.9.9 上架前全量审计留档（含全量修复 + 专家团全量复扫）

- 版本：2.9.9（分支 `audit-2.9.9-fix`；提交链：原始 8 项修复 `9391d30` → 专家团全量修复 `9a87cc6` → 版本 bump / CHANGELOG / playbook `921000c`；基点 `96cdf19` = main，tag v2.9.8 `9144cf6`）
- 审计方式：`AGENTS.md` 发布门三角色合并 —— 安全审计 + 代码审查 + 主控自检（`npm run gate`、密钥/危险构造、打包/部署一致性）；另以「专家团 5 域并行」做**全盘全量**审计与修复后**全量复扫**
- 结论：**交付 PASS — 无 P0 / 无未决 P1**。2.9.9 原 8 项修复正确无回归；全盘扫描发现的问题已**全量修复**，复扫确认修复到位、无新阻断项；仅余少量 P3 与 1 条流程性 P2（本地缺 python 时 board 测试静默 skip，CI 已装 python 不受影响）

## 门禁（修复后实测）

| 项 | 结果 |
| --- | --- |
| `npm run gate` | **exit 0** |
| unit-test（npm test） | **907 tests / 904 pass / 0 fail / 3 skip**（3 skip：2 heavy 需 `DSH_HEAVY_EXEC_TESTS=1`、1 符号链接权限） |
| check-text `--require-git` | PASS（audit-collect 复跑 485 warning / 扫描 870 文件；主控 gate 484 warning / 扫描 866 文件；均为 docs/audit-*/coverage 长行历史项） |
| plugcheck | PASS — 18 tools / 38 routes |
| check-invariants / check-maintenance-rules | PASS — I-1..I-8 8/8；MR-01..MR-10 10/10 |
| client-render-smoke | PASS — 106/106 |
| check-deploy-defaults | PASS（DSH_SHARE_DIR 未设 → share 镜像条件 SKIP） |
| pack-check | PASS — 207 文件 / 1,849,003 B（unpacked 4,096,240 B；audit-collect 留存，见 `coverage/pack-check.log`） |
| 定向复跑（board-server-security + worker + check-text-and-client-fixes） | 46/46 pass |
| `check-release-audit.mjs` | PASS（对齐 docs/audit-2.9.9；会附 `freshly_executed=0 / carried_over=8` 的 WARN，不改退出码） |

> 版本号已升 **2.9.9**（`package.json:3` / `lib/client.js:262 CLIENT_VERSION` / `lib/worker/version.js:10 VERSION` / CHANGELOG 顶部四处一致）；`install-manifest.json` 已删除（gitignored 生成物，apply/doctor 会按新版本重建）；本目录的 scope / commands / counterproof / coverage 由 `node scripts/audit-collect.mjs --version 2.9.9 --base v2.9.8` 于 head `921000c4` 采集（范围 v2.9.8 `9144cf68`..`921000c4`，26 个变更文件；5/5 命令 exit=0）。

## 修复内容

### A. 2.9.9 原始 8 项（1 P2 + 7 P3，已验证正确）
probeLocalModels 流式上限、collectCaps 7000B 裁剪优先级、do_seed 票据校验、worker claim 退避、终态 409 结构化判定、check-text detail+版本三处、client 定时器清理，均已复核正确、有真实回归测试。

### B. 全盘审计后全量修复（本轮）
- **board_server.py**：do_seed 原子性（P1，见下）+ 全字段类型前置校验 + 写前整批容量预判 + `@_atomic_mutation`；redact_obj 保留 maint `goal`+`maint_ticket` 逐字节；do_take 接管 stale 清 remote_id/result/reason；do_claim 同 holder 续租不把 running 降回 claimed；do_release `t.get("note")`；effective_task/is_online 用 `_safe_int`；seed 写入 machine/dispatch/model + add_event(seed)；`_redact_hex` 收紧（仅 64 位 sha256+标签豁免）；state.json corrupt 备份轮转（保留 5）；非回环 bind 启动明文 HTTP WARN；多写处理器补 `@_atomic_mutation`。
- **lib/index.js**：`/api/board/ui/session` 令牌仅回环 peer 下发，非回环（即便 uiAllowedHosts 放行）不再返回 token；写鉴权链路（uiGuard）不变。
- **lib/worker/worker.js**：stop()/tick 竞态（stopping 标志 + 候选循环 break + claimOne 后复检）；resume-after-stop 经 everStarted 真正重启；finishTask 用 isMaintMode 前缀识别（兼容 `maintenanc` 截断）。
- **lib/worker/exec-runner.js**：内联 tmpDir 各早退分支清理（cleanupTmp 前置，无 TDZ）。
- **lib/worker/maint-verbs.js**：restart 真正使用 payload.delayMs（3–60s 夹取）。
- **lib/shell.js**：withinRoots `..` 精确匹配，放行 `..foo` 子目录、不放行真实越界。
- **lib/client.js**：busy 计数 mLabel 归一；clean/machineDetail 弹窗焦点陷阱+初始焦点；派工机器卡键盘可达（role/tabIndex/Enter-Space/aria-pressed）；runAssess 卸载守卫+实例 AbortController+ref 锁；多处异步 panelAliveRef 守卫；aria-labelledby/aria-label。
- **test/helper/yaml.mjs**：python 解析 `PYTHON/py/python3` 回退，缺环境抛 `code=PYTHON_UNAVAILABLE`。
- **scripts/audit-collect.mjs**：diff 路径补 `tools/package.json/.github/docs`。
- **scripts/check-release-audit.mjs**：DSH_SKIP 需显式 `DSH_SKIP_RELEASE_AUDIT_ALLOW=1`（或 CI）才放行；新增 fresh/carried_over 沿用告警（WARN，不改退出码）。

### A. 关键项 P1：do_seed 原子性（已修）
原问题：容量判定与字段类型校验在写循环内、且未加 `@_atomic_mutation`，批次中途触发 413/异常 → 半批写入内存、内存/磁盘分叉。修复后：类型校验前置循环、写前整批容量预判（超限先 prune 再判、仍超则**零插入** 413）、`@_atomic_mutation` 回滚、maint goal `str().strip()`。复扫确认「失败=一条都不写」成立。

## 修复后全量复扫结论（专家团 5 域）

| 域 | 结论 | 说明 |
| --- | --- | --- |
| 板子(board_server.py) | PASS（有条件） | 上轮 P1/P2/P3 全部到位，无 P0/P1/P2 新增、无死锁（RLock 可重入）；残留 4 项 P3（见下） |
| 安全 | PASS | /session 回环限制、bind WARN、maint_ticket 脱敏收窄均正确；命令/路径/SSRF/XSS 无 P0/P1 |
| Worker 运行时 | PASS | 6 项全部修复；仅结构性 P3（stop→resume 极端时序可能并存空转循环，tickInFlight 已串行化） |
| 前端 UI | PASS | 全部修复；无新 XSS/hooks/泄漏；2 项冗余性 P3 |
| 脚本/CI/测试/打包/文档 | PASS | 3 项修复；1 条流程性 P2 + 2 项 P3 |

### 残留 P3 处理（第三轮已全部修复并复验）
专家团全量复扫提出的残留 P3 已在第三轮全部修复，并通过全量 `npm run gate`（907/904/0/3）与定向回归（72 例）验证：
- 已修复：board-1（回滚后重绑 `_PAIR_CODES` 别名）、board-2（do_seed 413 前零 prune 副作用）、board-3（do_create 字段类型前置校验→400）、board-5（redact_obj 前缀判定 + board_snapshot 对 maint goal 按归属裁剪）；scripts（yaml `PYTHON_UNAVAILABLE` 由调用方 `t.skip` 消费、check-release-audit `toCount` 非数字健壮化）；worker（resume 等旧 loop 退出再起新循环，`loopPeak=1`）；UI（清理弹窗 Esc 单一出口、`actLock` 按 task+kind 分键）。
- 保留（设计取舍，非缺陷）：board-4 `@_atomic_mutation` 保留整盘 deepcopy 以保证回滚正确性、接受热路径开销（已代码注释说明）；Python 依赖测试在无 python 环境显式 `skip`（CI 装 python 即执行）。

## D 矩阵

2.9.9 为纯修复版本，**不改派工 / 模型预检 / 板子路由核心路径语义**。D 矩阵**沿用 v2.8 系列真机留档**（本轮审计环境未真机复跑）；上架升级到 2.9.9 后应复跑 D3/D8 确认 `version=2.9.9`。

`counterproof/summary.json` 如实记 `freshly_executed=0`、`carried_over=8`，`check-release-audit` 会据此打印 WARN（不改退出码）；上架升级三机后复跑 D3/D8（必要时全量 D1–D8）并把结果更新回本表与 counterproof。

| 项 | 结论 | 机器 / 任务 | 备注 |
| --- | --- | --- | --- |
| D1 本机 exec | BLOCKED | host / 本地等价 | 板子 hub 无 host 节点，无法经板派发；本地 probe-exec 通过（playbook 已写明），沿用 2.8.27 |
| D2 GT14 exec scriptPath | PASS | GT14 / d2-2826 | 沿用 v2.8 真机留档；2.9.9 未改 exec 路径 |
| D3 GT14 agent 默认模型 | PASS | GT14 / d3-2827 | 沿用 2.8.27 真机；**上架升级后须复跑** |
| D4 GT14 agent 本机模型 | PASS | GT14 / d4-2826 | 沿用 v2.8；未改模型预检 |
| D5 GT14 agent 云模型 | PASS | GT14 / d5-2826 | 沿用 v2.8；未改模型预检 |
| D6 PC2 agent | PASS | PC2 / d6-2827 | 沿用 2.8.27 真机 |
| D7 GT14 不存在模型 | PASS | GT14 / d7-2826 | 沿用 v2.8；`agent-model-unavailable` 口径不变 |
| D8 GT14 版本探针 | PASS | GT14 / maint-ver2827-a | 沿用 2.8.27；**上架升级后须复跑确认 version=2.9.9** |

## 上架前收尾清单
1. ✅ 三处版本号升 **2.9.9**（`package.json:3` / `lib/client.js:262` / `lib/worker/version.js:10`）+ CHANGELOG 顶部补 `## v2.9.9` + playbook 安装示例 2.9.9（`921000c`）。
2. ✅ `docs/audit-2.9.9/` 补齐 scope / commands / counterproof（`paths.json` 26 文件 → 32 条 CP-01..CP-32 全 EXECUTED，`summary.json` PASS）/ coverage / release-notes；D 矩阵 D3/D8 真机复跑属发布部署后项（现 `freshly_executed=0, carried_over=8`，附 WARN）。
3. ✅ 已删 gitignored 的 `install-manifest.json`（gate 通过且不再打旧版本告警；apply()/doctor 会按新版本自动重建）。
4. ✅ 重跑 `npm run gate`（exit 0）与 `node scripts/check-release-audit.mjs`（PASS）全绿后停在本机 npm publish 前，等用户在场输 OTP。

## 复现命令（Windows / pwsh 7，Python 3.12 置于 PATH 前）
```
$env:PATH="$env:LOCALAPPDATA\Programs\Python\Python312;"+$env:PATH
node --version            # v24.22.2
npm run gate              # 全绿：907 tests / 904 pass / 0 fail / 3 skip；pack-check 207 文件
node --test test/worker/board-server-security.test.mjs test/worker/worker.test.mjs test/worker/check-text-and-client-fixes.test.mjs
node scripts/check-release-audit.mjs
```
