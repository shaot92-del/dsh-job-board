# AUDIT-2.9.0-RESULT — 独立审计结论

审计员：auditor-290（独立于实现方）
审计对象：`D:\gp_video\dsh-job-board`，tag `v2.9.0` = commit `1523b5e`（轻量 tag）；审计开始时 HEAD = `4f41988`（tag 之后 1 个文档提交，`origin/main` = `1523b5e`）。**审计期间（09:48:21）外部并发提交 `de708a7`（fix(pairing): operator 发言归属按身份…，引用本审计 P2-1）落到 main**；tag 未移动，因此本报告判定对象仍是 tag `v2.9.0` 的已提交内容，`de708a7` 只作为「P2-1 已被第三方修复」的旁证，不计入 2.9.0 发布证据。
基线：`8ff2773`（v2.8.28 发布提交）；`snapshot-v2.8.28` = `5951150`
依据：`docs/release-review-procedure.md` v1.2、`docs/release-work-instruction.md`（WI-001）、`docs/audit-2.9.0/`、`docs/review/findings.json`、2.8.28 外部审计与批次裁决材料
审计方式：只读核对 + 独立重跑 + 独立行为探针；未改仓库代码、未 push、未动 tag。审计开始时工作树干净；审计中途除上述外部提交外，仅有本审计探针在仓库根目录生成的一个未跟踪 `_runtime.log.*`（已清理），仓库现已恢复干净（`git status --porcelain` 为空）。

---

## ① 结论

**BLOCKED**

代码与门禁层面是绿的（gate / gate:stable / check-release-audit / maintenance / client-render-smoke 全部通过，29/29 反证有行为级证据），但按规程 §0/§1.2 与 WI §0，**发布证据链不完整、四项前置全部未满足**，因此不能判 PASS；也不满足判 FAIL 的前提（FAIL = 已执行且确认缺陷，见 §1.3/§1.4——本次审计确认的代码缺陷只有一条 **P2**，其余为流程/证据缺口）。

一句话：**代码可以进入候选，但 2.9.0 按现行规程「证据不足一律 BLOCKED、不得写 PASS」，当前不具备发布条件；P2-1（重新配对后旧任务失去发言权）已在 tag 之后由 `de708a7` 修复并有回归测试，但该提交不在 tag 内——要发必须在新的 tag/版本里带上它重新审计。**

---

## ② 复核到的事实

### 2.1 范围一致性（任务 1）

| 项 | 实测 | 结论 |
|---|---|---|
| `git diff --stat 8ff2773 4f41988`（审计开始时 HEAD） | `37 files changed, 5999 insertions(+), 126 deletions(-)` | 与 `scope/changed-files.txt` **不一致** |
| `scope/changed-files.txt` | 20 行，全部是 lib/scripts/test 文件 | 少 `tools/board_server.py` |
| `scope/changed-paths.diff` | 20 个 `diff --git` 头，同样无 `tools/board_server.py` | 同上 |
| diff 中其余 16 个非代码文件 | `CHANGELOG.md`、`README.md`、`docs/*`（audit/operator-playbook/pairing-protocol/findings）、`package.json` | 属发布文档，不属代码范围，可接受不列入 |
| `scope/base-head.txt:1-3` | base=`snapshot-v2.8.28 (5951150f)`，head=`a50cd4465ef3d74ff37aa221218b021c7d68a5f4` | head **不是** tag `1523b5e`，也不是其祖先 |

`a50cd446` 的来龙去脉：它是本批审计产物所在的提交（parent = `5951150`），代码树与 `1523b5e` 完全一致（`git diff a50cd446 1523b5e -- tools/board_server.py lib/client.js lib/index.js` 为空）；tag 随后在 `8ff2773` 之上重建，导致 `a50cd446..1523b5e` 出现 490 个文件的 docs 树差异（审计目录被换版）。**结论：范围清单覆盖了全部代码改动中的 20/21 个文件，但漏掉了最重要的 `tools/board_server.py`（2844 行，SEC-01/LOG-03/LOG-04/DOC-01 的主要落点）；summary.md:6 只用一句「人工补入 6 条 CP」解释，未在 changed-files / changed-paths 中留痕。** 记为 P3-1。

