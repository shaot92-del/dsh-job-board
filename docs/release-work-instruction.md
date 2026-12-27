# dsh-job-board 发版作业指导书（WI-001，v1.0）

> 依据：`docs/release-review-procedure.md`（规程 v1.2，§0–§10 + 附录 A/B/C）。
> 用途：把规程变成能照着做的一串动作。**发版当天从「一页速查」开始，卡住再翻对应阶段。**
> 适用：每一次发版（含 patch、含只改前端）。修订：事故每新增一条，就在 §8 速查表加一行。
> 现行门禁同步（v2.10.4+，基线 `dedaa09`：含已合入的 PR #14 GATE-ORDER 与 PR #15 §6.6）：机械门禁、审计证据新鲜度/豁免与公开发布闭环以本文件 §0、§2、§3、§6.5、§9 及 `package.json` 的 `gate`/`prepublishOnly` 为准；`docs/release-review-procedure.md`、`docs/release-audit-standard-R1.md` 中的历史流程/数字若与当前脚本不同，按当前脚本和最新审计标准执行。

---

## 0. 一句话判定

> **没有 `docs/audit-<ver>/` 目录、没跑完 D1–D8 真机派工、没在真副机装过一次、npm 包的 sha1 与本地 tgz 不等、`check-release-audit --strict` 未通过（`counterproof.verdict !== 'PASS'`、D 矩阵含 `UNKNOWN`、本版本真机新执行证据不满足且无合法版本绑定 waiver）——这几种情况任一出现，就不许发。**

---

## 1. 角色与开工条件

| 角色 | 谁 | 职责 | 不能做 |
|---|---|---|---|
| 人类负责人 | 用户（最终决策与授权人） | 定范围、风险与例外（含 LR-11 门禁与断言变更）；签收并给予最终发布授权 | 不以 AI 自述或口头通过代替人类签收与授权 |
| AI Lead | 总指挥（只调度与验收，不施工） | 只调度、维护任务板与状态卡、汇总证据与待决事项、核验流程并向用户报告；发布门发现问题只报告、不派修（LR-14） | 不改产品/测试、不跑测试套件、不自签、不代发，不自行 push / 合并 / 打 tag / publish |
| coder | 获授权的施工子代理 | 仅在授权范围内实现源码/文档并自检，回传实跑证据 | 不自行发布，不 push / 合并 / 打 tag / publish，不弱化门禁或擅自改既有断言，不超出授权范围 |
| tester | 独立会话的测试角色 | 在独立会话执行测试与回归、独立复跑并回传原始日志；不采信施工者自报 | 不改产品源码，不自行发布，不以被放宽的预期或自报计数替代实测 |
| 按需独立复核与归档 | security-reviewer / archivist（独立冷启动/按需） | 按需独立复核安全与证据并归档，只基于实测证据给出结论 | 不改产品/测试，不代签，不自行放行发布，不把自己未复跑的自述当通过依据 |

开工前必须确认：
- 工作树干净（`git status` 无未预期改动）；基线 tag 已定（如 `v2.7.0`）。
- 版本号六处一致：`package.json` / `lib/worker/version.js` 的 `VERSION` / `lib/client.js` 的 `CLIENT_VERSION` / `CHANGELOG.md` 首标题 / `tools/board_server.py` 的 `SERVER_VERSION` / `lib/solo-board.mjs` 的 `SOLO_SERVER_VERSION` 回退常量（前四处由 `check-text` 校验，MR-01 校验全部六处）。
- 变更清单已知（改了什么、影响哪几条路径）。
- 文档治理检查：本版本对应的架构/威胁模型/ADR/UI 指南/运维与发版文档已同步更新并完成评审；真实 GUI/多视口/读屏/产品签收证据或明确待办/延期记录已附（不得用自动 DOM 测试冒充）。

---

## 2. 阶段 A：开发自检（提交前 10 分钟）

