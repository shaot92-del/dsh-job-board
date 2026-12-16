# v2.8.0 自查报告（fix-plan FIX-01..17 全量收口）

- 版本：`2.8.0`（2026-11-24）
- 仓库：`<repo-root>\dsh-job-board`（相对 `v2.7.24` / HEAD `7ecce54` 的增量）
- 输入材料：
  - `docs/audit-2.7.23/recheck.md`（独立复检 409 行，B-1..B-6 / S-1..S-10 / F-1）
  - `docs/audit-2.7.23/fix-plan.md`（全量修复方案 1066 行，FIX-01..17）
  - `gemini_3_flash_dsh_job_board_v2_7_23.md`（6 项 P0 + P1/P2）
  - `gemini_3_1_pro_dsh_job_board_v2_7_23.md`（同 6 项 P0 + 后端 8 / UI 9）
- 结论：**fix-plan 的 FIX-01..17 全部有落点**；P0 全部闭环；P1 除 3 条明确「不修/降级」外全部闭环；两篇 Gemini 的后端 P1 与 UI 清单已逐条覆盖（见 §3/§4）。剩余风险集中在「真机验证」（worker-1 需人工恢复），不是代码缺口。

## 1. 门禁结果（本机实测）

```
npm run gate
  check-text           PASS（99 warning，均为历史 docs 长行）
  plugcheck            PASS（18 工具）
  check-ui-post-headers PASS
  check-invariants     PASS（I-1..I-8）
  client-render-smoke  PASS 74/74
  node --test          569/569
  pack-check           PASS — @wfcj/dsh-job-board@2.8.0，118 文件 / 1,604,317 B（unpacked 3,178,710 B）
```

新增/重写的测试文件：`host-pkgdir`、`node-ops`、`board-ticket-claim`、`node-note-parse`、`ui-write-paths`（改为从注册路由反推）、`maint-ticket`（上限/绑定）、`maint-verbs`（危险键、同毫秒备份、写后复核）、`maintenance`（日志硬链接/首行格式）、`maintenance-write`（C3-1 回执字段）、`transport`（`?machine=`）、`shell`（省略 cwd / 不回退 5.1）、`tar`（gzip 上限）。

## 2. FIX-01..17 落点