新增测试登记（`test/required-cases.json`，键 = 测试文件路径）：本次 diff 涉及的 12 个测试文件全部有登记——
`board-beat-durability`、`board-multihost-lock`、`board-resume-claimed-holder`、`board-pairing`、`board-route-classification`、`board-token-map`、`cr2828-http-verify`、`maint-verbs-restart-script`、`orphan-recovery`、`pairing-device-tokens`、`safe-port`、`ui-dialog-a11y`（grep 逐条命中，`required-cases` 共 100+ 条）。**结论：登记完整，PASS。**

### 2.2 反证复核（任务 2）

`counterproof/summary.json`：29 条 CP，`executed=29`，`unexecuted=0`，`unknown=0`；`paths.json` 每条都有 `evidence`（测试文件/命令）。我逐条打开核对，并抽查了断言本身是否真的在断言行为，而不是搜索字符串：

| findings 条目 | 级别 | 对应测试 | 断言实质（非字符串匹配） |
|---|---|---|---|
| LOG-01 孤儿接管 taker 不匹配 | P1 | `orphan-recovery` + `board-resume-claimed-holder` | 只接管 `${workerId}/` 前缀 holder、无外部 taker 的孤儿；agent 只重排队不发远端 |
| LOG-02 resume_claimed 误判本机 | P2 | `board-resume-claimed-holder.test.mjs` | holder/taker 矩阵；holder 为空时 taker 必须等于自己；端到端「不重复派发」 |
| LOG-03 beat 不即时落盘 | P2 | `board-beat-durability.test.mjs` | 起真 board 子进程，beat 后 **kill -9**，重读 state 断言 lease 仍在；另有 load-floor 用例（磁盘 + 内存一致） |
| LOG-04 单实例锁跨机失效 | P2 | `board-multihost-lock.test.mjs` | 第二实例 exit 2；`ALLOW_MULTIHOST` 才允许共存；测试里真起进程 |
| SEC-01 设备令牌 | P2 | `pairing-device-tokens.test.mjs` | 落库 sha256、legacy 默认关、TTL、revoke、admin_fp HMAC |
| UI-01 二维码/弹窗 | P2 | `ui-dialog-a11y` + `client-render-smoke` 的 UI-01a/b/09 | pairSeq 竞态、429 清码、关闭清 pairData |
| UI-02 弹窗可达性 | P2 | `ui-dialog-a11y.test.mjs` | **源码契约式断言**（读 client.js 文本），不是运行时焦点行为 —— 见 P3-3 |
| DOC-01 运维文档 | P2 | `check-maintenance-rules.mjs` + `docs/operator-playbook.md` | MR-10 规则扫描 |
| CR-2828 回归（非 2.9.0 新 finding） | 回归 | `cr2828-http-verify.test.mjs` | 401 先于 body、伪造内部字段被剥、5×200+1×429 |

补充：`board-pairing`、`board-route-classification`、`board-token-map` 也都有真实 HTTP / 路由分类断言，不是只查字符串。**没有发现 UNKNOWN / UNEXECUTED；29 条 CP 的 evidence 全部能打开并站得住（除 UI-02 证据类型偏弱，见 P3-3）。结论：反证层 PASS（行为级证据充分），但外围证据链缺口见 2.3/③。**

### 2.3 独立重跑门禁（任务 3）

环境：pwsh 7；`PATH` 前置 `C:\Users\<user>\AppData\Local\Programs\Python\Python312`；在当时的 HEAD `4f41988` 上跑（与 tag 代码树一致，HEAD 仅多两份文档；`de708a7` 是之后才出现的）：

| 命令 | 结果 |
|---|---|
| `npm run gate` | **EXIT 0**；849 tests / 846 pass / 0 fail / 3 skip；pack-check 203 files / 1,811,442 B |
| `node scripts/check-release-audit.mjs` | **PASS**（29 CP、summary、changed-paths 结构检查全过） |
| `node scripts/check-maintenance-rules.mjs` | **10/10 PASS** |
| `node scripts/client-render-smoke.mjs` | **81/81 PASS**（无 SMOKE_BUNDLE） |
| `node scripts/client-render-smoke.mjs` + `SMOKE_BUNDLE=<共享盘>\gp_video_xfer\_tools\dsh-job-board\ui-2.7.4\case\lib-client-2.7.0-crash.bak` | **33/63 FAIL，EXIT 1**（负向门禁复现成功：Minified React error #130 等） |
| `npm run gate:stable` | **3/3 PASS**（32.1s / 31.5s / 32.9s） |
| `npm pack` | tgz sha1 `ad79ef57afac491710c6639858697b2a039ecdf0`，203 files，1,811,442 B |
| `npm view dsh-job-board@2.9.0 version` | registry 不可达（命令被终止）；发布清单自述 npm publish ❌（E401/OTP） |