```powershell
Set-Location <repo-root>\dsh-job-board
node scripts/worker/check-identifiers.mjs --require-rules   # 内置 20 条凭证规则 + 外部规则严格模式（缺失即失败）
node scripts/check-text.mjs --require-git                   # 文本卫生 + 版本一致性（需 git 工作区）
node scripts/plugcheck.mjs                                  # 包名/版本、routes、工具数、apply/dispose 装载
node scripts/check-ui-post-headers.mjs                      # UI 写请求头/会话令牌静态门禁
node scripts/check-invariants.mjs
node scripts/check-maintenance-rules.mjs                    # MR-01..MR-10
node scripts/client-render-smoke.mjs                        # 客户端渲染冒烟
node scripts/deploy/check-deploy-defaults.mjs               # 共享盘/默认部署校验（无共享盘需显式 DSH_ALLOW_SHARE_SKIP=1，输出 INCOMPLETE）
node --test "test/worker/*.test.mjs"                        # 单测
node scripts/check-release-audit.mjs --strict               # 审计留档 + 真机新鲜度/合法 waiver（见 §3；顺序：npm test → 本项 → pack-check）
node scripts/worker/pack-check.mjs --require-rules          # tracked 期望清单 + npm pack 解包校验
# 或一把梭（与 package.json gate 等价）：
npm run gate
# 正式发布前，prepublishOnly 在 npm run gate 之后执行 strict 发布审计，并追加共享盘真实校验与 smoke：
# check-identifiers --require-rules && check-text --require-git && npm run gate && check-release-audit --strict && check-deploy-defaults --require-share && npm run smoke && pack-check --require-rules
```

判定：全绿才能提交。`SKIP`/`WARN`/`INCOMPLETE`/超时/`ENOBUFS` 不得计为 PASS；本地无共享盘时 `DSH_ALLOW_SHARE_SKIP=1` 只允许用于开发调试，输出 `INCOMPLETE — share: SKIPPED`，不可作为发布通过证据；正式发布必须用真实 `DSH_SHARE_DIR` 过 `--require-share`。传输类用例若偶发 1 失败先排除端口竞争并保留日志，连续两次失败按回归处理。

提交纪律：
- 提交信息写「修什么/为什么」；含引号的中文标题用 `git commit -F <file>`；
- 新增/修改的脚本一律 LF + UTF-8 无 BOM（PowerShell 用 `[IO.File]::WriteAllText($p,$t,(New-Object System.Text.UTF8Encoding($false)))`）；
- 版本号变更须经人类负责人授权，由授权实施者按维护规则处理，复核者不得擅自修改。

---

## 3. 阶段 B：全量审计（不是增量）

```powershell
# 一次性采集证据骨架（scope/coverage/commands/negative/counterproof）
node scripts/audit-collect.mjs --version <ver> --base <上一版本 tag> --crash-bundle <旧版崩溃 client.js>
```

采集器要求：git 调用使用 64 MiB `maxBuffer`，git 失败直抛诊断（不静默返回空 diff）；输出与汇总中的真实凭据/个人目录须脱敏，禁止把原始 profile 备份（含 `channelSecrets` 等）复制进证据目录。

产出到 `docs/audit-<ver>/`：

| 文件 | 内容 | 判定 |
|---|---|---|
| `scope/` | base head、changed-files、`unified=0` diff | 范围底账存在 |
| `coverage/` | 单测/冒烟日志 | 命令 exit=0 |
| `commands/{commands.json,results.jsonl}` | 每条命令 + cwd + exit + 耗时 | 无失败 |
| `negative/README.md` | 旧版必须 FAIL、新版必须 PASS | 两侧都有输出 |
| `counterproof/{paths.json,summary.json}` | 四态清单（EXECUTED/UNEXECUTED/UNKNOWN/N/A） | **任一 UNKNOWN = BLOCKED** |

**硬门禁（`scripts/check-release-audit.mjs --strict`，`gate`/`prepublishOnly` 强制）**：
- `counterproof/summary.json` 的 `verdict` 必须为 `PASS`；`summary.md` 的 D 矩阵必须有 D1–D8 行，禁止 `UNKNOWN`，`BLOCKED` 行必须在备注列写明实质原因。
- 本版本真机新执行：`freshly_executed > 0 && carried_over === 0`（或逐行 `fresh_for` 全为当前版本，且不得与显式计数矛盾）。
- 若确有沿用项（`carried_over > 0`），仅当 `docs/audit-<ver>/counterproof/release-waiver.json` 合法时输出 `PASS_WITH_WAIVER`：必须绑定当前 `version`、`waived_rows` 只含具体 D1..D8 行号（禁通配/重复）且数量恰等于 `carried_over`、含明确 `approver`/`approved_at`/`reason`/`approval_ref`。豁免必须经用户/人类书面批准并在下一版本重新审批，不得自动继承；P0/P1 永不豁免。
- 严格模式禁止 `DSH_SKIP_RELEASE_AUDIT=1`（即使设置 `DSH_SKIP_RELEASE_AUDIT_ALLOW=1` 或在 CI 中）；非严格模式设置该跳过变量也必须显式 `DSH_SKIP_RELEASE_AUDIT_ALLOW=1` 或 CI，且只作本地预演、不可用于正式发布。

