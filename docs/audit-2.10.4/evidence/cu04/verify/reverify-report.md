# v2.10.4 阶段 B · CU-04 修复后独立复验报告

- 复验角色：独立 tester 子代理（非修复者；只读仓库，只写外部 verify 目录）
- 复验时间：2026-12-24 23:22–23:31（Asia/Shanghai，+08:00）
- 仓库：`<CANDIDATE>`（未 commit / 未 push / 未 tag / 未发布）
- 证据目录：`<PHASE_B_EVIDENCE>\cu04-remediation\verify\`
- 结论（仅本地取证，不是最终发布授权）：**两次连续单文件测试均 exit 0 且 4/4 pass、CU-04 4/4 通过且真实 msedge/CDP 有 sidecar 独立观测；`npm run gate` exit 0；`npm run prepublishOnly` exit 0；结束后仓库 tracked/untracked 干净，CU-04 残留进程 0、两处 temp 残留目录 0。** 同时如实保留：check-text 487 WARN（两次）、deploy share 15 WARN（两次）、install-manifest stderr 告警（一次/命令）、npm test 3 个 skipped（两次）；本次未使用任何 skip/waiver/绕过变量。

## 1. 基线与最终仓库状态

| 项 | 初始（运行前） | 最终（运行后） |
|---|---|---|
| HEAD | `52d7e56acfdf5a13ce5840a37afeb0b585c6baad` | `52d7e56acfdf5a13ce5840a37afeb0b585c6baad` |
| HEAD 父提交 | `c299cc99e175a4847bb7b9ce2afa0c800f76a416` | 同左 |
| 分支 | `chore/v2.10.4-cleanup` | 同左 |
| `git status --porcelain=v1 --untracked-files=all` | 空（tracked 修改 0、untracked 0、tracked 文件 1014） | 空（tracked 修改 0、untracked 0、tracked 文件 1014） |
| `git diff --stat` / `--cached --stat` | 空 | 空 |
| ignored 条目数 | 3 | 3（条目名相同） |
| 匹配 msedge（`--user-data-dir` 且 `dsh-cu-cdp-`） | 0 | 0 |
| <TEST_TEMP_ROOT> `dsh-cu-cdp-*` 目录 | 0 | 0 |
| `<USER_LOCAL_TEMP>` `dsh-cu-cdp-*` 目录 | 0 | 0 |
| 正常 msedge 总数（仅计数） | 33 | 33 |

`git diff --stat c299cc99..52d7e56`：

```
 test/worker/console-update-notice.test.mjs | 418 +++++++++++++++++++++++++----
 1 file changed, 370 insertions(+), 48 deletions(-)
```

- 该范围仅 1 个修改文件：`test/worker/console-update-notice.test.mjs`；补丁原样副本：`verify\cu04-fix.diff`（18404 B）。CU-04 代码块所在文件为当前 HEAD 的 1218 行版本。
- ignored 条目（均不在 tracked 内，也未被我编辑）：`_runtime.log`（最终 1,757,868 B，mtime 2026-12-24T23:30:14+08:00，sha256 `71f5b8aa7a9a948716592efbb54d83da3484086c498a403cd62a6004cd8721c9`，mtime 落在本轮 gate/smoke 期间，属运行时自然改写）、`install-manifest.json`（44,300 B，mtime 2026-12-22T21:39:05+08:00，sha256 `3d6ae52b13adcd54a6d44bc69144eb3233a905b8aa7fcf9270c2b672a1c3e9aa`，未变旧文件）、`tools/__pycache__/board_server.cpython-312.pyc`（194,156 B，mtime 2026-12-24T22:12:11+08:00，sha256 `d85bc021dfa52e99fa630556ca235ebcde117128152c177ffdef6c981dd78902`，运行前已存在）。初始快照只保存 ignored 名称/计数，未取初始哈希；不据此声称 ignored 字节零变化。
- 初始/最终快照文件：`verify\snapshot-initial.json`、`verify\snapshot-initial-proc.json`、`verify\snapshot-final.json`。

## 2. 第一步：连续两次单文件测试 + 真实浏览器 sidecar 观测

每次由独立驱动脚本在全新 pwsh 7.6.9 进程里启动一个独立 `node --test test/worker/console-update-notice.test.mjs` 进程，串行执行；stdout/stderr 由原生重定向原样落盘（无过滤/截断），未设置任何 skip/waiver 或跳过变量；`TEMP=TMP=<TEST_TEMP_ROOT>`。每次同时启动只读 sidecar（`verify\sidecar-cdp-monitor.ps1`，独立 pwsh 进程，每轮 `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'"` 读取 CommandLine，并只读尝试读取 profile 的 `DevToolsActivePort` 与 `http://127.0.0.1:<port>/json/version`；不杀进程、不改测试/仓库/文件系统对象）。驱动脚本：`verify\run-targeted.ps1`。