注意：`npm run gate` 在审计开始时曾因**未跟踪的 `docs/audit-2.9.0/ui-render.md` 含共享盘字面路径**而失败一次；`4f41988` 把该字面量改为 `<共享盘>` 后全绿。这解释了 tag 与 HEAD 的文档差异，也说明「tag 上的审计文档不是被审计的那份」。

另：`plugcheck` 通过，但持续告警 `install-manifest.json` 仍是 2.8.24、与 2.9.0 的 client/index/version 哈希不匹配（见 P3-4）。

### 2.4 安全 / 正确性重点复核（任务 4，只找新问题）

**设备令牌（SEC-01）**：独立起 `tools/board_server.py` 子进程做真实 HTTP 探针（脚本 `D:\gp_video\dsh-job-board-audit-2828\probe-sec01-behavior.mjs`），结果：

- `POST /api/pair/code` → `POST /api/pair` 200，`expires_in` 跟随 `GP_BOARD_DEVICE_TTL_SEC=2`；过期后 `/api/board` **401**（TTL 真生效）；
- state.json 中**不含原始令牌**，只含 `token_hash`（64 hex = sha256）；字段为 `admin_fp/created_at/device_id/expires_at/last_seen/role/token_hash`；
- admin `/api/revoke` 200 → 该令牌 `/api/board` **401**；**设备自身调 `/api/revoke` → 401**（只有 admin 能撤）；
- `/api/health` 的 `legacyAppTokensActive=false`（legacy 默认关、fail-closed 方向正确）；
- `admin_fp` 代码（`tools/board_server.py:1861-1870`）为 `HMAC(key=设备令牌, msg=admin_fp)[:16]`，拿到 state.json 也无法离线字典化 admin 密钥——与文档一致。

**LOG-01/02 接管与续接者判定**：`lib/worker/worker.js:487-547` `recoverOrphans` 只回收 lease 过期、`remote_id` 为空、holder 为 `${workerId}/` 前缀、且无外部 taker 的 running 任务（LOG-01，agent 类只重排队不发远端）；`lib/index.js:71-84` `isResumeClaimOwner` 对 holder 严格匹配、holder 为空时 taker 必须等于自己（LOG-02，避免把别人已认领的任务补发重派）。测试通过，未见新缺陷。

**LOG-03 beat 落盘**：`tools/board_server.py:1200-1204`，beat 的 lease advance ≥ `_BEAT_FLUSH_ADVANCE_SEC`（5s）时立即 `save_state`；单测用真子进程 + kill -9 验证。未见新缺陷。

**LOG-04 单实例锁**：`tools/board_server.py:2760-2777` 第二实例 `sys.exit(2)`，`GP_BOARD_ALLOW_MULTIHOST=1` 才放行；测试真起进程。未见新缺陷，残余见 P3-5。

**UI-01/02**：`lib/client.js:1225-1268` 的 `pairSeq` 竞态保护、429 清码、关闭清 `pairData` 均有 jsdom 行为断言；`aria-modal`/`__dsbCrash` 在 `lib/client.js:2632/2711/2766/4577-4600`。**但 UI-02 的测试是读源码字符串**（`ui-dialog-a11y.test.mjs`），不是真实焦点陷阱；真实面板的三态截图/七路径仍缺（见 ③ P2-2、P3-3）。

**新发现（唯一代码缺陷，P2-1）**：重新配对后旧任务失去发言权——见 ③。

---

## ③ 新发现问题

### P2-1（新，必须修）重新扫码配对后，operator 无法对旧任务发言/回执