交给审计员（新会话、全量、不给「只审 N 条」的框）必须带：
1. 范围底账；2. 改动清单；3. 已跑命令与输出；4. 要它回答的三件事（能不能发 / 有无新问题 / 外部可用性五步走查）。

审计员返回 `PASS` / `FAIL` / `BLOCKED`：
- `FAIL` → 修完从阶段 A 重来；
- `BLOCKED` → 补齐证据再判，不许「口头通过」；
- `PASS` → 进阶段 C。

> 六类**不能**单独当通过证据的材料：语法检查、源码里搜到字符串、默认首页能开、测试总数、pack-check、安全「无 P0/P1」。

---

## 4. 阶段 C：可用性走查（UI）

必做三件事：

1. **数据翻转**：初始为空 → 数据到达 → 再清空，三态都截图。2.7.0 就是「空态让模型区 `return null`」，数据一来就走进坏分支。
2. **七条路径矩阵**：每条路径 × 正常/空/畸形数据，留截图或 DOM 证据。
3. **降级可见**：故意制造渲染异常，确认面板显示占位 + `window.__dsbCrash`（不是整槽白屏）。

负向门禁（证明你的测试**能抓住**这个 bug）：
```powershell
$env:SMOKE_BUNDLE = 'C:\path\to\case\lib-client-2.7.0-crash.bak'
node scripts/client-render-smoke.mjs      # 必须 FAIL（含 Minified React error #130），exit=1
Remove-Item Env:\SMOKE_BUNDLE
node scripts/client-render-smoke.mjs      # 必须 PASS，exit=0
```
两边输出都要贴进 `docs/audit-<ver>/ui-render.md`。

---

## 5. 阶段 D：真机安装 + 派工矩阵（本轮最容易漏）

### 5.1 安装（原子，绝不用 robocopy 覆盖运行中目录）

在**副机**上运行 `scripts/deploy/upgrade-worker.ps1`（或 `scripts/deploy/install-agent-worker.ps1`；所有包来源均强制 SHA256 校验，必须提供 `-ExpectedSha256 <64位hex>`、`$env:DSH_PKG_SHA256` 或同目录 `<包名>.sha256` sidecar；也可由面板「安装更新」/维护通道 `upgrade` 写动词按 `trustedPackages` 白名单执行）：
- 脚本会：解包 → 校验 → `.stage-<ts>` → 写 `install-manifest.json` → 旧目录改名 `.bak-<ts>` → 换名 → 复核（版本 / 文件数含清单 / 关键文件 SHA256）→ 失败回滚并**自动拉起 DSH**。
- 装完立刻验三件事：
```powershell
# 1) 版本探针（板上看 note，或本机 doctor）
Invoke-RestMethod http://127.0.0.1:<port>/api/board/ui/doctor | Select-Object version,installedVersion
# 2) DSH 确实在跑（进程 + 面板能开）
# 3) 插件无安装清单 warn（有 warn = 混合树，回滚）
```

### 5.2 派工矩阵 D1–D8（每格真派一次，板上看终态）

| # | 目标机 | mode | model | 期望 |
|---|---|---|---|---|
| D1 | 本机 | exec | — | done, `exit=0` |
| D2 | worker-1 | exec | — | done, note 带 `worker:worker-1` |
| D3 | worker-1 | agent | 空（auto） | 走本机 worker；done 或明确 `agent-not-allowlisted` |
| D4 | worker-1 | agent | 本机清单内模型 | done，且 **`remote_id` 为空** |
| D5 | worker-1 | agent | 云模型 | done 或 **可操作 blocked**（说缺 provider/登录），不许沉默 failed |
| D6 | worker-3 | agent | 同上 | 同上 |
| D7 | 任意 | agent | 清单里不存在的模型 | 秒级 blocked，note 含「不在 … 在线清单」 |
| D8 | 任意 | maint | version | done，`plugin=<ver>` |

