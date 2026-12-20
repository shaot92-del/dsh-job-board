# v2.10.3 F-02 证据根卫生整改独立复核报告

- 复核角色：`sec-hygiene-final`（独立冷启动、只读复核；仅写入本报告文件）
- 复核日期：2026-12-20（Asia/Shanghai；UTC 2026-12-20 07:28–07:32 为独立实跑窗口）
- 候选工作树：`<REPO>`，分支 `release/v2.10.3-consolidated`，HEAD `20fd614d7c1748f43276b63b7a616bdfce803912`（父提交 `e42dac9dd2a8933ca7c30b1a94306a0955715f02`）
- 证据根：`<EVIDENCE_ROOT>`
- 逻辑别名：`<REPO>`＝候选工作树；`<EVIDENCE_ROOT>`＝被复核证据根；`<REVIEWER_TEMP>`＝本次复核在证据根与候选工作树之外创建的临时目录（复核结束已清理）；`<SHARE_ROOT>`、`<WINDOWS_TEMP>`、`<FINAL_WORKTREE>`、`<LOCAL_TEMP>`、`<USER_PROFILE>`、`<PYTHON312>`、`<SHARE_DIR>`、`<FINAL_SIGNOFF_LOG_DIR>` 为证据中的占位符或逻辑别名。
- 独立性声明：本报告基于对候选工作树、证据根与提交产物的直接读取、独立复跑与原文上下文核对，不采信 release-hygiene 的自述计数或结论作为通过依据。

## 1. 结论

- **复核结论：FAIL**
- **F-02: OPEN**（P1 未闭环，不得豁免）
- **356 条残余 allowlist：接受**（仅作为对当前 37 条规则 356 条命中的“合成夹具 / GitHub 托管 runner 路径 / 文档示例用户名”解释清单；不是 waiver，不构成规则放宽，也不改变 F-02 仍为 OPEN）。
- **INT2-01 签收台账整改：通过**（核验项见 §6）；**HEAD 仅 docs 改动：通过**；**final2 NO_GO 历史未被改绿：通过**。
- **阻断项（唯一，但属 P1 本级）**：6 个报改文件之一的 `integration/release-manager-final/scripts/final-marker-rescan-supplement.py:17` 仍以十进制字符码元组**可逆地嵌入真实本机账户目录名**（5 位数字；本报告不转录该值），且同文件 `:16` 注释明确写出“以字符码拼装敏感模式，使扫描器本身不嵌入原始本机标识”。这是真实本机标识的编码留存，不属于合成夹具、托管 runner 或文档示例；它绕过了 37 条规则的 `audit-user-account-digits` 字面匹配，因此在 356 条 allowlist 与“0 命中”里都看不到。提交的 `redaction-manifest.json` 与 `report.md` 对该文件只声明“删除正则中的真实工作区名选项（1 处）/ 其它模式保持原样”，未披露 `:17` 的编码账户标识；`report.md` 第 8 行“真实本机账户……已从当前证据根文本中去除”的表述在可逆编码层面不成立。
- 次要同源问题：同文件 `:21` 的盘符根正则仍以 Unicode 转义形式保留目录名备选项（除公开仓库名外，是否属于真实共享盘/临时根目录名未独立核实）；建议连同 `:17` 一并改为运行时派生。
- 整改建议（一行即可修复）：`:17` 改为运行时取得账户名（如 `Path.home().name` / `os.environ`），不要把真实账户名以任何编码写入证据文件；`:21` 的敏感根备选项同样运行时派生。修复后更新 `redaction-manifest.json` / `report.md` 的披露，重新扫描并做一次针对编码/混淆形态的复核，再判 F-02 是否闭环。本报告不代替 release-manager / tester 的其他门禁结论。

## 2. 复核范围与命令

范围：`<EVIDENCE_ROOT>` 当前全部文件（含隐藏文件、新增整改产物与历史保留产物）；`<REPO>` 的 HEAD、与父提交 `e42dac9` 的差异及 `docs/audit-2.10.3` 台账；提交的整改产物与扫描器同款 37 条规则复跑；指定 6 个改动文件与 canonical 副本；r9-03 probe 实跑；final2 归档哈希核对。证据根外临时输出仅写到 `<REVIEWER_TEMP>`。