- **文件:行号（tag v2.9.0 / HEAD 4f41988）**：`tools/board_server.py:2432`（`tok_fp = sha256(token)[:16]`）、`:2502-2504`（`/api/say` 要求 `created_by_role=="operator" and created_by_fp==tok_fp`，否则 403 `task-forbidden`）；每次配对签发**新**设备令牌（`:2296`，state 只存 sha256 `:2346`）。设备 TTL 默认 7 天（`:1742`），到期后手机端唯一出路是重新扫码，于是必然触发。
- **外部并发修复（post-tag，不属 2.9.0 产物）**：审计中先出现未提交改动（09:47:18），随后 09:48:21 以 `de708a7` 提交——`/api/say` 改为按 operator 角色判定、新增 40 行回归测试（`test/worker/board-pairing.test.mjs`「重新扫码换令牌后仍可对旧任务发言」）、同步 `docs/pairing-protocol-v2.md` / `docs/operator-playbook.md`。审计员在该提交上复跑 `node --test test/worker/board-pairing.test.mjs`：**10/10 PASS**。**但 tag `v2.9.0` 仍是旧逻辑（`tools/board_server.py:2502-2504`），2.9.0 发布产物仍带此缺陷；该修复只能随重打 tag / v2.9.1 重新审计。**
- **复现（实测，独立 board 子进程）**（探针：`probe-repair-ownership.mjs`，已对**干净 tag 检出** `D:\gp_video\dsh-job-board-audit-2828\wt-2.9.0`（HEAD=`1523b5e`）复跑，结果一致，排除工作树并发改动干扰）：
  1. admin 生成配对码 → 手机配对得令牌 A；用 A `POST /api/create` 建任务 T；
  2. 用 A `POST /api/say {task_id:T,...}` → **200**；
  3. 同一部手机再次 `POST /api/pair`（新码）得令牌 B；
  4. 用 B `POST /api/say {task_id:T,...}` → **403** `{"error":"task-forbidden","hint":"operator 只能对自己创建的任务发言"}`；同时 B `POST /api/create` → 200（配额也重置）。
  探针脚本：同目录 `probe-repair-ownership.mjs`（可配 `PROBE_REPO`）与 `probe-sec01-behavior.mjs`（TTL/revoke/落库），或按上述四步手工 curl。
- **影响**：换手机、清浏览器存储、7 天 TTL 到期后，同一个操作员对历史任务既不能回执也不能留 note；面板上表现为「任务还在跑，但一句话都发不出去」。不涉及提权/数据泄露，定 P2。
- **建议**：归属判定从「设备令牌指纹」升为「operator 身份」（如共享 admin 会话下的 operator 角色 + 设备状态表，或把 `created_by_fp` 改为按角色比对）；若保持设备级归属，配对时提供「迁移/认领旧任务」入口并写文档。

### P2-2（证据链，发布阻断项）审计产物在 tag 上不完整，且与 base-head 记录对不上

- **文件:行号**：规程 §1.2 要求 7 个文件（`docs/release-review-procedure.md:38-51`）；tag `v2.9.0` 的 `docs/audit-2.9.0/` 只有 8 个文件（summary + commands + counterproof + scope），**缺 `full-audit.md`、`ui-render.md`、`usability.md`、`negative-gate.txt`、`gate.log`、`deploy.md`**；HEAD 补了 `ui-render.md`、`release-checklist.md`，仍缺 full-audit/usability/negative-gate/gate.log/deploy。
- `scope/base-head.txt:3` 记 head=`a50cd446`，但发布 tag=`1523b5e`；两者代码树相同、docs 树不同（490 文件差异），**tag 是在审计提交之后重建的**。
- `commands/results.jsonl` 记录的日志路径 `coverage\*.log` 在 tag 与 a50cd446 均不存在；只有 5 条命令（check-text/plugcheck/smoke-client/unit-test/pack-check），未包含 `gate`/`gate:stable`/`check-release-audit`/`check-maintenance-rules`。
- `docs/audit-2.9.0/ui-render.md:34` 自述「待补：面板三态截图、七路径×三态、降级占位/`__dsbCrash`；未完成前不满足 WI §4」。
- 规程 `§0:6`「证据不足一律 BLOCKED，不得写 PASS」；`§1.4:78` 定义 BLOCKED=未执行/证据缺失。**这是本次 BLOCKED 的主要原因**，不是代码问题。
- **复现**：`git ls-tree -r --name-only v2.9.0 docs/audit-2.9.0`；`git show v2.9.0:docs/audit-2.9.0/scope/base-head.txt`；`git cat-file -t v2.9.0`。
- **建议**：在 tag 内补齐 §1.2 七个文件（含真实 gate.log、负向门禁输出、UI 三态截图与 deploy 记录），把 base-head 的 head 改为 tag commit（或注明 a50cd446→1523b5e 的映射并附 empty-diff 证明），并补 coverage 日志。

### P3 观察与登记（不构成 2.9.0 的新缺陷，或已裁决范围内）