### Run 1

- 命令：`node --test test/worker/console-update-notice.test.mjs`；cwd 仓库；开始 2026-12-24T23:23:42+08:00，结束 23:23:45+08:00，durationMs **2726.9**，exit code **0**。
- 原始日志：`verify\run1.stdout.log` 628 B，sha256 `af30fd8c03fa8add699f749af3da9f8ad94289cb261e56ea534282e2535c7a7b`；`verify\run1.stderr.log` 0 B，sha256 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`。
- 原始 stdout 关键尾行：`✔ CU-04: 真实无头浏览器 1366x768 布局回归（Enter/Space 打开、无压扁无内部滚动、标题与操作按钮全在可视区内） (2306.2615ms)`；`ℹ tests 4` / `ℹ pass 4` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 0` / `ℹ todo 0` / `ℹ duration_ms 2541.8919`。CU-01/02/03 均 `✔`。
- Sidecar（`verify\run1.sidecar-cdp.json`，6428 B，sha256 `9b220a44e9a482ce7b3585e5a02cb905c4f9848edd93f93580c1429579d254bf`；sidecar exit 0，pollCount 11，CIM 错误 0，轮询耗时中位 242.1 ms / 最大 531.9 ms）：
  - 根进程 `msedge.exe`：PID **1656**，PPID 57288，进程类型 `browser-root`，同时匹配 `--headless=new` 与 `--remote-debugging-port=0`，`user-data-dir=<TEST_TEMP_ROOT>\dsh-cu-cdp-WgCwjz`（basename `dsh-cu-cdp-WgCwjz`），sidecar 于 elapsed 873.6 ms / 23:23:43.226+08:00 首次发现。
  - 同一 profile 下共观测到 **14** 个不同 msedge 进程行（1 个 browser-root + crashpad-handler/gpu-process/utility×2/renderer 等 13 个子进程），列为下界（轮询间隔及 CIM 查询耗时约 0.24 s，短命子进程可能漏采）。
  - profile 证据：`<TEST_TEMP_ROOT>\dsh-cu-cdp-WgCwjz\DevToolsActivePort` 存在（59 字符，首次见 23:23:43.6979778）；端口 **8388**；`GET /json/version` 实际可达，HTTP **200**（23:23:43.791191+08:00）；目录首次见 23:23:43.2516643，最后见存活 23:23:45.0086823，sidecar 检出已消失 23:23:45.2172833。即真实浏览器在测试时间窗内启动并由测试自身清理。
- 运行前/后快照（`run1.pre-snapshot.json` / `run1.post-snapshot.json`）：pre total msedge 33 / CU 0 / <TEST_TEMP_ROOT> 目录 0 / Local Temp 目录 0；post total msedge 33 / CU 0 / <TEST_TEMP_ROOT> 目录 0 / Local Temp 目录 0。相对运行前无新增残留。

### Run 2

- 同上命令、独立全新进程；开始 2026-12-24T23:24:01+08:00 附近（驱动记录 23:24:02），结束 23:24:04，durationMs **2705.3**，exit code **0**。
- 原始日志：`verify\run2.stdout.log` 629 B，sha256 `7c563c2d6212dfaa3eb59550b5178cfe324e57b1ccaed0612fc2558fd4556893`；`verify\run2.stderr.log` 0 B，sha256 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`。
- stdout 关键尾行：`✔ CU-04: 真实无头浏览器 1366x768 布局回归（Enter/Space 打开、无压扁无内部滚动、标题与操作按钮全在可视区内） (2286.3007ms)`；`ℹ tests 4` / `ℹ pass 4` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 0` / `ℹ todo 0` / `ℹ duration_ms 2522.1852`。CU-01/02/03 均 `✔`。
- Sidecar（`verify\run2.sidecar-cdp.json`，6440 B，sha256 `58d550468c87962693a220541c28ca58bcb160b7fb16b410383b114d17c06969`；sidecar exit 0，pollCount 11，CIM 错误 0，轮询耗时中位 243.9 ms / 最大 509.5 ms）：
  - 根进程 PID **51312**，PPID 55180，类型 `browser-root`，`--headless=new` + `--remote-debugging-port=0`，`user-data-dir=<TEST_TEMP_ROOT>\dsh-cu-cdp-TceXyf`（basename `dsh-cu-cdp-TceXyf`），elapsed 859.2 ms / 23:24:02.6799977+08:00 首次发现。
  - 同 profile 共观测 14 个不同 msedge 进程行（1 browser-root + 13 子进程；同上为下界）。
  - `DevToolsActivePort` 存在（59 字符，首次见 23:24:03.1322024），端口 **3053**；`GET /json/version` 实际可达 HTTP **200**（23:24:03.2133303+08:00）；目录首次见 23:24:02.6942003，最后存活 23:24:04.649316，检出消失 23:24:04.8525709。
