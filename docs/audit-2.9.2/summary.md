# v2.9.2 审计留档（summary）

- 版本：2.9.2（`package.json` / `lib/worker/version.js` / `lib/client.js` 三处同步）
- 基线：`v2.9.1`（`d80b7ae8`，tag 指向 v2.9.1）；范围 `v2.9.1..a055511a`
- 性质：2.9.1 全量审计（A/B 两份独立副本均 FAIL）之后的修复版本 + 红线复审补漏
- 证据目录：`docs/audit-2.9.2/`（`scope/`、`coverage/`、`commands/`、`counterproof/`、`red-green.log`）

## 一、需求落地（DISPATCH-2.9.2 R1–R9）

| 编号 | 结论 | 实现位置 | 验证 |
| --- | --- | --- | --- |
| R1 | 已修 | `lib/event-ctx.js` + `lib/worker/index.js`（root 订阅；非 root → markRestrictBroken + drain）+ `lib/index.js`（worker-* 延迟只读 sh_read/sh_list） | T1/T2（真实 Cordis 4.2 + dsh-scope） |
| R2 | 已修 | `lib/client.js`（role + 实际 LAN IP + 剩余 >3s 复用；429 保留旧码；过期隐藏） | T4/T4b/T4c/T5、UI-01a/01b/09 |
| R3 | 已修 | `lib/worker/agent-runner.js`（agent/error 走 subscribeEvent，dispose 退订） | T3 |
| R4 | 已修 | `lib/index.js:7192-7280`（cleanup 幂等 + ctx.effect 自动卸载，回退 dispose 事件） | reload-smoke 场景 A/B/C/E；红队真实 Cordis 探针 38→0 |
| R5 | 已修 | `package.json` scripts 新增 `audit:collect` | audit-collect 5/5 exit=0 |
| R6 | 已修 | `lib/solo-board.mjs:830`（Object.hasOwn，未命中 404） | T9 |
| R7 | 已修 | `.github/workflows/plugcheck.yml` SKIP 与 `smoke-all` 一致；`docs/operator-playbook.md §8.1` 跟踪说明 | plugcheck exit=0；GitHub issue 待主控补开 |
| R8 | 已修（方案 A） | `tools/board_server.py`（签发/兑换 immediate 落盘；重启语义 200/409/410/404；非 dict 清理） | T7/T8（真实子进程重启） |
| R9 | 已修 | doctor `agent-listener`；CHANGELOG/README/pairing-protocol/audit-2.9.0 更正 | check-text PASSED、MR-01 |

## 二、红线复审（REVIEW-B.md）发现与补漏（2026-12-14 主控）

红队结论：无阻断级假修；4 处边界风险 + 4 处测试缺口。主控已全部修复并补测试：

1. `lib/event-ctx.js` 回退插件 ctx 时保留 root 失败原因（`error: lastError || ''`）→ `worker_status.agentListenerError` / doctor 可见具体异常。
2. `lib/event-ctx.js` 单层宿主（`root === ctx`）判为 root 订阅，不再误判 plugin 而 drain。
3. 配对弹窗：仅当界面上确实还有未过期旧码时才提示「仍是上一次的二维码」；切换角色/IP 撞 429 时下拉框回滚到旧码角色/IP（T4c 断言 429 不谎称旧码）。
4. `tools/board_server.py` `_cleanup_pair_codes` 清掉 state 里非 dict 的 pair_codes 坏条目。
5. 测试补强：T1 断言 restrict 成功后补齐 `sh_read`/`sh_list`；T2 增加 `root.on` 调用时抛错情形与错误文本断言；T4 假响应补 `lan_urls` 并断言 LAN IP 切换出码（第 4 次 /pair，`lan_ip=10.0.0.5`）；smoke 94/94。

## 三、测试与门禁（本机 2026-12-14）

- `npm run gate`：**PASS** — 856 tests / 853 pass / 0 fail / 3 skip（~29.6s）；pack-check PASS：204 文件 / 1,829,410 B（unpacked 4,016,416 B）。
- `audit-collect --version 2.9.2 --base v2.9.1`：5/5 命令 exit=0
  - check-text PASSED（479 warn）；plugcheck PASS（tools=18 routes=38）；smoke-client PASS 94/94（v2.9.2）；unit-test 856/853/0/3；pack-check PASS。
- `gate:stable`：**3 轮 × 3/3 全 ok**（2026-12-14）：round1 51.6/42.2/36.5s、round2 38.9/44.7/44.5s、round3 40.2/37.6/39.3s。
- 代码复核：补丁 22 文件 `git apply` 干净；`git diff v2.9.1..HEAD` 16 个实质改动文件（lib×7、scripts×2、test×4、tools×1、package.json、CI、docs）。

## 四、反证覆盖

`counterproof/paths.json` 17 条路径（CP-01..CP-17）全部 `EXECUTED`；`counterproof/summary.json` verdict = **PASS**（executed 17 / unexecuted 0 / unknown 0）。

## 五、D 矩阵（2.9.2 真机验证）

> 2.9.2 尚未部署到三机（worker-1 / worker-3 / host），以下 D 阶段真机项留待发版部署后补跑；本版本相关回归由 T1–T10（真实 Cordis 4.2 + 真实 board_server 子进程 + 真实 solo HTTP 服务）覆盖。

| 项 | 结果 | 说明/备注 |
| --- | --- | --- |
| D1 本机 host exec | BLOCKED（2.9.2 未部署） | 需在 host 升级到 2.9.2 后补跑 probe-exec；2.9.0 留档见 docs/audit-2.9.0/summary.md |
| D2 worker-1 exec scriptPath | BLOCKED（2.9.2 未部署） | worker-1 仍为旧版，升级 2.9.2 后补跑 stage=exec |
| D3 worker-1 agent 默认模型 | BLOCKED（2.9.2 未部署） | 升级 2.9.2 后补跑；R1/R3 worker restrict 修复需真机确认 |
| D4 worker-1 agent 本机模型 | BLOCKED（2.9.2 未部署） | 升级 2.9.2 后补跑 blocked agent-model-unavailable 语义 |
| D5 worker-1 agent 云模型 | BLOCKED（2.9.2 未部署） | 升级 2.9.2 后补跑 agent 派工 done + answer |
| D6 worker-3 agent | BLOCKED（2.9.2 未部署） | worker-3 尚未联调/升级，升级后补跑 |
| D7 worker-1 不存在模型 | BLOCKED（2.9.2 未部署） | 升级 2.9.2 后补跑预期拒绝 |
| D8 版本探针 | BLOCKED（2.9.2 未部署） | 部署后必须取得 plugin=2.9.2（goal=version 维护通道）才算升级成功；当前 host 2.9.1、worker-1 2.6.27 |

## 六、残余风险 / 待办

- R7：GitHub 跟踪 issue 待主控用 gh 补开（关联 docs/operator-playbook.md §8.1）。
- CI 上 T1–T3 无 `app.asar` / `DSH_CORDIS_MODULES` 时仍 skip（与 2.9.1 一致）；可用 `DSH_CORDIS_MODULES` 在 CI 预置真实 cordis 依赖。
- `scripts/reload-smoke.mjs` 的 ctx.effect 仍是假宿主（主控/红队已用真实 Cordis 4.2 探针额外验证 lib/index.js:7268 有效）。
- 2.9.2 尚未 npm publish（待用户 OTP）；npm latest 仍 2.8.27。
- 三机升级脚本与共享盘分发在 tag 之后执行（prep-upgrade-292.cmd）。