1. **P3-1**：`changed-files.txt` / `changed-paths.diff` 漏 `tools/board_server.py`（见 2.1）。summary.md:6 有口头说明，但 diff 证据本身不完整，`check-release-audit` 未报错。
2. **P3-2**：tag 重建（a50cd446 → 1523b5e）后，审计目录/文档与审计记录不再逐字节对应；对外若引用 `a50cd446` 的树哈希会与 tag 不一致。代码树已证一致（empty diff）。
3. **P3-3**：UI-02 的 `ui-dialog-a11y.test.mjs` 为源码契约断言（读字符串/正则），非运行时焦点陷阱；结合真实面板未走查，UI-02 的「可达性」结论证据偏弱（与 P2-2 的 UI 缺图相互印证）。
4. **P3-4**：`plugcheck` 告警 `install-manifest.json` 仍为 2.8.24、哈希与 2.9.0 的 client/index/version 不匹配；命令 exit 0，但安装侧信任链的清单未随版本更新（未跟踪文件，不在 pack 内）。
5. **P3-5**：LOG-04 同机多用户/`kill(pid,0)` 语义在 Windows 上可能把「权限不足」当「进程已死」；跨主机沿用 `GP_BOARD_ALLOW_MULTIHOST=1` 逃生口，均为已知残余风险，非新缺陷。
6. **P3-6**：`summary.md:15-18` 数字陈旧（845/845、23 路由/26 工具、1,810,141 B）与实测（846/849、38 路由/18 工具、1,811,442 B）不符；方向不改变（均绿），但发布证据的自洽性受损，建议随 P2-2 一起更新。
7. **P3-7**：`de708a7` 修了 P2-1，但 `docs/review/findings.json` 未登记 R-2829-01（112 条里没有该 id），findings→CP 的反证链出现孤项；若随 v2.9.1 发布，需补登记与对应 CP/测试。

---

## ④ 对 WI §0 四项前置的适用性判断

WI-001 `docs/release-work-instruction.md:11` 原文：**audit 目录、D1–D8（≥5 条真机）、副机装过、npm sha1 与本地 tgz 一致，任一不满足 → 不得发布。**

| # | 前置 | 2.9.0 实测 | 判定 |
|---|---|---|---|
| 1 | audit 目录齐备 | 目录存在；HEAD 上 §1.2 七件仅 2 件（缺 5），tag 上仅 1 件（缺 6，连 ui-render 都没有）；coverage 日志缺失 | **❌ 不满足（P2-2）** |
| 2 | D1–D8 ≥5 条真机 | `docs/audit-2.9.0/summary.md:32-43` 明写 D1 BLOCKED、D2–D8「2.8.27 沿用」；`release-checklist.md:10-12` 三项真机全 ❌；D8 要求部署后复探 `plugin=2.9.0`，未做 | **❌ 不满足** |
| 3 | 副机装过一个版本 | 同 checklist ❌；本次审计无法访问副机 GT14/PC2 的 2.9.0 安装记录 | **❌ 不满足** |
| 4 | npm sha1 = 本地 tgz | `npm pack` 本地 sha1 `ad79ef57…`；`npm view` registry 不可达，checklist:42 自述 publish ❌（E401/OTP） | **❌ 不满足（未发布，无法核对）** |

**适用性结论**：四项全部直接适用于 2.9.0，无豁免（WI §0 未给发布类豁免；`release-checklist.md:14` 自己也写「按 §0 不许发」）。即使代码全绿，按 §0 也只能判 **BLOCKED**。

---

## ⑤ 残余风险与放行项

**可放行的部分（若只谈代码质量）**
- 门禁全绿且我独立重跑复现：gate EXIT 0（849/846/0/3）、gate:stable 3/3、release-audit PASS、maintenance 10/10、client-render-smoke 81/81、负向门禁 33/63 FAIL 可复现。
- 29 条 CP 全部 EXECUTED、行为级证据可打开；8 条 findings（1 P1 + 7 P2）修复有测试锚定；设备令牌 sha256/TTL/revoke/legacy 关/admin_fp HMAC 经独立 HTTP 探针确认。