| 编号 | 命令（逻辑别名） | exit code | 结果摘要 |
| --- | --- | --- | --- |
| C1 | `git -C <REPO> rev-parse HEAD`；`git -C <REPO> status --porcelain=v1`；`git -C <REPO> diff --name-only e42dac9..HEAD -- . ':(exclude)docs/audit-2.10.3'`；`git -C <REPO> show --stat --format=fuller HEAD` | 0 | HEAD `20fd614…`；复核前工作树干净；非 docs 改动为空；HEAD 仅 6 个 `docs/audit-2.10.3/**` 文件，234 insertions / 65 deletions |
| C2 | `Get-ChildItem -LiteralPath <EVIDENCE_ROOT> -Recurse -Force -File \| Measure-Object` | 0 | 当前证据根 1,451 个文件 |
| C3 | `node <EVIDENCE_ROOT>/integration/internal-audit-v2-final-ef7fbc5/evidence/tools/scan-evidence.mjs <REPO> <EVIDENCE_ROOT> <REVIEWER_TEMP>/scan-independent.json full` | 0（`SCAN_EXIT=0`，stderr 0 字节） | totalFiles=1451，scannedTextFiles=1416，binarySkipped=35，errors=0，hitCount=356，9 文件，37 条规则 |
| C4 | 独立 Node 比对脚本（`<REVIEWER_TEMP>` 内，只读加载 `scan-final.json`、`residual-allowlist.json`、`scan-independent.json`） | 0 | 提交扫描的 `hits` 与独立实跑 `hits` 的 `(file,line,rule,len,fp)` 多重集完全相等（356＝356）；allowlist 356 条与独立命中逐条一一对应（缺 0、类别不符 0）；9 个命中文件及条数一致 |
| C5 | `Get-FileHash -Algorithm SHA256` 核对 6 个改动文件、canonical prep 脚本、`SHA256SUMS.txt` 5 项、旧 manifest `inputs[3..9]`、r3 `SHA256SUMS.txt` | 0 | 5 项新产物哈希全部匹配；6 个改动文件当前值＝`redaction-manifest.json` 的 after 值；canonical prep 与备份 prep 哈希/字节数相同；旧 manifest 7 个输入与 r3 5 项均匹配 |
| C6 | 遍历 `<EVIDENCE_ROOT>` 全部文件算 SHA-256，与 6 个改动文件的 before 哈希比对 | 0 | 0 个文件命中任一 before 哈希（旧原件未以原字节残留） |
| C7 | `<PYTHON312>` `ast.parse` 检查 2 个改动 Python 脚本；`node --check <EVIDENCE_ROOT>/integration/security-final/r9-03-shell-probe.mjs`；PowerShell Parser 检查两个 prep 脚本 | 0 | AST 均通过；`node --check` exit 0；PowerShell Parser 均 0 errors |
| C8 | 隔离夹具测试：在 `<REVIEWER_TEMP>` 构造合成日志并运行时派生路径后调用脱敏脚本逻辑（不触碰真实日志） | 0 | 替换占位符 `<FINAL_WORKTREE>:3`、`<LOCAL_TEMP>:1`、`<PYTHON312>:1`、`<SHARE_DIR>:1`、`<USER_PROFILE>:2`；替换后原始根形态残留 0；无关行保留；注入的一行合成残留被 `residual_hits` 记录（1 行，只记文件+行号）；合成夹具已删除 |
| C9 | `DSH_FINAL_WORKTREE=<REPO> node <EVIDENCE_ROOT>/integration/security-final/r9-03-shell-probe.mjs`；`node <probe> <REPO>`；`node <probe>` | 0；0；2 | env 模式 pass=7/7、junctionMode=ok；argv 模式 pass=7/7、junctionMode=ok；无参模式打印 usage 并 exit 2 |
| C10 | 独立 Node 脚本对比 `git show e42dac9:docs/audit-2.10.3/signoffs.json` 与 HEAD 工作文件结构；哈希核对 final2 归档；`JSON.parse` 校验 3 个改动 JSON | 0 | 见 §6；JSON 均可解析 |

说明：C3 所在的那次 PowerShell 调用在扫描器已完成并输出全部结果后，尾部附加的一条只读 `Get-FileHash` 因路径写错使该 shell 最终返回 1；扫描器自身 `SCAN_EXIT=0`、stderr 0 字节、结果文件有效，随后用修正后的只读命令完成了 6 个改动文件与 canonical 副本的哈希核对（C5）。提交产物 `SHA256SUMS.txt`、扫描规则文件均未被本次复核修改；候选工作树复核前干净，规则未被放宽（28 条仓库规则 + 9 条自定义规则原样加载）。

## 3. 扫描统计

扫描器：`<EVIDENCE_ROOT>/integration/internal-audit-v2-final-ef7fbc5/evidence/tools/scan-evidence.mjs`（SHA-256 `5f4e0632d621d25aad92283748c9af5d3a235f548dd5cfce253e142d9174f1ef`），规则版本 **`audit-independent/2`**，共 **37 条规则**（仓库内置 `internal-identifiers` 28 条＋自定义 9 条）。复核未修改、未放宽任何规则，未向扫描器添加忽略项。

| 字段 | 提交的 `scan-final.json` | 独立实跑（最终） |
| --- | --- | --- |
| 证据路径 | `<EVIDENCE_ROOT>/integration/hygiene-remediation-20261220/scan-final.json` | `<REVIEWER_TEMP>/scan-independent.json`（证据根外临时输出，复核后清理，可由 C3 复现） |
| 扫描时间戳（UTC） | 2026-12-20T07:27:12.801Z | 2026-12-20T07:32:03Z（另一次 07:28:27.596Z 结果一致） |
| 扫描根 | `<EVIDENCE_ROOT>` | `<EVIDENCE_ROOT>` |
| totalFiles | 1,449 | 1,451 |
| scannedTextFiles | 1,414 | 1,416 |
| scannedBytes | 22,852,004 | 22,934,918 |
| binarySkipped | 35 | 35 |
| tooLargeSkipped / symlinksSkipped / errors | 0 / 0 / 0 | 0 / 0 / 0 |
| ruleCount | 37（repo 28 + custom 9） | 37（repo 28 + custom 9） |
| hitCount | 356 | 356 |
| distinctFilesWithHits | 9 | 9 |