- pre/post 快照：前后均 total msedge 33 / CU 0 / <TEST_TEMP_ROOT> 目录 0 / Local Temp 目录 0，无新增残留。

### CU-04 代码/断言语义核对（当前 HEAD `test/worker/console-update-notice.test.mjs`）

- L1200 定义 CU-04 测试；L1201–1205 仅当 `findHeadlessBrowser()` 找不到 Edge/Chrome 可执行文件时 `t.skip(...)` 并 `return`。本机存在 Edge，且 sidecar 实际抓到根浏览器进程，故 skip 分支未走。除此之外该测试无 `skip`/waiver/条件提前返回。
- L1038 `fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cu-cdp-'))`；L1043–1056 `spawn(browserExe, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir=...','--window-size=1366,768', url])`。
- L1058 等待 CDP；L1060–1061 取 page target 并 `assert.ok(pageTarget, ...)`；L1117–1122 `Emulation.setDeviceMetricsOverride({width:1366,height:768,deviceScaleFactor:1,mobile:false})`；L1123 `Page.navigate`；L1126–1135 等待页面 ready，超时抛错；L1138–1182 在页面内聚焦版本 pill、派发真实 `keydown` Enter 打开 `#dsb-update-guide-panel`，取 `getBoundingClientRect`/`getComputedStyle` 实测盒模型与标题/GitHub 链接/复制升级命令/重新检查更新/关闭 5 个元素是否完整落在面板与视口矩形内，再派发 Esc 关闭、Space 重开，返回 `snap`；L1194–1196 无论成功失败在 `finally` 清浏览器进程、关 HTTP server、删 profile 目录。
- 实际断言执行链（Node 层逐条无跳过，任一失败会抛错使测试失败）：L1207 `m.error===undefined`；L1208 `m.overflowY==='visible'`；L1209 `m.scrollH<=m.clientH+2`（无压扁）；L1210 `m.scrollTop===0`；L1211 `m.titleInside===true`；L1212 `m.copyInside===true`；L1213 `m.linkInside===true`；L1214 `m.recheckInside===true`；L1215 `m.closeInside===true`；L1216 `m.closedOnEsc===true`；L1217 `m.reopenedOnSpace===true`。共 **11 条 `assert.*`**（含 1 个 `assert.ok` 盒模型约束 + `m.error` 守卫 + 9 个返回字段相等/布尔断言），另有 L1061 page target `assert.ok` 与 L1133–1135 ready 超时抛错。测试结果 4/4 pass、0 skip 且 CU-04 耗时 2.29–2.31 s（远大于纯 mock 用例毫秒级）与 sidecar 实际浏览器生命周期一致。
- 局限（如实）：node:test 报告只输出通过状态/耗时，未在测试内埋点逐条断言计数；在不改测试文件前提下，本报告对「11 条断言均执行」的证据是只读代码路径核对（无分支跳过/无条件直通）+ sidecar 证明前置浏览器确实启动且 CDP 可达 + 通过/跳过计数。sidecar 是独立观测，非测试输出的一部分，轮询粒度与 HTTP 探测为抽样证据；不声称捕获了全部瞬时子进程。

## 3. 第二步：完整 `npm run gate`