**不能放行的硬项（按顺序）**
1. **P2-1**：tag 仍带缺陷；`de708a7` 已有修复 + 回归测试 + 文档（审计员复跑 10/10）。须把该提交纳入发布产物（重打 `v2.9.0` 或发 `v2.9.1`），同步更新 scope/changed-files 与反证，并把 R-2829-01 登记进 `findings.json`，再跑 gate/负向门禁重审。若坚持设备级归属，则改为提供「旧任务迁移/认领」入口。
2. 补 **P2-2**：tag 内 §1.2 七件（tag 目前只有 summary.md，HEAD 多一张 ui-render.md；仍缺 full-audit、usability、negative-gate.txt、gate.log、deploy.md），真实 gate.log 与负向门禁输出，`coverage/*.log`；修正 base-head head 指向或给出 a50cd446→1523b5e 映射与 empty-diff 证明。
3. WI §0 第 2/3 项：至少 5 条 D1–D8 真机 + 副机安装 2.9.0 后维护通道回报 `plugin=2.9.0`（含 D8 复探），写进 `deploy.md`。
4. WI §4：真实面板三态截图、七路径×三态、降级占位/`window.__dsbCrash` 可见性；UI-02 若要保留 a11y 结论，补浏览器运行时焦点走查（当前仅源码断言）。
5. WI §0 第 4 项：`npm publish` 后核对 registry sha1 与本地 tgz `ad79ef57…` 一致，并把 `install-manifest.json` 更新到 2.9.0（清除 plugcheck 告警）。
6. 更新 summary.md 陈旧数字（845→846/849、23/26→38/18、1,810,141→1,811,442）与 changed-files/paths（补 `tools/board_server.py`）。

**残余风险（接受与否由发布人定）**
- `admin_fp` 64-bit 截断（HMAC 输出 16 hex）——碰撞需 ~2^32 次尝试且需 admin 轮换场景，风险低。
- 设备表上限 256、LRU 到 240，超限会挤掉最久未用设备；单管理员场景可接受。
- legacy app 令牌默认关闭属 BREAKING，升级需重新配对（文档已写）。
- 跨主机锁依赖 `GP_BOARD_ALLOW_MULTIHOST` 逃生口；同机多用户 Windows 权限语义下锁健壮性未覆盖（P3-5）。
- `client-render-smoke` 是 jsdom 自建 harness，不是真实浏览器；UI 结论最终仍以真实面板走查为准。

**一句话放行建议**：先按上面 1–6 补齐，再重跑 gate/gate:stable/负向门禁与 §1.2 证据链；在四项前置全部 ✅ 之前，本审计结论维持 **BLOCKED**，不建议发布 2.9.0。

---

*审计附注：本报告只写入了 `D:\gp_video\dsh-job-board-audit-2828\AUDIT-2.9.0-RESULT.md` 与同目录探针脚本 `probe-repair-ownership.mjs`、`probe-sec01-behavior.mjs`；本次审计未对仓库做任何修改（审计中途出现的 `M tools/board_server.py` 并发改动非本审计所为）。*

---

## 处置记录（主控，2026-12-13）

审计结论 BLOCKED 的四类阻断项按以下方式处理；本文件保留审计原始判断，处置写在末尾便于对照。

| 项 | 处置 | 证据 |
|---|---|---|
| P2-1 operator 发言归属（tag 内缺陷） | 已修：`/api/say` 归属按 `created_by_role="operator"`（同一板子 operator 视为同一操作员），设备令牌只留限速/审计；补回归用例 | commit de708a7；`test/worker/board-pairing.test.mjs` R-2829-01；`node --test test/worker/board-pairing.test.mjs` 10/10 |
| P2-2 §1.2 证据六件缺失 | 已补：`full-audit.md`（本文件）、`usability.md`、`negative-gate.txt`、`gate.log`、`deploy.md`；`ui-render.md` 保留负向门禁与 mock 说明 | 本目录 |
| P2-2 coverage/*.log 悬空引用 | 已补：`coverage/` 下 `gate.log`、`gate-1..3.log`、`negative-gate.log`、`check-*.log`、`smoke-client.log`，`commands/results.jsonl` 扩为 9 条 | 本目录 |
| P2-2 base-head 与 tag 不一致 | 重打 tag：最终提交 de708a7，`scope/base-head.txt` 同步为最终 head；tag 移动记录写入 `release-checklist.md` | `git rev-parse v2.9.0` = de708a7 |
| P3-1 changed-files 漏 tools/board_server.py | 已重生成 `git diff --name-status v2.8.28..HEAD`（28 项，含 tools/board_server.py） | `scope/changed-files.txt` |
| P3-6 summary 数字陈旧 | 已更新为 de708a7 实测：gate 852/849/0/3、gate:stable 3/3、pack 尺寸以最终打包为准 | `summary.md` |
| R-2829-01 未登记 findings | 已登记到 `docs/review/findings.json`（fixed-in-2.9.0） | findings.json |
| WI §0 副机未装 / npm 未发布 / D1 | **未解决**：需真机授权（D 阶段）与 npm OTP；因此最终发布仍需人工放行 | `release-checklist.md` §D |