- **1,449 与 1,451 的差异已对账**：`scan-final.json` 写盘时排除自身；07:27:12Z 之后才写出的 `scan-final.json` 与 `SHA256SUMS.txt` 共 2 个文件，加上 07:27:08Z 已存在的 `report.md` 与更早的 `redaction-manifest.json`、`residual-allowlist.json`、`SUPERSEDED.md`，正好由基线 1,445 增至 1,449、再增至当前 1,451；当前证据根新增 6 个文件（5 个整改产物 + r3/`SUPERSEDED.md`），6 个改动文件按原路径覆盖，无其他文件变动（文件 mtime 窗口 07:20:56Z–07:27:17Z）。
- **规则分布**（提交扫描与独立实跑一致）：`audit-drive-abs-any` 338；`audit-win-user-path` 12；`audit-unc-any` 6；其余 34 条规则（含全部 `secret-*`、`user-account`、`internal-ip`、`share-drive`、`user-path`、`legacy-*`、`audit-user-account-digits`、`audit-workspace-name`、`audit-email-any`、`audit-bearer-any`、`audit-sk-any` 等）均为 0。
- **提交扫描的 `hits` 字段**：`scan-final.json` 不含原始 `rules` 字符串数组，而以 37 个 base64 名称的 `ruleNamesBase64` 保存规则名（解码后与 37 条一致）；`hits`、统计与独立实跑多重集完全相等。此替代不改变命中判定。

### 3.1 命中文件（9 个）

| 文件（相对 `<EVIDENCE_ROOT>/`） | 命中数 |
| --- | ---: |
| `integration/ci-run-50592551848-20261220/run-50592551848-full.log` | 180 |
| `integration/release-manager-final/final-a4691a3/ci-run-50592551848-20261220/run-50592551848-full.log` | 160 |
| `integration/release-manager-final/final-6745e1d/logs/final-signoff-20261220/gate.log` | 2 |
| `integration/release-manager-final/final-6745e1d/logs/final-signoff-20261220/prepublishOnly.log` | 2 |
| `integration/release-manager-final/final-6745e1d/logs/gate.log` | 2 |
| `integration/release-manager-final/final-6745e1d/logs/prepublishOnly.log` | 2 |
| `integration/release-manager-final/final-a4691a3/backup-share-deploy-a4691a3/install-agent-worker.ps1` | 4 |
| `integration/release-manager-final/final-a4691a3/logs/prepublishOnly-full-a4691a3.log` | 2 |
| `integration/release-manager-final/final-a4691a3/logs/prepublishOnly-postcommit-5601094.log` | 2 |

### 3.2 356 条残余的 allowlist 判定

`residual-allowlist.json`（schema `hygiene-residual-allowlist/1`，`generated_at` 2026-12-20T07:24:48.346Z，`scan_hit_count` 356，`distinct_files` 9，`allowlist_entry_count` 356）每条只含 `file,line,rule,len,fp,category`，不含命中原文。独立比对结论：**356 条与当前实跑命中一一对应（0 缺失、0 多余、类别 0 不符）**。我另行从原文件抽取实际命中串（29 个不同字面量）并逐类核对行上下文，判定如下（不在报告中转录具体路径字面量）：

| allowlist 类别 | 条数 | 独立上下文核对结论 | 复核判定 |
| --- | ---: | --- | --- |
| `github-hosted-runner-toolcache` | 282 | 两份 CI 全量日志中的 GitHub 托管 runner 工具缓存目录（`hostedtoolcache` 结构，Windows/Python 等工具链路径，出现于 CI 日志行） | 合成/托管 runner，接受 |
| `github-actions-workspace` | 26 | GitHub Actions 托管工作区路径（`D:\a\<repo>\<repo>` 形态，CI 日志） | 合成/托管 runner，接受 |
| `github-hosted-runner-ephemeral-home` | 20 | GitHub 托管 runner 临时用户目录（`runneradmin` / `RUNNER~1` 形态，CI 日志） | 合成/托管 runner，接受 |
| `github-actions-run-temp` | 4 | GitHub Actions 临时目录（`D:\a\_temp\<guid>` 形态） | 合成/托管 runner，接受 |
| `unit-test-rejected-drive-segment-fixture` | 14 | 单测“拒绝中段盘符条目”用例的合成输入字符串（CI 日志 8 条＋6 份日志各 1 条），位于测试输出的通过/拒绝断言上下文 | 合成测试夹具，接受 |
| `unit-test-rejected-unc-fixture` | 6 | 单测“拒绝 UNC 段条目”用例的合成输入字符串（`\\server\share` 通用示例，6 份日志各 1 条），位于测试断言上下文 | 合成测试夹具，接受 |
| `synthetic-doc-example-user-you` | 4 | `integration/release-manager-final/final-a4691a3/backup-share-deploy-a4691a3/install-agent-worker.ps1` 第 14–18 行用法注释中的示例用户名 `you`（桌面 profile 目录与 Documents 示例路径） | 文档示例，接受 |
| **合计** | **356** | 全部为 CI 托管 runner 路径（332）、合成单测夹具（20）、文档示例用户名（4）；**未发现**真实凭据、真实本机账户目录、真实内网 IP/主机名、真实共享盘字面量或可识别个人数据 | **接受为残余说明清单** |