取证：`\\server\share\dsh-board\state.json` 里按 task_id 抓 `status / note / remote_id / 时间`。
副机配置前置（agent 派工）：`workerMode=on`、`agentEnabled=on`、`agentAllowlist` 至少一条能命中（受控机 `[{id:"any",matchAll:true}]`）、云模型需副机有同名 provider 且凭据就绪。
证据要求：每个 D 行必须在**当前版本**的真实机器/真实进程上重新执行（`freshly_executed` 计数、逐行 `fresh_for`），沿用旧版本证据必须按 §3 与 ADR-006 的 waiver 规则显式登记；`verdict=BLOCKED`/缺行不能作为通过。维护写动词另需副机 `trustedPackages` 与公钥信任锚；只读 `version` 探测不得被写通道问题混算。

---

## 6. 阶段 E：发布

### 6.1 npm
```powershell
$env:HTTP_PROXY=''; $env:HTTPS_PROXY=''
npm publish .\wfcj-dsh-job-board-<ver>.tgz --access public --noproxy '*'   # 需 2FA 授权（人）
npm view '@wfcj/dsh-job-board' dist-tags --noproxy '*'                    # latest=<ver>
npm view '@wfcj/dsh-job-board@<ver>' dist.shasum,dist.fileCount --noproxy '*'
```
- **必须核对**：`dist.shasum` == 本地 tgz 的 SHA1；`fileCount` == pack-check 的数字。
- 发布失败类型：`EOTP`（需人授权 / bypass token）、TLS 失败（代理，加 `--noproxy '*'`）。
- `npm publish` 会触发 `prepublishOnly` 全链，按实际顺序：`check-identifiers --require-rules` → `check-text --require-git` → `npm run gate`（内含 `npm test` → `check-release-audit --strict` → `pack-check --require-rules`）→ 顶层 `check-release-audit --strict` → `check-deploy-defaults --require-share` → `npm run smoke` → 顶层 `pack-check --require-rules`；任一项失败即中止发布，不跳过、不改宽松参数。发布动作须经用户当下明确授权。

### 6.2 GitHub Release + tag
```powershell
git tag -a v<ver> <commit> -m "v<ver>: <一句话>"
git push origin main; git push origin v<ver>
git ls-remote --tags origin | Select-String "v<ver>"
```
再到 GitHub 建 Release（正文写：修什么 / 怎么验 / 已知限制 / 回滚方式；并按 §6.6 附本版发布状态卡与核心审计摘要的 SHA-256 外部公开对照锚点）。**Releases 与 tag 必须同时存在**——客户端更新提示读 Releases。

### 6.3 商城（awesome-dsh-plugin）
- 条目已合并就不动；只在描述与实际能力不符、或维护者提了意见时更新。
- 维护者意见视为发版输入，处理完在 PR 里回一条并附 commit。

### 6.4 旧版本 deprecate（有问题的版本）
```powershell
npm deprecate "@wfcj/dsh-job-board@<旧版>" "<原因>，请升级到 <ver>"
```

### 6.5 公开发布闭环门禁（硬条款）
- **发布动作不等于发版完成**：完成 `npm publish` + 推送 `v<ver>` tag + 创建 GitHub Release 只是完成发布动作；**只有执行 `npm run verify:public -- --version <ver>` 且 GitHub / npm / 插件市场（awesome-dsh-plugin）三项全部 PASS，才能对用户宣告发版完成或进入下一版本开发**。
- **任一渠道 FAIL 即未闭环**：若任一渠道返回 FAIL（例如插件市场目录 `plugins.json` 仍停留在旧版本，报错 `market-catalog-stale`），本次发布状态为**未闭环**，必须修复对应渠道（如触发 `awesome-dsh-plugin` 的 `workflow_dispatch(target_repo)` 或等待其 `02:23 UTC` nightly 刷新，必要时可带 `--wait-market <秒>` 有界轮询）并重跑 `npm run verify:public -- --version <ver>` 直至三项全绿。
- **在线安装路径验收（硬要求）**：公开发布验收必须包含「**干净 profile 从 npm 在线安装（禁止 `file:` / `link:` 本地开发安装）并验证 DSH 原生插件详情/市场在线更新路径**」，不得用本地开发安装或共享盘维护通道替代公开渠道闭环。

### 6.6 证据 sidecar 新老划断与 GitHub Release 外部公开对照锚点（软治理）