- 执行环境（每个 npm 步骤使用独立全新 pwsh 7.6.9 进程，驱动 `verify\run-npm-step.ps1`）：先清除 `DSH_SKIP_RELEASE_AUDIT`、`DSH_SKIP_RELEASE_AUDIT_ALLOW`、`DSH_ALLOW_SHARE_SKIP`、`DSH_HEAVY_EXEC_TESTS`（meta.envCheck.clearedSkipVarsAbsent=true）；设置 `DSH_INTERNAL_IDENTIFIERS`（只从规则文件读入进程 env，未打印/未记录内容；meta 仅记 set=true、length=665）、`DSH_SHARE_DIR=<SHARE_TEST_ROOT>`（set=true）、`TEMP=TMP=<TEST_TEMP_ROOT>`、cwd=仓库；Node v24.22.2 / npm 11.19.1。
- 实际命令：`cmd.exe /d /s /c "npm run gate"`；开始 2026-12-24T23:24:42.8045553+08:00，结束 23:25:51.5184285+08:00，durationMs **68710.7**，**exit code 0**。
- 原始日志：`verify\gate.stdout.log` **165950 B**，1544 行，sha256 `ee2899f411cf162d88601665a056265ab23f3824d2c10910d996aaef8a3870e0`；`verify\gate.stderr.log` **278 B**，sha256 `f5ec8e868b83733a7950dcc3b15fbeccdc624449d26bfc12f3299473c96752fe`。元数据 `verify\gate.meta.json`。
- 各步骤真实日志结果：
  1. `check-identifiers --require-rules`：stdout L5 `check-identifiers: PASS — 扫描 1012 个 tracked 文本文件，0 命中（规则 28 条，含内置凭证规则）`。
  2. `check-text --require-git`：stdout L6 `check-text: 扫描 956 个文件（root=<CANDIDATE>\）`；L8 `WARN（487）`；仅列前 200 条后在 L209 `… 其余 287 条省略`；L211 `check-text PASSED（487 warning(s)）`。WARN 类型为首行 long-line 等（不隐瞒）。
  3. `plugcheck`：stdout L212 `PASS  name=@wfcj/dsh-job-board  tools=18  routes=38`、L213 tools 清单（含 sh_run/sh_read/sh_write/sh_list/board_* 等 18 项）；同时 stderr（L1，278 B）出现旧 `install-manifest.json` 告警：`[dsh-job-board] 安装完整性告警：关键文件大小不符：lib/index.js（清单 282838 / 实际 281618）；关键文件哈希不符：lib/index.js；关键文件大小不符：lib/client.js（清单 314180 / 实际 314059）；关键文件哈希不符：lib/client.js`。来源为 workspace 中 ignored 的旧 install-manifest.json 与当前 lib 不一致（plugcheck 加载 `lib/index.js` apply 时 verifyInstall 告警）；命令继续 exit 0，归档为 WARN 不计作无告警。npm test 子进程 stdout 中也有同内容告警行（预期测试环境噪声）。
  4. `check-ui-post-headers`：stdout L214 `checked=8 post=2 violations=0 allowed=0`，0 violations，链继续 exit 0。
  5. `check-invariants`：L215–222 I-1..I-8 全 `[PASS]`，L224 `不变量检查全部通过（8 项）`（8/8）。
  6. `check-maintenance-rules`：L225–234 MR-01..MR-10 全 `[PASS]`，L236 `维护期规则门禁全部通过（10/10 项）`（10/10）。
  7. `client-render-smoke`：L237–350 逐项 `ok`，L351 `PASS  client-render-smoke：114/114 项（插件 v2.10.4 常显于面板标题区）`（114/114）。
  8. `check-deploy-defaults`（gate 内调用，无 `--require-share` 但 `DSH_SHARE_DIR` 已设置）：L352–366 共 **15** 条 `WARN prep-upgrade-*.cmd: 装的是 wfcj-dsh-job-board-<旧版>.tgz，目录里最新是 wfcj-dsh-job-board-2.10.3.tgz（确认是否故意）`；L367 `check-deploy-defaults: PASSED — share: PASS`。
  9. `check-release-audit --strict`：L368 `[PASS] check-release-audit (--strict): docs/audit-2.10.4/ 留档、counterproof=PASS、D 矩阵校验通过`。
  10. `npm test`：L373–1535 用例；L667 CU-01、L668 CU-02、L669 CU-03、L670 `✔ CU-04: 真实无头浏览器 1366x768 布局回归（Enter/Space 打开、无压扁无内部滚动、标题与操作按钮全在可视区内） (7042.8818ms)`，即 CU-04 在完整测试套件中真实 PASS。总计 L1536–1543：**tests 1088 / suites 0 / pass 1085 / fail 0 / cancelled 0 / skipped 3 / todo 0 / duration_ms 57213.0266**。3 个 skipped 逐条为 L794 `真机：用真 pwsh 跑一个脚本（有 pwsh 才跑）`（注释 `# heavy：DSH_HEAVY_EXEC_TESTS=1 才跑（smoke 串行）`）、L813 `killTree：真实 Windows 超时杀掉整棵进程树（F-01 集成）`（同 heavy 条件）、L834 `pickLatestTarball：拒绝符号链接，且错误不回显绝对路径`（注释 `当前账户不能创建文件符号链接`）。三者均非 CU-04 用例，且未通过设置环境变量绕过/强行改为通过；skipped 如实计 3，不计 pass。
  11. 后置 `pack-check --require-rules`：L1544 `pack-check: PASS — @wfcj/dsh-job-board@2.10.4，73 文件 / 1573145 B（unpacked 3019178 B），解包全文本扫描 0 命中（含内置凭证规则）`，确认真实执行。