限定：上述“接受”仅针对这 356 条字面命中的性质与归属，不等于对证据根全部内容的“零风险/全清”结论；扫描器的 37 条字面规则无法发现编码或混淆后的标识（本次阻断项即为一例，见 §4.1 与 §7）。

## 4. 逐文件整改核验

6 个改动文件均位于 `<EVIDENCE_ROOT>/integration/` 下；当前哈希与 `redaction-manifest.json` 的 after 值逐一相符，修改时间集中在 2026-12-20T07:20:56Z–07:21:11Z。综合 `integration/hygiene-remediation-20261220/SHA256SUMS.txt` 的 5 项（report.md、scan-final.json、residual-allowlist.json、redaction-manifest.json、SHA256SUMS.txt 自身除外）全部匹配。

| # | 文件（相对 `<EVIDENCE_ROOT>/`） | 字节 前→后 | 当前 SHA-256 | 核验结果 |
| --- | --- | --- | --- | --- |
| 1 | `integration/release-manager-final/scripts/sanitize-final-signoff-logs-20261220.py` | 3045→4023 | `2c3245106d28c0353368ccab3b833cda2d93abfc49553d45af1d80eae72eeeb0` | **通过** |
| 2 | `integration/release-manager-final/final-6745e1d/logs/final-signoff-20261220/sanitize-report.json` | 3698→4057 | `5fde18c46147cc332571ebdd010dc3f47686e22ca1c012d063fd75093c0aad62` | **通过（附轻微观察）** |
| 3 | `integration/release-manager-final/backup-share-6745e1d/prep-upgrade-2103.ps1` | 4739→4685 | `f5619f846da1ca9f9cc7fa6b2f3188e0a65353d8aaf87366c6bd7b0dc20d9d1d` | **通过** |
| 4 | `integration/security-final/r9-03-shell-probe.mjs` | 3647→3773 | `74fbd158ad3ffa31ecb5e0b01e3f1d28cd5d2733b4102b09163d0e310305c720` | **通过**（实跑见 §5） |
| 5 | `integration/release-manager-final/scripts/final-marker-rescan-supplement.py` | 3328→3319 | `380b393210071cc0399b2ae7a184000639795e1ab254e17fee57f243d4393907` | **不通过（阻断，F-02 仍 OPEN）** |
| 6 | `integration/security-final/r9-02-deploy-probe.log` | 6858→6862 | `596f572d7d6914e0a4a6d0dcde0c67e8da6956ce585bf550c165ed06c85f8d98` | **通过** |

### 4.1 阻断项详情：`final-marker-rescan-supplement.py`

- 已做到的部分：第 21 行盘符根正则删除了真实工作区名备选项；文件可被 Python 3.12 AST 正常解析；当前 37 条规则扫描对该文件 0 命中。
- **未做到的部分**：第 16 行注释写道 `Sensitive patterns are assembled from char codes so the scanner itself does not embed raw local identifiers.`；紧随其后第 17 行（脱敏样例，真实字符码不转录）：`acct = "".join(chr(c) for c in (<redacted: 5 个十进制字符码>))  # local account id`。该元组解码后即真实本机 Windows 账户目录名的 5 位数字，直接暴露本机用户目录标识（`<USER_PROFILE>` 的末段）；这属于“真实本机标识”，不是合成夹具，也不是不可识别个人数据。`chr()` 编码是简单可逆变换，任何读取证据文件的人都能还原。后文 `acct` 还被拼入 `drive_root_path` 正则与 `acct_hash` 计算，说明它承载的是真实本机值而非示例。
- 提交报告与 redaction-manifest 对该文件的描述仅覆盖“删除正则中的真实工作区名选项（1 处）”“其它模式保持原样”“no machine-specific literals”，未披露 `:17` 的编码账户值；`report.md` 顶部“真实本机账户……已从当前证据根文本中去除”的断言因此不成立（至少对编码形态不成立）。该文件也不在 356 条 allowlist 中（因为扫描器看不到编码后的值）。
- 同源次要问题：`:21` 的盘符根正则 `[A-Za-z]:[\\/]+(?:rmtmp|dsh-job-board|\u4e91\u76d8)` 仍以 Unicode 转义保留目录名备选项。其中 `dsh-job-board` 为公开仓库名；另两个备选项是否对应真实环境目录名，本次未独立核实，但从整改彻底性看不应当在证据脚本中以转义形式保留。
- 结论：F-02 的事实基础（真实本机标识从证据根消除）尚未达成，且 P1 不可豁免，故 **F-02: OPEN、复核 FAIL**。修复只需将 `:17` 改为运行时派生（例如取 `Path.home().name` 或环境变量，并保留长度/空值守卫），`:21` 同步处理，更新 manifest/报告后重扫并复核。