> 本节不新增脚本、不改门禁判定、不追溯改写历史证据；只消除 `.sha256` sidecar 指向歧义，并准确描述公开发布锚点。

**一、审计/证据 sidecar 新老划断**（不适用于 §5.1 安装包 `<包名>.sha256` 这类部署校验文件）
- **新文件新规则**：自本次修订落库之日起（以本文件对应 git 提交日期为准），新建的审计/证据 `.sha256` sidecar 只哈希**随仓库实际归档的副本**，并与其一一对应；不得指向未入库原件、脱敏前原件或重算前的旧字节。例如按新规则新建 `evidence-manifest.sha256` 时，只记录归档 `evidence-manifest.json` 的 SHA-256（不指向外部原件；历史同名 sidecar 按下一条“历史不追溯”保留），清单内部再登记各归档副本的字节数/SHA-256。
- **原件与归档副本并存**：仓库内 `<归档文件名>.sha256` 一律指归档副本；原件的 SHA-256 与“原件→归档副本”的变换/脱敏说明写入归档清单或索引（参考 `docs/audit-2.10.4/scope/cu04-archive-index.json` 的做法）。不得用同一 sidecar 混指两份不同字节的文件。
- **历史不追溯**：本规则生效前已生成的 sidecar/清单保持原样，不重算、不改指向、不覆盖旧哈希；由归档说明明确其对应原件还是归档副本，并分别保留原件 SHA-256、归档副本字节数/SHA-256 及 transform 说明。新规则不静默套用于历史文件。
- **责任**：归档/复核角色核对 sidecar 指向并在摘要记录两类哈希；发现指向不一致时如实登记并按新老划断处理，不把旧证据改写成“看似一致”。

**二、GitHub Release 外部公开对照锚点（不是不可变时间戳）**
> 职责边界：本仓库本地改动/文档对话只负责本地文档与校验，不执行 GitHub 操作；**GitHub Release 正文写入外部锚点由「GitHub 发布门」对话在人类授权后执行**。
- **发布时写入**：由「GitHub 发布门」对话在人类授权后创建 GitHub Release，并在正文（“修什么 / 怎么验 / 已知限制 / 回滚方式”）之外，附上本版 `release-status-card.md` 与核心审计摘要（如 `docs/audit-<ver>/summary.md`）的 SHA-256（evidence root），并标明版本号、commit、tag；只写公开且已归档对象的路径/哈希，不写本机绝对路径、凭据或内部信息。
- **定位（如实口径）**：GitHub Release 是**公开、可外部对照的锚点（弱时间锚）**。Release 正文与 tag 可被有权限的仓库管理员编辑、移动或删除，且锚点形成于发布之后，因此**不是“不可变时间戳”**，不是 WORM/公证，也不能阻止发布前被篡改；其可信度取决于仓库/分支/tag 的保护与账号安全。
- **加固与记录**：不新造本地 Hash Chain；建议启用分支/tag 保护并限制发布权限。人类发布后在发布记录/状态卡记下 Release URL、Release ID（或发布时间）及被锚定的哈希。复核时以归档副本实算 SHA-256 与 Release 正文对照；若正文被改，只表明当前锚点与历史发布记录不一致，不能反推证据从未被篡改。

---

## 7. 阶段 F：上线后观察与回滚

观察（首 24 小时）：
- 面板能开、点「派工」不白屏；
- 板上任务能进终态（`done` / 明确 `blocked`），不出现沉默 `failed`；
- 副机能领到任务（note 有 `worker:<machine>`）。

回滚（按代价从低到高）：
1. **配置回滚**：用最早的 `cordis.patch.yml.bak-maint-*` 覆盖；
2. **插件回滚**：`\\server\share\dsh-pkg\dsh-job-board\rollback-worker-1.cmd`（把当前目录改名 `.broken-<ts>`，最近 `.bak-*` 换回）；
3. **npm**：发更高补丁版覆盖 `latest` + `deprecate` 坏版本（版本不可撤销）；
4. 任何回滚动作都要在板上 `board_say` 留一句，并写进 `docs/audit-<ver>/summary.md`。

---

## 8. 坑速查（全是这两天真踩过的）