- 全 stdout 检索无 `FAIL`/`not ok`/`✖` 失败标记（仅测试名称字符串含 `FAIL` 的说明文字与通过用例名）；stderr 仅上述 1 行 278 B 安装完整性告警。命令 exit 0。

## 4. 第二步：完整 `npm run prepublishOnly`

- 同上独立全新 pwsh 进程 + 同一清除/注入环境（`verify\prepublishOnly.meta.json`：clearedSkipVarsAbsent=true、internalIdentifiersSet=true、length=665 不记录内容、shareDirSet=true、TEMP/TMP=<TEST_TEMP_ROOT>、cwd=仓库、Node v24.22.2/npm 11.19.1）。
- 实际命令：`cmd.exe /d /s /c "npm run prepublishOnly"`；开始 2026-12-24T23:26:53.3362164+08:00，结束 23:30:18.1053218+08:00，durationMs **204765.9**，**exit code 0**。
- 原始日志：`verify\prepublishOnly.stdout.log` **194479 B**，1795 行，sha256 `60c84bad403911f6f2e5c198b0d13ca08af9808b1a80fd5170a0d15555de728b`；`verify\prepublishOnly.stderr.log` **278 B**，sha256 `f5ec8e868b83733a7950dcc3b15fbeccdc624449d26bfc12f3299473c96752fe`。元数据 `verify\prepublishOnly.meta.json`。
- 顶层与嵌套链真实执行结果（脚本链由 `&&` 串联，全部 exit 0）：
  1. 顶层 `check-identifiers --require-rules`：L5 同为 PASS，扫描 1012 tracked 文本，0 命中（规则 28）。
  2. 顶层 `check-text --require-git`：L6 扫描 956 文件；L8 WARN（487）；前 200 条后 L209 `… 其余 287 条省略`；L211 `check-text PASSED（487 warning(s)）`。
  3. 顶层 `check-release-audit --strict`：L212 `[PASS] check-release-audit (--strict): docs/audit-2.10.4/ 留档、counterproof=PASS、D 矩阵校验通过`。
  4. 嵌套 `npm run gate`：L214 起实际执行（`> @wfcj/dsh-job-board@2.10.4 gate` 及完整脚本链）。L217 check-identifiers PASS（1012/0/28）；L218 check-text 956 文件，L423 PASSED（487 warning(s)）；L424 plugcheck `PASS name=@wfcj/dsh-job-board tools=18 routes=38`；L426 check-ui `checked=8 post=2 violations=0 allowed=0`；L436 invariants `8 项` 全通过；L448 maintenance `10/10` 全通过；L563 client-render-smoke `114/114`；L579 check-deploy `PASSED — share: PASS`（其前 L564–578 共 15 WARN prep-upgrade）；L580 release-audit strict PASS；CU-01..03 L879–881，L882 `✔ CU-04 ... (8639.4549ms)`；L1748–1755 **tests 1088 / pass 1085 / fail 0 / cancelled 0 / skipped 3 / todo 0 / duration_ms 57588.4907**；L1756 嵌套 gate 后置 `pack-check: PASS — ... 73 文件 / 1573145 B（unpacked 3019178 B），解包全文本扫描 0 命中（含内置凭证规则）`。嵌套 gate exit 0（否则 `&&` 不会继续后续 deploy/smoke，最终 exit 0）。
  5. 顶层 `check-deploy-defaults --require-share`：在嵌套 gate 后实际执行；L1757–1771 共 **15** 条 `WARN prep-upgrade-*.cmd`（同旧包提示）；L1772 `check-deploy-defaults: PASSED — share: PASS`。share 校验真实 PASS。
  6. 顶层 `npm run smoke`：L1774–1775 实际执行 `node scripts/smoke-all.mjs`；L1777–1792 共 16 个 smoke 全 `PASS`：acceptance 4.9s、board-server-smoke 10.3s、check-text-smoke 1.4s、config-persist-smoke 0.3s、dispatch-recovery-smoke 8.2s、exec-heavy-smoke 7.3s、model-pick-smoke 47.7s、reload-smoke 0.3s、rescue-lifecycle-smoke 30.7s、shell-guard-smoke 1.6s、solo-board-smoke 0.9s、solo-bootstrap-smoke 4.1s、state-file-smoke 1.1s、ui-guard-smoke 2.8s、update-check-smoke 1.6s、worker-merge-smoke 2.5s；L1794 `smoke-all: 16/16 passed`，0 fail / 0 skip。
  7. 顶层后置 `pack-check --require-rules`：L1795 `pack-check: PASS — @wfcj/dsh-job-board@2.10.4，73 文件 / 1573145 B（unpacked 3019178 B），解包全文本扫描 0 命中（含内置凭证规则）`，真实执行且 PASS。