### 4.2 其余文件核验要点

1. **脱敏脚本 `sanitize-final-signoff-logs-20261220.py`（通过）**：源码只在运行期构造替换值与残留模式——`Path.home()`→`<USER_PROFILE>`、`tempfile.gettempdir()`→`<LOCAL_TEMP>`、`DSH_FINAL_WORKTREE`→`<FINAL_WORKTREE>`、`sys.prefix`→`<PYTHON312>`、`DSH_SHARE_DIR`→`<SHARE_DIR>`；`path_variants` 生成原始/正斜杠/双反斜杠/JSON 转义形态并按最长优先替换；报告输出目录为固定占位符 `<FINAL_SIGNOFF_LOG_DIR>`；报告中的替换键全为占位符；残留检测模式在运行期由各根路径、`Path.home().name`、工作树 basename（长度 ≥8）拼装。源码未发现真实本机路径、共享盘字面量、账户名或凭据；AST 通过；隔离夹具（C8）exit 0，仅占位符替换，未改真实日志。**未对 canonical 日志重跑该脚本**（与提交报告一致；重跑会改写日志且无必要）。
2. **sidecar 报告 `sanitize-report.json`（通过，附观察）**：`replacement` 键全部为 `<FINAL_WORKTREE>`（每个日志 1）与 `<LOCAL_TEMP>`（每个日志 5），目录为 `<FINAL_SIGNOFF_LOG_DIR>`，`residual_hits=[]`，无真实路径。其记录的 `gate.log` 144628→144466 字节 / SHA-256 `ddfb88e0…b42765`、`prepublishOnly.log` 170077→169915 字节 / SHA-256 `4adea94f…f39d5` 与当前文件一致。观察：当前日志中占位符总出现次数多于该次报告的替换计数——`gate.log` 有 `<FINAL_WORKTREE>` 6 处、`<LOCAL_TEMP>` 8 处，`prepublishOnly.log` 有 7 处、8 处（因前序轮次写入的占位符被保留）。这不影响“无真实路径残留”的事实，但该 sidecar 的计数不应被解读为最终文件中占位符的总数（详见 §7 R3）。
3. **备份 prep 脚本（通过）**：与 canonical `integration/release-manager-final/final-6745e1d/release/prep-upgrade-2103.ps1` **字节数（4685）与 SHA-256（`f5619f84…d9d1d`）完全一致**；第 11、13、16 行共享盘根为 `<SHARE_ROOT>`，保留 `Z:` 映射盘回退（非个人目录字面量）；其余日志路径用 `$env:TEMP`、`$env:COMPUTERNAME`、`$env:USERPROFILE` 运行时取得；PowerShell Parser 0 errors。未在真实共享盘上执行该脚本。旧根 manifest `share.files[3]` 与 `share-sync-record.json` 仍保留该备份的旧哈希/旧字节数（见 §7 R2，非敏感泄漏但属台账过期）。
4. **r9-03 shell probe（通过）**：第 6 行 `const repo = process.env.DSH_FINAL_WORKTREE || process.argv[2];`，缺失时打印用法并 exit 2；脚本内无真实路径字面量；`node --check` exit 0；实跑结果见 §5。
5. **r9-02 部署 probe 日志（通过）**：第 90 行由系统临时目录绝对路径改为 `<WINDOWS_TEMP>/jb-read-881f0270`，拒绝访问的报错措辞保留；当前扫描该文件 0 命中。未重跑 r9-02 部署 probe。
6. **旧原件备份核查**：对证据根全部 1,451 个文件计算哈希，**没有任何文件**的 SHA-256 等于 6 个改动文件的 before 值（见 `redaction-manifest.json`：`452191af…`、`65b9794f…`、`d83e97ec…`、`64f876aa…`、`2796b87d…`、`ddf47573…`），因此证据根内未发现旧原件或旧字节副本残留。名称含 before/backup 的 4 个文件（`audit-v2/evidence/preflight/worktree-before.sha256`、`hygiene/scan-evidence-before.json`、`integration/d1-host/cordis.patch.before-d1.REMOVED.md`、`integration/tester-r2/01-status-before.txt`）为既有历史产物，均非本次 6 个原件。提交材料称编辑前副本只放在外部临时目录并在验证后删除；证据根之外是否仍有残留不在本次可核验范围（见 §7 R4）。

## 5. r9-03 实跑结果

对象：`<EVIDENCE_ROOT>/integration/security-final/r9-03-shell-probe.mjs`（动态导入 `<REPO>/lib/shell.js` 的 `registerShellTools`，在 OS 临时目录创建允许根/外根/文件联接点并清理）。实测：