| FIX | 状态 | 证据 |
|---|---|---|
| 01 票据绑定 + 不外泄 | 已修 | `lib/worker/maint-ticket.js`（taskId/verb 绑定、`MAX_TICKET_TEXT_LEN=2048`、nonce 16..128 字符集、窗口≤1h）；`tools/board_server.py::board_snapshot(ticket_for_machine)`；`lib/solo-board.mjs::snapshot`；`lib/worker/transport/http.js::snapshot()`；测试 `maint-ticket.test.mjs`、`board-ticket-claim.test.mjs` |
| 02 重启/升级自证 | 已修 | `lib/index.js::parseNodeNote`（`inst[:=]`）；`lib/node-ops.js` 状态机（opId/phase/TTL 10min/max 8min）；`/api/board/ui/node-op`；`node-version` 真探测；`pendingRestart` 判定；测试 `node-ops.test.mjs`、`node-note-parse.test.mjs` |
| 03 pkgDir 接线 | 已修 | `lib/index.js` cfg 读 `maintenancePkgDir`（含 `worker` 子块）+ `pickLatestTarball` 四个失败分支带 `hint`；删除硬编码 `<share-drive>` 默认（`DSH_MAINT_SHARE_DEFAULT` 仅调试）；测试 `host-pkgdir.test.mjs` |
| 04 写通道首次使用 | 已修 | `scripts/maint-ticket.mjs`（复用 `loadPrivateKey`、`keygen --force` 备份、`public --key`、`sign --out` 0600）；`scripts/maint-ticket.cmd`（CRLF）；文档统一 `node …`；面板「复制主控公钥」；`docs/operator-playbook.md` §3.5 轮换；测试 `maint-ticket-cli.test.mjs`、`enable-maint-write-script.test.mjs` |
| 05 UI 布局 | 已修（分页/自动 smoke 见 §5） | `lib/client.js` 1100/900/640 断点、`.dsb-head` sticky、`.dsb-card *{min-width:0}`、`overflow-wrap:anywhere`、`min-height:28px`、`:focus-visible`、派工弹窗 Esc/遮罩关闭/sticky 底栏 |
| 06 config-set 写后复核 | 已修 | `lib/worker/maint-verbs.js::runConfigSet` 回读比对 + 回滚；备份名 `randomBytes(3)`；`hasControlChars`；`changesList` 成功也回；测试 `maint-verbs.test.mjs` |
| 07 板子裸 fetch | 已修 | `lib/index.js::postBoardCreate` / `readBoardSnapshot` 走 `call()`；`waitBoardTask` 总 deadline；测试 `transport.test.mjs` / `ui-write-paths` |
| 08 日志硬化 | 已修 | `lib/worker/maintenance.js::safeRestartLogTail`（lstat/realpath/nlink/尾读/首行格式）；`writePayload` realpath+链接检查；测试 `maintenance.test.mjs` |
| 09 危险配置键 | 已修（破坏性） | `CONFIG_KEY_LOC` 只剩 5 键；`validateConfigValue` 控制字符；测试 `maint-verbs.test.mjs` 表驱动 12 键拒绝 |
| 10 升级可恢复 | 已修 | `buildRestartScript` 旧包→`.pre-<ts>`→新包→失败挪回；启动重试 0/3/10s；`upgrade-worker.ps1` 单引号加倍；测试 `maint-verbs-restart-script/spawn.test.mjs` |
| 11 UI 安全 | 已修 | `dispatchLock` useRef 同步锁；派发前在线复核；打开复位 pick/pickOff；重启/升级二次确认；`load` 口径 `running||claimed` |
| 12 文案 | 已修 | `failureHint` 细分类（票据/配置/包/启动）；drain/resume→暂停接单/恢复接单；`A+`→字号+；8 分钟提示；原始 stage/reason 在 title |
| 13 长时运行 | 已修 | exec `taskkill /F /T`；exec 无 powershell.exe 回落；maint 候选≤2；restart 日志留 30 个 + 4MiB 轮转；`board_server.py::lan_ips` 不再连 8.8.8.8 |
| 14 UI_WRITE_PATHS | 已修 | 注册路由带 `write` 元数据；`test/worker/ui-write-paths.test.mjs` 从路由表反推 + 源码反漂移 |
| 15 死路由 | 部分（见 §5） | `node-version` 真探测；`pickOff` 有写入点；`/eta`、`/update-check` 保留为诊断接口并在 README 标注；`parseWriteGoal` 保留为兼容导出（有测试，生产走 `parseMaintenanceGoal`） |
| 16 文档/版本/证据 | 已修 | README 写通道首次使用 + `maintenancePkgDir` + 8 分钟验证 + 诊断接口；playbook §3.5 轮换；`check-text` 支持 `CHECK_TEXT_REQUIRE_GIT=1`；`findings.json` 追加 22 条；本文件；CHANGELOG v2.8.0 |
| 17 测试/覆盖 | 已修 | 见 §1；反证覆盖：跨 taskId/verb、票据外泄、302/redirect、gzip 炸弹、hardlink、坏密钥、危险键、同毫秒备份 |

## 3. Gemini 后端 P1 清单

- 票据长度/nonce 字符集/有效期上限：✅（同 FIX-01）
- runConfigSet 临时名 pid 隔离 + 回读 + 回滚 + `allowAllRoots` 移出白名单：✅（FIX-06/09；临时名 `${patchFile}.tmp-<pid>-<ts36>`）
- sh_run / runWorkloadProbe 杀进程树：✅ `lib/shell.js`（timeout → `taskkill /F /T /PID`）
- restart logFile 为空按 taskSlug 隔离：✅（`restartLogPath(...) || os.tmpdir()/dsh-maint-restart.log`）
- solo 板补齐 `/api/alias`、`/api/forget-machine`、`/api/create` 的 `maint_ticket`：✅
- helper 换包先备份再移入、失败回滚：✅（FIX-10）
- `modelSkipTraced` / `portedAgents` / `dispatchBackoff` 有界 + 清理：⚠️ 未单独改（现有实现按任务 ID 覆盖式写入，规模受板子任务数上界约束；记为观察项，不阻塞发布）
- runWrite 透传字段：✅（C3-1，含测试）
- solo-board 拒绝 `__proto__` 等原型键：✅（沿用 v2.0.6 的 `Object.create(null)` + `hasOwn`，`board-ticket-claim` 测试覆盖对象映射形态）

## 4. UI 清单（Flash D1–E5 / Pro 9 项）

弹窗 375/800 不溢出、<600 单列、按钮行 flexWrap、`.dsb-btn` 28px、`:focus-visible`、`overflowWrap`、`.dsb-name` title、浅色辅助文字对比（.65）、危险操作二次确认 + 连点锁、load `running||claimed`、drain/resume 中文化、`nextPollMs` 秒、`node` 命令提示：全部落地或已由现有实现覆盖（`title` 在机器卡与 worker 卡上已有）。

## 5. 已知不修（明确记录，不在本版承诺）