| 症状 | 真实原因 | 正确做法 |
|---|---|---|
| 点「派工」整槽白屏、`React error #130 args[]=object` | `h(h(...))`，element type 是对象 | 外层补 `'div', null`；冒烟严格校验 type |
| 冒烟全绿但线上崩 | 冒烟只渲染默认态 | 加 `ask=true` + 数据翻转用例；用 `SMOKE_BUNDLE` 证明能抓住旧包 |
| worker-1 装完 DSH 起不来，`does not provide an export named 'canDispatchRemote'` | 混合树（新 index + 旧 dispatch-filter） | 原子安装 + 清单校验；禁止 robocopy 覆盖运行中目录 |
| 装脚本报 `Warn is not recognized` | 调用了未定义函数 | 统一 `Say/Warn/Die` 三件套 |
| 复核「多了一个文件」108 vs 107 | `install-manifest.json` 被算进比对 | 比较 `$srcFiles.Count + 1` |
| `Cannot bind parameter 'RemainingScripts'` | `($x \| ForEach-Object { } -join ',')` 少括号 | `(((...) \| ForEach-Object { }) -join ',')` |
| 只改配置时 `Exit=1`、配置没写 | `-SkipPackage` 分支 `$tmp` 未赋值，收尾 `Test-Path` 抛异常 | 配置写入走 `patch-config.ps1`，失败也要拉起 DSH |
| 派工直接 failed「headless 后端不支持指定模型」 | 机器名大写命中远程桥 | 带 model 的 agent 不进远程桥（2.7.2 修）；D4 验 `remote_id` 空 |
| 派工 blocked `agent-not-allowlisted` | allowlist 条目只有 id、无 `matchAll`/前缀 | 受控机写 `[{id:"any",matchAll:true}]` |
| `npm publish` 报 `EOTP` | auth-and-writes 账号需人授权，URL 被脱敏 | 人授权 / bypass token；别反复重试 |
| npm 报 `ECONNRESET` | 7897 代理拦 TLS | `--noproxy '*'` + 清代理环境变量 |
| 客户端不提示更新 | 只推 tag 没建 Release | tag + Release 同步 |
| 票据 `maint-ticket-badsig` | 手抄票据串错 | 程序化 POST，或抄完比对长度（432 字符） |
| `config-set` 没写盘 | 默认 `dryRun=true` | 显式 `"dryRun": false` |

---

## 9. 一页速查（发版当天贴手边）

```
□ 工作树干净；版本号六处一致；基线 tag 已知
□ npm run gate 全绿（含 check-identifiers --require-rules、check-text --require-git、check-maintenance-rules、check-release-audit --strict、pack-check --require-rules）
□ prepublishOnly 整链（含 --require-share 真实共享盘、npm run smoke）通过；SKIP/WARN/INCOMPLETE 未混入 PASS
□ node scripts/audit-collect.mjs --version <ver> --base <tag> --crash-bundle <bak>
□ 全量审计 PASS（新会话、全量、不给「只审 N 条」）
□ 反证清单 verdict=PASS、无 UNKNOWN；本版本真机新鲜证据满足 strict（或无合法 waiver 则重新执行）；豁免有用户书面批准与四元组
□ 负向门禁：旧包 FAIL + 新版 PASS（两条输出都贴档）
□ UI：数据翻转三态 + 七路径 × 三态截图 + 降级占位可见；真实 DSH GUI/多视口/主题/缩放/键盘/读屏/产品任务验收按 docs/ui-guidelines.md 逐项留证或如实列待办
□ 架构/威胁模型/ADR/UI 指南/运维与发版文档已同步更新并评审
□ 真副机原子安装：版本 / 文件数 / SHA256 / 清单 warn 无
□ D1–D8 真派工，D4 remote_id 空，D5/D7 是可操作 blocked
□ npm publish 成功；dist.shasum == 本地 sha1；fileCount 对
□ tag 已推；Release 已建（正文含修什么/怎么验/已知限制/回滚方式 + 状态卡与核心审计摘要 SHA-256 公开对照锚点，见 §6.6）
□ 新建证据 .sha256 sidecar 只指归档副本；历史 sidecar/哈希未重写，原件与归档两类哈希及 transform 说明齐（§6.6）
□ npm run verify:public -- --version <ver> 三项（GitHub/npm/市场）全 PASS（任一 FAIL 均未闭环，不宣告完成）
□ 干净 profile 从 npm 在线安装（禁 file:/link:）并验证 DSH 原生插件详情/市场在线更新路径
□ 有问题版本已 deprecate；回滚话术在手
□ docs/audit-<ver>/summary.md 写齐 C1–C8 适用性
```