| 模式 | 命令（逻辑别名） | exit code | 结果 |
| --- | --- | ---: | --- |
| 语法检查 | `node --check <probe>` | 0 | 通过 |
| 环境变量传参 | `DSH_FINAL_WORKTREE=<REPO> node <probe>` | 0 | `junctionMode=ok`，`pass=7 total=7` |
| argv 传参 | `node <probe> <REPO>` | 0 | `junctionMode=ok`，`pass=7 total=7` |
| 无参 | `node <probe>` | 2 | stderr：`usage: set DSH_FINAL_WORKTREE=<worktree> or pass <worktree> as argv[2]` |

env 模式 7 项逐项 `ok=true`：T1 允许根内真实读文件；T2 允许根内真实写新嵌套文件；T3 经联接点逃逸被拒；T4 指向允许根内的联接点被允许；T5 canonicalize 遇 EACCES 回退仍允许根内；T6 canonicalize 遇 EACCES 回退仍拒绝联接点外；T7 回退抛错被观察到（`throwCount=2`）。脚本在 OS 临时目录创建并在结束时清理工作目录，未写入证据根（复核前后证据根均为 1,451 个文件）。

限定：这是针对性安全探针，不等同于真实 DSH 进程/GUI 全链路、真实部署主机或 Windows 重启后的端到端验收；其退出码 0 仅证明本次在候选工作树上 7 项断言通过。

## 6. INT2-01 / 签收台账核验

对象：`<REPO>/docs/audit-2.10.3/signoffs.json`（HEAD `20fd614`），并与 `git show e42dac9:docs/audit-2.10.3/signoffs.json` 独立对比。

| 核验项 | HEAD 实际值 | 复核结论 |
| --- | --- | --- |
| `gate_assertion_waiver` | `status=SIGNED`，`approval_ref=USER-DEFER-2.10.3-FINAL-20261220`，`signed_at=2026-12-20T13:31:16+08:00`，`corrected_at=2026-12-20T15:20:00+08:00`；范围仅为接受 DEF-01..07 延期至 2.10.4，不是 waiver 批准；`waiver_allowed_this_release=false`，`waivers=[]`，台账中无任何 APPROVED waiver 记录，也无 `release-waiver.json` | 通过 |
| `real_gui_ux_a11y_acceptance` | `status=PENDING`，`approval_ref=null`，`signed_at=null`；保留 approver_role 与 limited walkthrough 记录（仅限已完成的有限走查，不构成完整 GUI/UX/a11y 验收） | 通过 |
| `release_irreversible_ops` | `status=PENDING`，`approval_ref=null`，`signed_at=null`，`approver_role=null` | 通过 |
| 其余 5 类签收 | `historical_credential_handling`、`behavior_compat_changes`、`deferred_risk_and_release_claims`、`architecture_debt_timeline`、`real_machine_d_evidence_acceptance` 均 `SIGNED`，保留既有批准引用/时间与限定语；AR-20261220-05 的 `approved_keys`、`still_pending_keys`、`deferral_acceptance_keys=[gate_assertion_waiver]`、`not_applicable_keys=[]` 已同步更新；AR-01..04、06 保留 | 通过 |
| 延期/新增台账 | DEF-01..07 为 `DEFERRED_APPROVED`（引用 `USER-DEFER-2.10.3-FINAL-20261220`，目标 2.10.4）；新增 HYG-01（P2 工具债：`check-hygiene.mjs`/`fix-hygiene.mjs`）为 `DEFERRED_APPROVED`，引用 `USER-2.10.4-HYGIENE-20261220`，明确“仅登记、未实现/未修复、不豁 P0/P1/P2、不改变 F-02 先按 37 条规则清理闭环的要求” | 通过（登记为延期，不计为已修复或 PASS） |
| final2 NO_GO 历史 | 父提交 `e42dac9` 的 `signoffs.json` 中 F-02 原为 `CLOSED_VERIFIED` 且无 `final2_internal_audit_input`、无 `int2_01_correction`；HEAD 已把 F-02 改为 `OPEN_REGRESSED`（P1），记录 final2 基线（1,445 文件 / 1,410 文本 / 424 命中 / 15 文件；67 命中/5 文件真实本机/工作区/共享盘字面量或匹配式；357 命中/10 文件合成夹具/占位符/托管 runner；credential_hits=0），新增 `final2_internal_audit_input`：final2 报告 20,905 B（SHA-256 `7c7c88df…a2972`）与 `internal-audit-result.json` 51,822 B（SHA-256 `c4e9fa44…b1fcd`）哈希与归档文件实测一致，JSON `verdict=NO_GO`；历史 `final_internal_audit_input`（`b12400b`，`BLOCKED`）与最早 `historical_audit_input`（`ef7fbc5`，`NO_GO`）保留 | 通过：未把 final2 NO_GO 改绿，反而纠正了 e42dac9 时代对 F-02 的误绿；`summary.md` 与 `security-evidence.md` 同步写明 F-02 OPEN_REGRESSED、r3 的 0 命中结论对当前证据根不再成立、未宣称闭环 |
| 台账内部一致性 | `int2_01_correction.changes` 与 `unchanged_invariants`（release_irreversible_ops 仍 PENDING/null、waivers=[]、waiver_allowed=false、既有用户引用/时间保留、F-02 仍 OPEN_REGRESSED 无豁免、不改证据根/包/CI/manifest）与实际字段一致；3 个改动 JSON 可解析 | 通过 |