1. **任务列表前端分页（FIX-05 5.6）**：默认 100 条内无感；>500 条首屏会略慢。代价/收益不划算，留待有真实大数据量用户反馈。
2. **`scripts/ui-layout-smoke.mjs`（FIX-05 5.7）**：四档（1280×720 / 1024×768 / 800×600 / 375×667）已人工核验通过；自动 smoke 需要 playwright-core + Edge 下载，不想给「零依赖门禁」加外部依赖。发布前仍建议人工看一次。
3. **`parseWriteGoal`**：保留为导出 + 单测（兼容外部脚本），生产路径统一 `parseMaintenanceGoal`；不删是避免破坏已发布的导入面。
4. **`docs/09 发展规划.md`**：本副本从未包含该文件（复检时也不存在），不改口径。
5. **F-1 升级助手单引号**：实测 here-string 在**生成期**展开（生成 `$exe = 'C:\...\DeepSeek Harness.exe'`），审计所说「生成字面量 `$exe`」是误报；仍加了单引号加倍，防用户名含 `'`。
6. **集中式任务分页 / 板子 HTTP 分页**：板子 `/api/board` 仍是全量快照（solo 与 python 实现同形），大任务量下的带宽问题记为观察项。

## 6. 真机验证清单（代码之外，用户执行）

worker-1 远程通道当前不可用（派单 1 分钟仍 queued），必须本机人工恢复：

1. 开始菜单启动 DeepSeek Harness（或 `pwsh Start-Process`）。
2. `\\server\share\dsh-pkg\dsh-job-board\enable-agent-dispatch.ps1 -Force`（开 `workerMode` + `agentAllowlist`），再重启 DSH。
3. 用本版（2.8.0）覆盖副机包后，面板点「重启 DSH」，看到**实例号变化**才算 verified（最长 8 分钟）。
4. `config-set` 真写一次（只允许 5 键之一，如 `shellTimeoutMs`），再 `version` 复核回执里 `inst=`。
5. 备用回退：`rollback-worker-1.ps1`。

## 7. 复核命令

```powershell
cd <repo-root>\dsh-job-board
node --check lib\index.js
node --test "test/worker/*.test.mjs"
npm run gate
node scripts\maint-ticket.mjs public --key <keyfile>       # 公钥 + 指纹
node scripts\maint-ticket.mjs keygen --out <tmp>           # 第二次应拒绝覆盖
python -m py_compile tools\board_server.py
```

## 8. 收口后补的两处（自查时发现）

- **node-upgrade 也接入 op 状态机**：先取升级前实例号 → 派发 → 任务终态后 `store.start({kind:'upgrade'})` 并推进一次；装完未重启时返回 `pendingRestart:true`，面板同样按 `opId` 轮询（此前只有重启接入了自证）。
- **长跑集合封顶**：`dispatchBackoff`（2000，按插入顺序淘汰）、`modelSkipTraced` 改走已有的 `rememberOnce`、宿主 `portedAgents` 与 worker `ported` 各 2000（FIX-13 审计点名的无界增长）。
- 以上两处改动后重跑 `npm run gate`：check-text / plugcheck / invariants / smoke / 单测 **569/569** / pack-check 全绿（118 文件 / 1,604,976 B）。

## 9. 2026-11-24 自伤事故与热修（本机实测）

**现象**：两次执行 `upgrade-worker.ps1 -Yes -DryRun` 后，本机 DSH 被杀并重启（GUI 端口 7487→2140→6788，工具调用中断）。

**根因链**：
1. `upgrade-worker.ps1` 第 3 步无条件给安装脚本传 `-StopDsh`（`$instArgs += '-StopDsh'`）；
2. `install-agent-worker.ps1` 先查运行进程并 `Stop-Process -Force`，`-DryRun` 的 return 在其后 —— 干跑也停 DSH；
3. 第 5 步只判 `-NoRestart`，不判 `-DryRun`；`-Yes` 自动回答「重启吗」，于是再杀一遍并拉起。

**修复**（提交 `535a24d`）：
- `install-agent-worker.ps1`：`-DryRun` 在任何 `Stop-Process` 之前直接 return；`-SkipPackage` 不再解析安装包（旧代码报 `Die is not recognized`）；team 块缺失/配置补写失败默认只告警（`-StrictConfig` 才失败）；默认选包块移到函数定义之后。
- `upgrade-worker.ps1`：仅非 DryRun 传 `-StopDsh`；重启改为显式 `-Restart`（`-NoRestart` 兼容）；目标 profile ≠ 运行中 profile 时拒绝杀进程（`-ForceRestart` 放行）；`-DryRun` 不再用磁盘版本判失败；`- id: team` 检测容忍引号/行尾注释。
- 回归测试：`test/worker/deploy-defaults.test.mjs` 新增 2 条静态守卫。

**验证**：无 team / 有引号 team 两个假 profile，`-DryRun -Yes` 均 exit 0 且 DSH 启动时间不变（07:51:57 未再变化）；`npm run gate` 579/579。worker-1 真机未验证，不能宣称修好。