- stderr 仅 1 行 278 B 的旧 install-manifest 告警（来自嵌套 gate 的 plugcheck 加载 lib/index.js，同一旧 ignored 清单）；无 npm error/ERR!/FAIL/✖/not ok 失败标记；全链 exit 0。未设任何跳过/waiver 变量。

### 警告 / 跳过 / 失败汇总（全量保留，不把 WARN/SKIP 计作 PASS）

- check-text：gate 与 prepublishOnly 各 487 条 WARN（实际列出前 200 + 省略 287），均 PASSED 且 exit 0。
- check-deploy-defaults share：gate 内 15 条 prep-upgrade WARN；prepublishOnly 顶层 `--require-share` 再来 15 条，共 30 条观测（两个独立执行窗口各 15）；share 均 PASS。
- install-manifest 告警：gate stderr 1 行（278 B）；prepublishOnly stderr 1 行（278 B，来源嵌套 gate plugcheck）。npm test 的 stdout 内还有多次相同告警由子测试进程打印，属测试输出内容，不改变 pass 计数。
- 失败：两次单测 fail 0；gate npm test fail 0；prepublishOnly 嵌套 gate fail 0；smoke fail 0。
- 跳过：gate npm test skipped 3；prepublishOnly 嵌套 npm test skipped 3（同一组 heavy/symlink 环境用例，非 CU-04）；单文件测试 skipped 0；smoke 0。未提供任何 waiver 文件或跳过开关。

## 5. 证据清单与限制

- 证据目录内全部文件（原始 stdout/stderr、sidecar 日志、元数据、快照、驱动/监测脚本、补丁副本、本报告）的字节数与 SHA-256 见 `verify\evidence-manifest.json`；该清单自身哈希见同目录 `verify\evidence-manifest.sha256`，并在交付回执给出。本报告 sha256 见交付回执（写入后计算，报告中无法自引用）。
- 无凭据/规则内容写入日志或报告：未打印 `DSH_INTERNAL_IDENTIFIERS`，meta 只记长度 665；未记录任何 token/密钥原文。
- 限制：① 单文件两次运行的 stdout 字节差 1 B（628/629）仅因 node:test 各用例耗时数字位数不同，通过计数完全一致；② sidecar 约 80 ms 名义间隔但实测 CIM 查询自身约 0.24 s，记录的是抽样下界，不能声称每个瞬时 msedge 子进程都被捕获；③ <TEST_TEMP_ROOT> 与 Local Temp 的目录残留为运行前/后边界快照 + <TEST_TEMP_ROOT> profile 目录的 sidecar 存活/消失证据，未对 Local Temp 做连续轮询（测试用 `os.tmpdir()` 由 TEMP/TMP=<TEST_TEMP_ROOT> 指向 <TEST_TEMP_ROOT>）；④ node:test 不暴露断言级埋点，断言执行证据基于只读代码核对 + 实际浏览器/CDP/耗时/退出码与无 skip 计数；⑤ 本次仅本地验证，未执行 commit/push/tag/npm publish/共享盘分发，不构成发布授权。