与本次复核的衔接：HEAD 台账仍写“清理由 release-hygiene 进行中，待重扫与独立复核”，并保持 F-02 `OPEN_REGRESSED`；本报告结论为 **F-02: OPEN**，与该状态一致（不是把 F-02 改绿）。台账中 `HYG-01` 的登记不构成本次编码账户标识残留的免责依据——该残留属于 F-02 本体（真实本机标识），不是工具债。

### 6.1 HEAD 提交与证据根改动核验

- `git show --stat HEAD`：提交 `20fd614d7c1748f43276b63b7a616bdfce803912`，仅改动 `docs/audit-2.10.3/` 下 6 个文件：`counterproof/summary.json`（41+/9−）、`security-evidence.md`（26+/6−）、`signoffs.json`（133+/34−）、`skip-ledger.json`（21+/5−）、`skip-ledger.md`（2+/2−）、`summary.md`（11+/9−）；合计 234 insertions / 65 deletions；无 `lib/`、`test/`、`scripts/`、`tools/`、配置、包或证据根文件。复核开始时工作树干净。
- 证据根是候选工作树之外的独立目录，HEAD 提交不可能包含其改动；证据根的 6 个改动文件 mtime 为 07:20:56Z–07:21:11Z，新增产物 mtime 为 07:24:48Z–07:27:17Z，与 HEAD 提交相互独立。`skip-ledger.json` 中 3 条 SKIP 未被记为通过（`skip-ledger.md` 同步注明不豁免、不计 PASS）。
- 本报告是本次复核唯一写入的文件；写入后候选工作树应仅多出本报告这一未跟踪文件，未暂存、未提交、未执行任何 git commit/push/tag/Release/npm 或其他发布动作，也未修改任何源码、测试、规则或证据根文件（临时扫描输出位于 `<REVIEWER_TEMP>` 且已清理）。

## 7. 残余风险与未验证项

- **R1（阻断，F-02 OPEN）**：`integration/release-manager-final/scripts/final-marker-rescan-supplement.py:17` 可逆编码的真实本机账户目录名仍留在证据根，`:16` 注释自认该做法，`:21` 另有 Unicode 转义的目录名备选项；提交报告/manifest 未披露，37 条字面规则无法检出。修复前 F-02 不得判 CLOSED，356 条 allowlist 的“接受”不能覆盖它。此例同时暴露规则集对编码/混淆标识的检测盲区；台账已把通用卫生工具（HYG-01，P2）延至 2.10.4，但该延期不能豁免本残留。
- **R2（非阻断，台账/清单一致性）**：根 `integration/release-manager-final/evidence-manifest.json` 的 `share.files[3]` 仍记录备份 prep 脚本的旧值（4739 B / SHA-256 `d83e97ec…f14b`），与当前 4685 B / `f5619f84…d9d1d` 不一致；`final-a4691a3/release/share-sync-record.json` 保留历史 before/after（`d83e97ec…`→`9ce6c468…`，仅哈希与字节数、逻辑别名 `<SHARE_ROOT>/_tools/dsh-job-board`，无真实绝对共享盘字面量）。这些旧值不含真实路径明文，但属于过期记录；在 release-manager 重新签署或明确 supersede 前，不应引用旧 manifest 作为备份 prep 当前哈希的绑定。`inputs[3..9]`（r3 五件套、r1 卫生报告）与 r3 `SHA256SUMS.txt` 逐一匹配、未被篡改；r3 的 0 命中结论已被 `SUPERSEDED.md`、HEAD 文档与本报告否定，仅作历史。另：6 个改动文件中，sanitizer、sidecar report、probe、marker 脚本与 r9-02 日志在 `final-a4691a3` / security manifest 中未检索到哈希绑定（仅按路径引用）；只有 canonical prep 本来就在 manifest 中。
- **R3（非阻断，可追溯性）**：`sanitize-report.json` 的每个日志替换计数（`<FINAL_WORKTREE>` 1、`<LOCAL_TEMP>` 5）与最终日志中占位符实际出现次数（gate.log 6/8，prepublishOnly.log 7/8）不一致，原因是前序轮次写入的占位符被保留；建议在报告中注明该计数只代表最后一轮替换，避免被误读为总占位数。已核对当前两份日志中无原始绝对路径形态，字节数与哈希与 sidecar 记录相符。
- **R4（范围与未验证项）**：37 条规则扫描仅覆盖 `<EVIDENCE_ROOT>` 当前快照的 1,416 个可判定文本文件（22,934,918 B），**35 个二进制/容器扩展文件被跳过**（按设计不深扫内部），`tooLargeSkipped=0`、`symlinks=0`、`errors=0`；未扫描：git 历史、被忽略/未跟踪文件、候选源码自身全部文件（仅针对相关文件做静态与语法检查）、真实 profile 与凭据、真实共享盘/部署主机、外审工作副本、npm tarball 及归档成员内部、证据根之外的临时目录与其他磁盘位置；编辑前外部临时副本是否已删除无法从证据根确认（提交材料自述已删除）。`r9-03` 是定向探针而非完整 DSH 端到端测试；`r9-02` 部署 probe 与 prep 脚本未重跑；canonical 日志未再次脱敏。`audit-independent/2` 的“0 命中”仅代表已扫描文本中 37 条字面规则无匹配，**不能推出**不存在其他编码、加密、拆分或二进制内嵌的敏感内容；本报告不对全仓、零风险或零明文作结论。
- **R5（流程提醒）**：本报告只覆盖 F-02 证据根卫生闭环与 INT2-01 签收台账；整版发布授权还取决于其他门禁、人类签收及用户明确授权，不由本报告替代。

## 8. 证据六要素

| 要素 | 内容 |
| --- | --- |
| 对象范围（scope） | `<EVIDENCE_ROOT>` 当前全部文件（递归、含隐藏文件）的文本扫描与哈希核对；`<REPO>` HEAD `20fd614` 相对父 `e42dac9` 的差异、`docs/audit-2.10.3/signoffs.json` 等 6 个文档文件、`e42dac9` 版本对比；6 个改动整改文件与 canonical prep 副本的源码/哈希/语法检查；r9-03 probe 实跑；final2 归档哈希核对 |
| 文件数 / 提交数（file_count / commit_count） | 证据根 1,451 个文件（1,416 个文本文件被扫描，35 个二进制跳过，0 过大跳过，0 符号链接，0 错误）；提交扫描 1,449 个文件（写盘时排除自身，差额 2 为随后生成的 `scan-final.json` 与 `SHA256SUMS.txt`）；候选 HEAD 1 个提交（`20fd614`，父 `e42dac9`），仅 6 个 docs 文件 +234/−65，非 docs 改动 0；本次复核写入 1 个文件（本报告） |
| 规则版本（rules_version） | `audit-independent/2`，37 条规则（仓库 `internal-identifiers` 28 条＋audit 自定义 9 条）；扫描器文件 SHA-256 `5f4e0632d621d25aad92283748c9af5d3a235f548dd5cfce253e142d9174f1ef`；规则未修改、未放宽、未加忽略 |
| 排除项（exclusions） | 按扫描器设计跳过的 35 个二进制/归档类扩展文件（未解包）；未扫描 git 历史、忽略/未跟踪文件、真实 profile、真实共享盘/主机、外审副本、npm 包内部、证据根之外目录；`tooLargeSkipped=0`；`sanitize-final-signoff-logs-20261220.py` 仅做静态检查＋隔离合成夹具（未运行于真实日志）；`final-marker-rescan-supplement.py` 未运行（运行会写证据根）；`r9-02` 与 prep 脚本未执行 |
| 检查时间（checked_at） | 2026-12-20 15:28–15:35 Asia/Shanghai（UTC 07:28–07:35）；提交扫描 `scannedAt=2026-12-20T07:27:12.801Z`；独立实跑 `scannedAt=2026-12-20T07:32:03Z`（另一次 07:28:27.596Z 一致）；6 个改动文件 mtime 07:20:56Z–07:21:11Z |
| 证据文件路径（evidence_path） | 本报告：`<REPO>/docs/audit-2.10.3/hygiene-verification-final.md`；被复核产物：`<EVIDENCE_ROOT>/integration/hygiene-remediation-20261220/` 下 `report.md`、`scan-final.json`、`residual-allowlist.json`、`redaction-manifest.json`、`SHA256SUMS.txt`；`<EVIDENCE_ROOT>/integration/hygiene-remediation-r3/SUPERSEDED.md`；独立实跑输出：`<REVIEWER_TEMP>/scan-independent.json`（证据根外临时文件，复核后已清理，可按 C3 命令复现） |

## 9. 复核结论重述

- **FAIL**；**F-02: OPEN**；**356 条 allowlist：接受**（性质为合成夹具 / GitHub 托管 runner / 文档示例，非 waiver）。
- 除 `final-marker-rescan-supplement.py:17`（及 `:21` 的转义备选项）外，其余 5 个文件整改、canonical prep 字节一致、脱敏脚本运行时派生、旧原件无残留、r9-03 可运行（7/7，exit 0）、INT2-01 签收台账纠正、HEAD 仅 docs 改动、final2 NO_GO 历史保留，均经独立核验通过。
- 该 P1 残留不改变 356 条 allowlist 的性质判定，但阻断 F-02 闭环；待 release-hygiene 修复编码账户标识并更新披露后，重新执行 37 条规则扫描与编码形态复核，再由独立复核判定是否 CLOSED。
