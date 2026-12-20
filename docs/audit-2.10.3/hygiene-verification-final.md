# v2.10.3 F-02 证据根卫生整改独立复核报告（Round 2）

- 复核角色：`sec-hygiene-final`（独立冷启动、只读复核；本轮仅写入本报告文件）
- 复核日期：2026-12-20（Asia/Shanghai；Round-2 独立实跑窗口为 UTC 07:47–07:54）
- 候选工作树：`<REPO>`，分支 `release/v2.10.3-consolidated`，HEAD `20fd614d7c1748f43276b63b7a616bdfce803912`（父提交 `e42dac9dd2a8933ca7c30b1a94306a0955715f02`）
- 证据根：`<EVIDENCE_ROOT>`
- 逻辑别名：`<REPO>`＝候选工作树；`<EVIDENCE_ROOT>`＝被复核证据根；`<REVIEWER_TEMP>`＝本次复核在证据根与候选工作树之外创建的临时目录（复核结束已清理）；`<WORKTREE>`、`<WORKSPACE>`、`<SHARE_ROOT>`、`<USER_PROFILE>`、`<WINDOWS_TEMP>` 等为证据中的逻辑别名或占位符。本报告不转录真实账户名、真实工作区父目录名、真实主机名、共享目录名或任何凭据原文。
- 审计历史：Round-1 报告（结论 `FAIL` / `F-02: OPEN`）原字节保存于 `<REPO>/docs/audit-2.10.3/hygiene-verification-r1-FAIL.md`（33,951 B，SHA-256 `832815c26763c5d0d631b11b536938a76ad3e31835ca120066f3fe8c30c1aa5b`），与本轮开始时 `hygiene-verification-final.md` 的字节一致；本轮覆盖写入 `hygiene-verification-final.md` 作为 Round-2 结论。`r1-FAIL.md` 未被本轮改写。
- 独立性声明：本报告基于对候选工作树、证据根当前文件、脱敏后扫描器源码、r2 产物的直接读取、独立复跑、合成夹具试验与可逆编码排查，不采信 release-hygiene 自述计数或结论作为通过依据。

## 1. 结论（Round 2）

- **复核结论：`PASS_WITH_DEFERRED`**（仅指 F-02 证据根卫生整改专项闭环通过；不是整版发布批准，也不改变其他门禁或人类签收状态）。
- **F-02: `CLOSED`**（P1；Round-1 发现的唯一阻断项已由 release-hygiene 返工修复并经本轮独立验证；P1 未获任何豁免，也不以 waiver 换取闭环）。
- **356 条残余 allowlist：接受**，仅作为当前 37 条规则 356 条命中的“合成测试夹具 / GitHub 托管 runner 路径 / 文档示例用户名”解释清单；它不是规则放宽、不是 waiver，也不构成“全根零命中/零明文/零风险”声明。
- **Round-1 阻断项闭环**：`final-marker-rescan-supplement.py` 中可逆编码的本机账户目录名（十进制字符码元组）与 Unicode 转义目录名备选项已删除；三个仍含本机标识/混淆形态的辅助脚本均改为运行时派生。独立编码排查显示：账户、工作区父目录名、主机名、共享目录名、临时标记五类候选在 1,461 个当前文件中以直接、转义、HTML/percent、字符码/数值元组、相邻拼接、base64、hex 等形态均为 0 命中。两个扫描器在本机重跑仍为 37 条规则、356 条命中/9 文件，规则语义未被放宽；对合成夹具可正常检出全部 9 条自定义规则（含设置环境变量后的共享目录规则与账户/工作区规则）。
- **其余沿用结论**：Round-1 已核验通过的 sanitizer、sidecar 报告、canonical prep 脚本字节一致、r9-03/r9-02、INT2-01 签收台账纠正、HEAD 仅 docs 改动、final2 `NO_GO` 历史保留，本轮复核当前哈希与状态未变（r9-03 本轮重新实跑）。既存延期（DEF-01..07、F-06..08、INT-01..03、HYG-01）仍为已登记延期项，不计为已修复或 PASS；`real_gui_ux_a11y_acceptance` 与 `release_irreversible_ops` 仍为 `PENDING`。
- **非阻断观察**（见 §7）：签收台账仍将 F-02 记为 `OPEN_REGRESSED` 待更新，根 `evidence-manifest.json` 仍有旧引用；独立编码审查记录到 38 个历史文件中的 57 处公开候选工作树目录名出现（非个人标识）；两个旧扫描器字节已就地覆盖、无法做旧/新字节级 diff，行为等价性由 Round-1 基线、同根复跑一致与夹具验证支撑；提交的 r2 `scan-final.json` 把原始 `rules` 数组规范化为 `ruleNamesBase64`（解码逐项一致）；共享目录规则依赖 `DSH_SCAN_SHARE_ROOT` 运行时变量（未设置时该条不匹配，已披露；设置后全根重跑仍为 356 条，无额外命中）。

## 2. 复核范围与命令

范围：`<EVIDENCE_ROOT>` 当前全部文件（含隐藏文件、r2 新增产物与历史保留产物）；r2 三个重写脚本、两个通知、两份校验清单、旧目录 `SUPERSEDED.md` 与 r2 六件套；Round-1 六个整改文件的当前哈希与 r9-03 重跑；`<REPO>` HEAD、相对父提交 `e42dac9` 的差异与 `docs/audit-2.10.3/signoffs.json`/final2 历史绑定。所有扫描输出、夹具与比对脚本只写在 `<REVIEWER_TEMP>`，未写入证据根；候选工作树除本报告外无写入。

| 编号 | 命令（逻辑别名） | exit code | 结果摘要 |
| --- | --- | --- | --- |
| C1 | `git -C <REPO> rev-parse HEAD`；`git -C <REPO> status --porcelain=v1`；`git -C <REPO> diff --name-only e42dac9..HEAD`；`git -C <REPO> show --stat --oneline HEAD` | 0 | HEAD `20fd614…`；复核前工作树仅多出两份未跟踪审计报告；HEAD 仅 6 个 `docs/audit-2.10.3/**` 文档改动（+234/−65），非 docs 改动 0 |
| C2 | `Get-ChildItem -LiteralPath <EVIDENCE_ROOT> -Recurse -Force -File \| Measure-Object`；独立 Node 遍历统计 | 0 | 当前证据根 1,461 个文件；文本 1,426；文本字节 23,172,936；二进制扩展文件 35（53,514,997 B）；NUL 判定二进制 0 |
| C3 | `node <EVIDENCE_ROOT>/integration/internal-audit-v2-final-ef7fbc5/evidence/tools/scan-evidence.mjs <REPO> <EVIDENCE_ROOT> <REVIEWER_TEMP>/scan-ef7-r2.json full`（未设置 `DSH_SCAN_*`） | 0（stderr 0 字节） | `audit-independent/2`；37 规则；1,461 文件 / 1,426 文本 / 23,172,936 B / 35 二进制 / 0 errors；356 命中 / 9 文件；分布 338/12/6；`scannedAt=2026-12-20T07:48:29.597Z` |
| C4 | `node <EVIDENCE_ROOT>/integration/internal-audit-v2-final-438c8c1/evidence/tools/scan-evidence.mjs <REPO> <EVIDENCE_ROOT> <REVIEWER_TEMP>/scan-438-r2.json full`（未设置 `DSH_SCAN_*`） | 0（stderr 0 字节） | `audit-independent/1`；37 规则；同样 1,461/1,426/23,172,936/35/0；356 命中 / 9 文件；分布 338/12/6；`scannedAt=2026-12-20T07:48:30.961Z` |
| C5 | 独立 Node 比对：C3、C4、提交的 `hygiene-remediation-r2-20261220/scan-final.json`、r1/r2 allowlist 的 `(file,line,rule,len,fp)` 多重集与规则名 | 0 | 三份 356 条命中多重集一致；r2 allowlist 356 条逐项覆盖（缺 0/多 0/类别不符 0），且与 r1 allowlist 条目及类别完全一致；r2 `scan-final.json` 的 37 个 base64 规则名解码后与 C3 `rules` 数组完全相同；r1/r3 scan-final 解码规则名亦相同 |
| C6 | 仅对子进程设置 `DSH_SCAN_SHARE_ROOT`（值取运行时派生的真实共享目录名，不打印）重跑 C3、C4 全根扫描，输出到 `<REVIEWER_TEMP>/fx-out-*-fullroot-share-env.json` | 0；0 | 两者仍 1,461 文件 / 356 命中 / 9 文件；`audit-share-literal` 0 命中；`scannedAt` 分别为 2026-12-20T07:51:33.295Z、07:51:34.518Z |
| C7 | 合成夹具（`<REVIEWER_TEMP>/fixture-test.mjs`，仅临时目录内合成值，运行后清理）：两个扫描器分别在“显式 env 覆盖”与“不设 env”两种模式扫描含合成账户/工作区/共享目录/盘符/用户目录/UNC/邮箱/Bearer 形态/sk 形态的 fixture | 0（进程与脚本均 0；stderr 0 字节） | env 模式与默认模式各 13 命中（见 §4.1）；环境变量模式覆盖账户/工作区/共享目录全部命中，默认模式由 `os.userInfo()`/`os.homedir()` 与扫描根父目录名自动派生并命中；共享目录规则仅 env 模式命中；两个扫描器结果一致，exit 0 |
| C8 | 合成夹具（`<REVIEWER_TEMP>/marker-fixture-test.mjs`）：把 `final-marker-rescan-supplement.py` **当前字节原样复制**到临时目录树（SHA-256 相同），对合成日志用 `py -3` 运行，默认模式与 `DSH_SCAN_ACCOUNT`/`DSH_SCAN_HOSTNAME`/`DSH_SCAN_DRIVE_ROOTS` 覆盖模式各一次 | 0；0（stderr 0 字节） | 默认模式 `status=HITS_FOUND`、3 文件、1 文件命中、8 命中（account_id 2、user_profile_path 2、drive_root_path 1、hostname 1、sk_like 1、bearer_token 1）；覆盖模式 4 文件、1 文件命中、9 命中（account_id 1＝仅覆盖值、drive_root_path 3＝公开目录名＋2 个覆盖根、hostname 1＝仅覆盖值、user_profile_path 2、sk_like 1、bearer_token 1）。未在原路径执行 |
| C9 | 独立编码/隐藏标识审计（`<REVIEWER_TEMP>/encoding-audit-independent.mjs` → `encoding-audit-independent.json`）与候选分类脚本（`inspect-candidates.mjs`） | 0；0 | 见 §3.1：账户/工作区父目录/主机名/共享目录/临时标记各类直接与解码命中 0；57 处仅命中公开候选工作树目录名（38 文件）；r2 的 6 个良性候选逐条独立确认（4 base64 规则名元数据、1 SHA-256 摘要偶然形态、1 合成测试夹具） |
| C10 | `Get-FileHash` 核对 r2 六件套、`SHA256SUMS.txt`、ef7fbc5/438c8c1 两份 `SHA256SUMS.txt`、被改/新增脚本与通知；遍历全根比对旧字节哈希 | 0 | r2 目录 5/5 匹配（清单自身除外）；ef7fbc5 17/17 匹配；438c8c1 17/17 匹配；三个脚本当前哈希＝r2 清单 after 值；旧 ef7/438 扫描器、旧 ef7 `SHA256SUMS.txt`、r1 阶段 marker 旧字节的哈希均不等于当前根内任何文件；r1 五件套原文件哈希不变 |
| C11 | `node --check <probe>`；`DSH_FINAL_WORKTREE=<REPO> node <probe>`；`node <probe> <REPO>`；`node <probe>`（`<probe>`＝`<EVIDENCE_ROOT>/integration/security-final/r9-03-shell-probe.mjs`） | 0；0；0；2 | 语法通过；env 模式 `junctionMode=ok, pass=7/7`；argv 模式 `junctionMode=ok, pass=7/7`；无参打印 usage 并 exit 2（详见 §5） |
| C12 | `Get-FileHash` 核对 Round-1 六个文件与 canonical prep 的当前哈希；只读解析 `<REPO>/docs/audit-2.10.3/signoffs.json` | 0 | sanitizer、sidecar 报告、备份 prep＝canonical、r9-03、r9-02 当前哈希与 Round-1 通过时完全一致；marker 脚本当前哈希为 r2 after 值；`signoffs.json` 65,438 B，SHA-256 `7eff278fb3bd8a13615c0e46e50878b8fa8d4689f851cb64e6a784db56147018`；字段见 §6 |
| C13 | 写入后自检：字节级 UTF-8 严格解码、CR 字节计数、行尾空白检测、文件末尾换行；把本报告复制到 `<REVIEWER_TEMP>` 后用 C3 扫描器单文件扫描 | 0 | 见 §8 末行与最终答复；报告不含真实本机标识/凭据 |

说明：C3/C4/C6 的临时 JSON 输出位于 `<REVIEWER_TEMP>`，复核结束清理；提交的 r2 `scan-final.json` 是对外归档产物，本轮只读未改。Round-1 的命令记录保留在 `hygiene-verification-r1-FAIL.md`（本报告 §4.4、§6 摘录其已核验事实并重新核对当前哈希）。

## 3. 扫描统计

| 字段 | 提交的 r2 `scan-final.json` | 独立实跑 C3（ef7fbc5） | 独立实跑 C4（438c8c1） | C6（设置共享目录 env 后重跑） |
| --- | --- | --- | --- | --- |
| 证据路径 | `<EVIDENCE_ROOT>/integration/hygiene-remediation-r2-20261220/scan-final.json`（82,471 B，SHA-256 `37d7722835da78b0589c642d0fe7d2714e3c805ea03cbc9898e0d96e91b7f764`） | `<REVIEWER_TEMP>/scan-ef7-r2.json` | `<REVIEWER_TEMP>/scan-438-r2.json` | `<REVIEWER_TEMP>/fx-out-ef7-fullroot-share-env.json`、`fx-out-438-fullroot-share-env.json` |
| 扫描时间戳（UTC） | 2026-12-20T07:45:43.498Z | 2026-12-20T07:48:29.597Z | 2026-12-20T07:48:30.961Z | 2026-12-20T07:51:33.295Z / 07:51:34.518Z |
| 规则版本 / 条数 | `audit-independent/2`；37（仓库 28＋自定义 9） | `audit-independent/2`；37（28＋9） | `audit-independent/1`；37（28＋9） | 同左两列 |
| totalFiles | 1,461 | 1,461 | 1,461 | 1,461 / 1,461 |
| scannedTextFiles | 1,426 | 1,426 | 1,426 | 1,426 / 1,426 |
| scannedBytes | 23,172,936 | 23,172,936 | 23,172,936 | 23,172,936 / 23,172,936 |
| binarySkipped（字节） | 35（53,514,997） | 35（53,514,997） | 35（53,514,997） | 35 |
| tooLargeSkipped / symlinksSkipped / errors | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| hitCount / distinctFilesWithHits | 356 / 9 | 356 / 9 | 356 / 9 | 356 / 9（share 规则 0 命中） |
| byRule | `audit-drive-abs-any` 338；`audit-win-user-path` 12；`audit-unc-any` 6 | 同左 | 同左 | 同左 |
| hits 多重集与独立实跑一致 | 是（356 条 `(file,line,rule,len,fp)` 逐项相等） | 基准 | 是（与 C3 相等） | 是（与 C3 相等） |

- **规则版本/规则集**：37 条名称（顺序一致）：`secret-jwt`、`secret-authorization`、`secret-board-session-header`、`secret-aws-access-key`、`secret-aws-secret-key`、`secret-slack`、`secret-gitlab-pat`、`secret-npm-token`、`secret-stripe-live-key`、`secret-url-userinfo`、`secret-generic-assignment-quoted`、`secret-generic-assignment-bare`、`secret-private-key-pem`、`secret-notion-token`、`secret-github-token`、`secret-github-fine-grained-pat`、`secret-sk-key`、一条形似 `sk-` 前缀的规则名标签（此处不转录完整字面量，避免报告自身形成形态命中）、`secret-google-aq`、`secret-mc4ca`、`ext-20`、`user-path`、`user-account`、`internal-ip`、`share-drive`、`legacy-diag-root`、`legacy-private-wildcard`、`legacy-machine-codenames`、`audit-win-user-path`、`audit-drive-abs-any`、`audit-share-literal`、`audit-user-account-digits`、`audit-workspace-name`、`audit-email-any`、`audit-unc-any`、`audit-bearer-any`、`audit-sk-any`。仓库侧 28 条规则由 `<REPO>/scripts/worker/internal-identifiers.mjs` 只读加载；本轮未改仓库规则、未放宽或添加忽略。两个内审扫描器各仅脱敏 3 条自定义规则的标识来源（账户、工作区、共享目录），其余逻辑与规则原样。
- **命中文件（9 个，与 Round-1 完全一致）**：`integration/ci-run-50592551848-20261220/run-50592551848-full.log` 180；`integration/release-manager-final/final-a4691a3/ci-run-50592551848-20261220/run-50592551848-full.log` 160；`integration/release-manager-final/final-6745e1d/logs/final-signoff-20261220/gate.log` 2；`.../final-signoff-20261220/prepublishOnly.log` 2；`integration/release-manager-final/final-6745e1d/logs/gate.log` 2；`.../final-6745e1d/logs/prepublishOnly.log` 2；`integration/release-manager-final/final-a4691a3/backup-share-deploy-a4691a3/install-agent-worker.ps1` 4；`.../final-a4691a3/logs/prepublishOnly-full-a4691a3.log` 2；`.../final-a4691a3/logs/prepublishOnly-postcommit-5601094.log` 2。r2 新增/更新的产物均未被 37 条规则命中。
- **提交扫描的规范化说明**：r2 `scan-final.json` 的统计与命中记录与独立实跑一致；其顶层无原始 `rules` 数组，而以 37 个 base64 名称的 `ruleNamesBase64` 保存规则名（解码逐项等于 C3 的 `rules`）。这是写入后的序列化规范化，未改变命中判定；r2 报告 §5 与 `encoding-audit.json` 已披露。本报告将其记为非阻断观察，不视为放宽规则。

### 3.1 独立可逆编码/隐藏标识审计（Round 2 新增）

工具：复核员自写的独立脚本（仅存于 `<REVIEWER_TEMP>`，未进入证据根），按运行时派生的候选做多形态排查；输出只含相对路径、行号、类别与计数，不含解码原文。候选：本机账户名、工作区父目录名、公开候选工作树目录名、主机名、共享目录名、临时目录标记。

| 形态 | 检查量 | 候选命中 | 判定 |
| --- | --- | ---: | --- |
| 直接字面（逐行大小写敏感匹配） | 1,461 文件 / 1,426 文本 / 23,172,936 B | 57（全部仅为公开候选工作树目录名，分布于 38 个历史文件） | 非敏感公开候选名，见下 |
| Unicode/十六进制转义解码 | 286 个转义串 | 0 | 通过 |
| HTML 数字实体 / percent 编码 | 0 / 0 | 0 | 无此类形态 |
| 字符码函数 / 十进制-十六进制元组解码 | 字符码调用位置 4 个；数值元组 3 个 | 0 | 人工核对均为 BOM 检查（`charCodeAt(0) === 0xfeff`）、说明文字或无关常量 |
| 相邻字符串拼接/空白连接 | 52 组 | 0 个本机标识候选；1 条凭据形态命中（合成夹具） | 见候选 6 |
| base64 / base64url 解码 | 173,291 个 token，其中 157 个可打印 | 4 条（均为规则名元数据） | 见候选 1–4 |
| 连续 hex / 带空格 hex 解码 | hex token 19,767 个 | 0（另有 r2 自报 1 条摘要偶然形态，复核员独立解码确认） | 见候选 5 |

- **账户名、工作区父目录名、主机名、共享目录名、临时目录标记**：五类候选在直接、转义、HTML/percent、字符码/数值元组、相邻拼接、base64、hex 全部形态中命中数均为 **0**。该结论仅针对上述派生候选与已检查形态，不等同于对任意未知秘密的证明。
- **57 处公开候选工作树目录名（非阻断，披露口径差异）**：独立审查以候选工作树目录名（即逻辑别名 `<WORKTREE>` 所代的公开候选目录名）为候选时，在 38 个历史文件（如 `final-a4691a3/evidence-manifest.json:73`、`final-a4691a3/final-report.md:5`、`final-6745e1d/scripts/make-final-manifest.py:13`、测试/安全日志、`tester-final*/验收报告*.md` 等）记录 57 处直接出现。逐处核对：无一处紧邻盘符根前缀（0）；均用于逻辑别名说明（如“隔离最终工作树目录名”）、`<WORKSPACE>\<WORKTREE>` 形式的已别名路径或测试/报告文本；真实工作区父目录名在全部 1,461 个文件中直接与编码命中均为 0；r2 新增产物中无此类出现。其属于公开的候选目录命名而非本机账户、个人目录或内网信息，且不在 37 条规则命中内（扫描器的 `audit-workspace-name` 针对运行时派生的实际工作区父目录名，实测 0 命中），**不阻断 F-02**。同时披露：release-hygiene 的 `encoding-audit.json` 报 `directHits=0`，其报告 §5 将“候选工作区 basename”列为候选；按本轮独立口径该类公开目录名有 57 处，二者的差异来自候选定义/计数口径，特此记录，避免把“0 直接命中”误读为“该公开目录名从未在证据中出现”。
- **r2 自报 6 个良性候选的独立复核（全部确认，不转录凭据原文）**：

| # | 位置（相对 `<EVIDENCE_ROOT>/`） | 形态与独立解码/读取结果 | 判定 |
| ---: | --- | --- | --- |
| 1 | `integration/hygiene-final/evidence-scan.json:8` | 1,108 字符 base64 → 829 B 的 JSON 规则名数组，含一条形似 `sk-` 前缀的规则名标签；无路径分隔符、无本机候选 | 规则名元数据，良性 |
| 2–4 | `integration/hygiene-remediation-20261220/scan-final.json:2725`、`.../hygiene-remediation-r2-20261220/scan-final.json:29`、`.../hygiene-remediation-r3/scan-final.json:29` | 32 字符 base64 → 22 B 规则名（即上表第 18 条规则的名称）；不是凭据 | 规则名元数据，良性 |
| 5 | `integration/hygiene-final/rewrite-manifest.json:1151` | `sha256Before` 的 64 位十六进制摘要；按 latin1 解读可打印字节偶然呈盘符样形态（概率性巧合），解码结果不含任何本机候选、非文本路径 | 摘要随机字节，良性 |
| 6 | `integration/tester-final/probes-h05-h10.mjs:149` | 两段字符串以 `+` 拼接出的合成假凭据（探针命名含 Tester 字样，属大小写/嵌套探针夹具）；非真实凭据或本机标识，未修改 | 合成测试夹具，良性 |

### 3.2 356 条残余 allowlist 独立判定

- r2 `residual-allowlist.json`：schema `hygiene-residual-allowlist/2`，`generated_at=2026-12-20T07:43:49.900Z`，`scan_file_count_at_check=1461`，`scan_text_files_at_check=1426`，`hit_count=356`，`distinct_files=9`，`allowlist_entry_count=356`；条目仅含 `file,line,rule,len,fp,category`，无命中原文。356 条与 C3/C4 实跑命中多重集逐项一致（r1 allowlist 亦一致）；r1/r2/r3 三份 allowlist 规则与类别分布相同。
- 分类与 Round-1 逐行上下文核对结论一致（本轮重新核验多重集与类别，原文抽样见 r1 报告 §3.2）：

| 类别 | 条数 | 性质 | 判定 |
| --- | ---: | --- | --- |
| `github-hosted-runner-toolcache` | 282 | GitHub 托管 runner 工具缓存路径（Windows/Python 工具链，CI 日志） | 接受 |
| `github-hosted-runner-ephemeral-home` | 20 | GitHub 托管 runner 临时用户目录（`runneradmin` / `RUNNER~1` 形态，CI 日志） | 接受 |
| `github-actions-workspace` | 26 | GitHub Actions 托管工作区路径（CI 日志） | 接受 |
| `github-actions-run-temp` | 4 | GitHub Actions 临时目录（`_temp` 下随机标识，CI 日志） | 接受 |
| `unit-test-rejected-drive-segment-fixture` | 14 | 单测“拒绝中段盘符条目”的合成输入，位于断言输出上下文 | 接受 |
| `unit-test-rejected-unc-fixture` | 6 | 单测“拒绝 UNC 段条目”的合成通用示例，位于断言输出上下文 | 接受 |
| `synthetic-doc-example-user-you` | 4 | `install-agent-worker.ps1` 用法注释中的示例用户名 `you` | 接受 |
| **合计** | **356** | CI 托管 runner 路径 332、合成单测夹具 20、文档示例用户名 4 | **接受为残余说明清单** |

- 独立结论：356 条中未发现真实凭据、真实本机账户目录、真实内网 IP/主机名、真实共享盘字面量或可识别个人数据；该“接受”仅针对这 356 条已知命中的性质，不代表对全部内容的零风险结论。

## 4. 逐文件整改核验

### 4.1 Round-2 重写的三个脚本

| 文件（相对 `<EVIDENCE_ROOT>/`） | 字节 前→后 | 改前 SHA-256 → 改后 SHA-256 | 核验结果 |
| --- | --- | --- | --- |
| `integration/release-manager-final/scripts/final-marker-rescan-supplement.py` | 3,319→3,885 | `380b393210071cc0399b2ae7a184000639795e1ab254e17fee57f243d4393907` → `253f4bb09d1d59a8c36bc89c9f26098f43f35429b194ac926394a0950819cf94` | **通过**（Round-1 阻断项已闭环；见下） |
| `integration/internal-audit-v2-final-ef7fbc5/evidence/tools/scan-evidence.mjs` | 6,819→7,304 | `5f4e0632d621d25aad92283748c9af5d3a235f548dd5cfce253e142d9174f1ef` → `344cf8ee6b65daf878858b4252388fe0f9cee4e14cda8e8c2cf1f45376049bd1` | **通过**（规则未放宽；见下） |
| `integration/internal-audit-v2-final-438c8c1/evidence/tools/scan-evidence.mjs` | 4,452→5,027 | `dfb5d4b780078101b683dbeccc5abe928012e8a0d79aeb1d9f2a383e518f03a3` → `48feee142d0ff15866b0535dd44e48f724a97ccd19ce660d1509329c61df6177` | **通过**（规则未放宽；见下） |

1. **`final-marker-rescan-supplement.py`（94 行，通过）**：
   - 当前源码已无字符码元组、Unicode 转义目录名备选项、拆分拼接或 base64/hex 等真实本机标识混淆形态。第 17–21 行：账户取 `DSH_SCAN_ACCOUNT`，否则 `Path.home().name`，经长度 ≥3 与通用账户名守卫后仅在运行时编译为 `account_id` 模式；第 22 行保留通用用户目录形态；第 23–25 行盘符根由 `DSH_SCAN_DRIVE_ROOTS`（分号分隔）加公开目录名 `dsh-job-board` 运行时组装；第 26–28 行主机名取 `DSH_SCAN_HOSTNAME`，否则 `socket.gethostname()`；第 29–30 行保留 sk 形态与 Bearer 形态通用检测模式。`OUT` 写在 `final-6745e1d/logs/final-marker-rescan-supplement.json`，故**未在原路径执行**。
   - 独立夹具验证（C8）：将当前 3,885 B 原字节复制到 `<REVIEWER_TEMP>` 的镜像目录树并运行。默认模式命中运行时账户（2）、主机名（1）、用户目录（2）、公开目录盘符根（1）、sk 形态（1）、Bearer 形态（1），`status=HITS_FOUND`、exit 0；覆盖模式只命中注入的 `FixtureAcct42`（1）、`fixture-host-99`（1）及两个覆盖盘符根（连同公开目录名共 3），不再命中真实运行时账户/主机夹具行，exit 0。说明账户/主机/盘符根均真正在运行时取得，规则仍有效且无真实字面量落盘。
   - 行为说明（非阻断）：删去真实目录名后，默认盘符根只剩公开目录名；共享/临时等自定义根需 `DSH_SCAN_DRIVE_ROOTS` 才参与该脚本的 `drive_root_path` 规则（r2 报告 §3.1 已披露 `DSH_SCAN_DRIVE_ROOTS` 与固定公开目录名）。该脚本不是 37 条规则扫描器本体；通用用户目录与 37 条规则中的盘符绝对路径规则不受此限制。旧 3,319 B 字节已被覆盖、当前根内无任何文件哈希等于旧值；Round-1 阻断项（`chr()` 账户元组与转义目录名）已消除，独立编码审查在该文件命中 0。
2. **两个内审扫描器（ef7fbc5 149 行、438c8c1 82 行，均通过）**：
   - 源码审阅：两者仅改顶部标识来源与 `import os from 'node:os'`。`ACCOUNT` 优先 `DSH_SCAN_ACCOUNT`，否则 `os.userInfo().username`，回退 `path.basename(os.homedir())`，再回退永不匹配的 `(?!)`；`WORKSPACE` 优先 `DSH_SCAN_WORKSPACE`，否则解析后的扫描根父目录 basename，再回退 `(?!)`；`SHARE_RE` 由 `DSH_SCAN_SHARE_ROOT` 运行时构造，未设置时为 `/(?!)/g`（规则条目保留，总数仍 37）。9 条自定义规则名称与顺序（`audit-win-user-path`、`audit-drive-abs-any`、`audit-share-literal`、`audit-user-account-digits`、`audit-workspace-name`、`audit-email-any`、`audit-unc-any`、`audit-bearer-any`、`audit-sk-any`）及仓库 28 条规则加载逻辑与其余扫描/输出逻辑未见放宽；ef7fbc5 的 `rules` 列表 37 项与 r1/r3/r2 历史扫描解码结果相同。
   - 当前根实跑（C3/C4/C6）：两个扫描器在未设置 `DSH_SCAN_*` 时（此时账户与工作区规则仍由运行时默认值激活，只有共享目录规则按设计不激活）均得 356 条/9 文件，与 Round-1 基线（1,451 文件 / 1,416 文本 / 356 命中 / 9 文件）的规则分布、逐文件分布和命中指纹多重集完全一致，错误 0、exit 0。设置运行时共享目录名后重跑仍为 356 条且无共享规则命中，说明环境变量带来的额外启用不改变当前根结果。
   - 夹具验证（C7）：显式 env 模式下两个扫描器各 13 命中（exit 0），覆盖全部 9 条自定义规则：`user-path` 1、`user-account` 1、`audit-win-user-path` 1、`audit-drive-abs-any` 3、`audit-share-literal` 1、`audit-user-account-digits` 1、`audit-workspace-name` 1、`audit-email-any` 1、`audit-unc-any` 1、`audit-bearer-any` 1、`audit-sk-any` 1；默认无 env 模式各 13 命中（exit 0），`audit-user-account-digits` 2（运行时账户名在夹具中出现 2 次，自动派生命中）、`audit-workspace-name` 1（由扫描根父目录名自动派生）、`audit-share-literal` 0（按设计未激活），其余分布相同。规则在运行时参数下确实生效，未因脱敏被静默禁用（共享目录规则需显式配置是已披露且有意的取舍）。
   - 证据强度限定：旧扫描器字节已被覆盖、当前根内无旧字节文件，故无法做旧/新字节级 diff 或重跑旧脚本；行为等价性由“Round-1 已记录的改前基线（notice/报告表）+ 当前根同结果 + 源码仅 3 处来源变化 + 夹具验证”共同支撑，满足本专项闭环的证据要求。旧哈希仅作为历史链值出现在通知、清单、报告等文本中，本身不含真实标识。
3. **新增通知与校验清单（通过）**：
   - `integration/internal-audit-v2-final-ef7fbc5/REDACTION-NOTICE-F02-r2.md`（6,075 B，SHA-256 `048de91f1200a9498aaf090dbc0e9a871d1412ca29980d6b613404e8e9508922`）与 `integration/internal-audit-v2-final-438c8c1/REDACTION-NOTICE-F02-r2.md`（5,968 B，SHA-256 `ee85ea64bb02d16b63de8324d3a8ad6ae3146c81a66dc1344c6acd5ef65fd662`）：已通读，如实记录改前/改后哈希、改动点、旧校验清单被取代、共享目录 env 依赖、二进制未解码及“通知不构成审计裁决”；未见真实本机标识或凭据，独立编码审查无候选命中。
   - `integration/internal-audit-v2-final-ef7fbc5/SHA256SUMS.txt`：1,752 B，SHA-256 `99eb74f3d33ecbe90ba65be2334b40a6d9371c30d74e6828647c2425486afc74`，17 条逐行重算全部匹配（覆盖除自身外全部文件，含通知与改后扫描器）。旧 1,659 B 清单（SHA-256 `6377c1a9d77dcfcde4326dfb0bcff4694d3d696cd563be5cda6092679213c3da`，16 条）已 superseded，原文件不再存在。
   - `integration/internal-audit-v2-final-438c8c1/SHA256SUMS.txt`：该目录原无清单；新清单 1,726 B，SHA-256 `72fbffa7c45dd949eada7baf2181b1cb159183de55732c58324502885f0b5833`，17 条全部匹配。
   - 旧 `integration/hygiene-remediation-20261220/SUPERSEDED.md` 已更新为 1,996 B（SHA-256 `37168b03f540a79983a61b3378ae333ebbaa01f6e8fab16feebd4f9605136fe2`），明确 r1 五件套仅作历史快照、当前以 r2 报告/清单为准；r1 五件套原字节未被改动（`report.md` 22,832 B `272ada4d…`、`redaction-manifest.json` 6,296 B `5237bac0…`、`scan-final.json` 82,470 B `0634f6f5…`、`residual-allowlist.json` 98,365 B `32c8fd64…`、`SHA256SUMS.txt` 444 B `6120bf8f…`）。遍历全根未发现旧 ef7/438 扫描器或旧 ef7 清单的字节哈希对应文件。

### 4.2 Round-2 整改产物与绑定（r2 `hygiene-remediation-r2-20261220/`）

- `SHA256SUMS.txt`（424 B，SHA-256 `02a88eed9cd391882d1462d2d22197f7b48c966df9efa4221d8119d5d7af1454`）5 项全部匹配：`report.md` 19,041 B `bf51dcdb0785b562cc3d8f5a658f927905ff565f805632a0d5e2e82165dd3134`；`redaction-manifest.json` 13,548 B `ebbab4aac6ca19bcf5fc7075e5d5612bf213d4e3c8d8aa1ff064e57f23d9a8f1`；`residual-allowlist.json` 98,884 B `8c4fa37d64feee42df79664b2985f0c1e30b3392b65836d09fbae6ad3eeff5e1`；`encoding-audit.json` 6,166 B `bdec273e487fa0546c2371cb97786d40425ff290b8de2ddb29923f4950b004a0`；`scan-final.json` 82,471 B `37d7722835da78b0589c642d0fe7d2714e3c805ea03cbc9898e0d96e91b7f764`。
- 已通读 `report.md`（152 行）与 `redaction-manifest.json`、`encoding-audit.json`、`residual-allowlist.json` 的字段与哈希：三个脚本的 before/after 字节与哈希、通知和清单哈希、r1 五件套保留值、`stale_reference_handling` 均与独立实测一致；报告自述“待独立复核判定闭环”、不自行宣称 CLOSED，披露共享目录 env 依赖、二进制/归档未解码、旧 manifest 未改等限制，与本轮独立发现一致（除 §3.1 关于公开候选工作树目录名的口径差异外）。
- **未绑定/过期引用（非阻断，仍待 release-manager 处理）**：根 `integration/release-manager-final/evidence-manifest.json` 本轮未改，仍指向 `hygiene-remediation-r3/report.md` 与 `security-final/hygiene-verification-r1.md`（7 处 r3 引用），不引用 r2 目录、两份通知或更新后的扫描器清单；`share.files[3]` 仍记录备份 prep 脚本旧值（4,739 B / `d83e97ec…`）。r2 报告 §3.3/§9 已明确披露该 manifest 未重签及其不绑定本轮文件；独立确认其 `inputs` 中 r3 等历史文件仍与实测算术一致，旧记录仅作历史。建议发布物料引用当前 r2 清单与更新后的内审 `SHA256SUMS.txt`，不要让旧 manifest 被解读为对改后文件的当前签署。

### 4.3 Round-1 六个整改文件的当前复核（沿用已通过项并重算哈希）

| # | 文件（相对 `<EVIDENCE_ROOT>/`） | 当前字节 / SHA-256 | 本轮核对 |
| ---: | --- | --- | --- |
| 1 | `integration/release-manager-final/scripts/sanitize-final-signoff-logs-20261220.py` | 4,023 / `2c3245106d28c0353368ccab3b833cda2d93abfc49553d45af1d80eae72eeeb0` | 哈希未变；Round-1 已核：替换表仅在运行时由 `Path.home()`、`tempfile.gettempdir()`、`DSH_FINAL_WORKTREE`、`sys.prefix`、`DSH_SHARE_DIR` 派生，源码只落占位符；AST 通过；隔离夹具 exit 0（占位符替换正确、原始根形态残留 0、合成残留被记录，真实日志未重跑）→ 通过 |
| 2 | `integration/release-manager-final/final-6745e1d/logs/final-signoff-20261220/sanitize-report.json` | 4,057 / `5fde18c46147cc332571ebdd010dc3f47686e22ca1c012d063fd75093c0aad62` | 哈希未变；键仅为 `<FINAL_WORKTREE>`/`<LOCAL_TEMP>` 占位符，`residual_hits=[]`；记录的日志字节/哈希与当前日志一致；观察：占位符总出现次数（gate.log 6+8、prepublishOnly.log 7+8）多于该次替换计数（1+5），系保留前序轮次占位符，不影响无真实路径残留 → 通过（附观察） |
| 3 | `integration/release-manager-final/backup-share-6745e1d/prep-upgrade-2103.ps1` | 4,685 / `f5619f846da1ca9f9cc7fa6b2f3188e0a65353d8aaf87366c6bd7b0dc20d9d1d` | 与 canonical `integration/release-manager-final/final-6745e1d/release/prep-upgrade-2103.ps1` 当前字节数与哈希完全一致（本轮重算）；共享盘根为 `<SHARE_ROOT>` 占位符，其余为运行时环境变量；Round-1 PowerShell Parser 0 errors；未在真实共享盘执行 → 通过 |
| 4 | `integration/security-final/r9-03-shell-probe.mjs` | 3,773 / `74fbd158ad3ffa31ecb5e0b01e3f1d28cd5d2733b4102b09163d0e310305c720` | 哈希未变；第 6 行 `process.env.DSH_FINAL_WORKTREE \|\| process.argv[2]`，无参 exit 2；本轮重跑见 §5 → 通过 |
| 5 | `integration/release-manager-final/scripts/final-marker-rescan-supplement.py` | 3,885 / `253f4bb09d1d59a8c36bc89c9f26098f43f35429b194ac926394a0950819cf94` | Round-1 阻断项；r2 重写后本轮通过，见 §4.1 |
| 6 | `integration/security-final/r9-02-deploy-probe.log` | 6,862 / `596f572d7d6914e0a4a6d0dcde0c67e8da6956ce585bf550c165ed06c85f8d98` | 哈希未变；Round-1 已核第 90 行为 `<WINDOWS_TEMP>/jb-read-881f0270` 占位符、报错措辞保留；当前扫描 0 命中；未重跑 r9-02 部署 probe → 通过 |

- 旧原件/备份残留：Round-1 对当时 1,451 个文件逐一算哈希，无任何文件等于 6 个改动文件的 before 值；Round-2 再查旧 ef7/438 扫描器、旧 ef7 清单与 r1 阶段 marker 的 before 值亦无对应文件。证据根内名称含 before/backup 的历史文件（`audit-v2/evidence/preflight/worktree-before.sha256`、`hygiene/scan-evidence-before.json`、`integration/d1-host/cordis.patch.before-d1.REMOVED.md`、`integration/tester-r2/01-status-before.txt`）为既有历史产物，均非本轮/上轮原件。证据根之外的临时副本是否已删除无法从证据根确认（提交材料自述已删除）。

## 5. r9-03 实跑结果（Round-2 重跑）

对象：`<EVIDENCE_ROOT>/integration/security-final/r9-03-shell-probe.mjs`（动态导入 `<REPO>/lib/shell.js` 的 `registerShellTools`，在 OS 临时目录创建允许根/外根/文件联接点并在结束时清理）。current 哈希同 §4.3。

| 模式 | 命令（逻辑别名） | exit code | 结果 |
| --- | --- | ---: | --- |
| 语法检查 | `node --check <probe>` | 0 | 通过 |
| 环境变量传参 | `DSH_FINAL_WORKTREE=<REPO> node <probe>` | 0 | `junctionMode=ok`，`pass=7 total=7`；T1–T7 全部 `ok=true`，T7 `throwCount=2` |
| argv 传参 | `node <probe> <REPO>` | 0 | `junctionMode=ok`，`pass=7 total=7`；T1–T7 全部 `ok=true`，T7 `throwCount=2` |
| 无参 | `node <probe>` | 2 | 打印 `usage: set DSH_FINAL_WORKTREE=<worktree> or pass <worktree> as argv[2]` |

逐项：T1 允许根内真实读文件；T2 允许根内真实写新嵌套文件；T3 经联接点逃逸被拒；T4 指向允许根内的联接点被允许；T5 canonicalize 遇 EACCES 回退仍允许根内；T6 同回退仍拒绝联接点外；T7 回退抛错被观察到。脚本在 OS 临时目录创建并清理工作目录，未写入证据根（复核前后证据根均为 1,461 文件）。限定：这是定向安全探针，不等同于真实 DSH 进程/GUI 全链路、真实部署主机或重启后端到端验收；退出码 0 仅证明本次在候选工作树上 7 项断言通过。

## 6. INT2-01 / 签收台账核验

对象：`<REPO>/docs/audit-2.10.3/signoffs.json`（HEAD `20fd614`，65,438 B，SHA-256 `7eff278fb3bd8a13615c0e46e50878b8fa8d4689f851cb64e6a784db56147018`）；HEAD 未变，本轮只读复核，未修改台账。

| 核验项 | HEAD 实际值（本轮复核） | 结论 |
| --- | --- | --- |
| `gate_assertion_waiver` | `status=SIGNED`，`approval_ref=USER-DEFER-2.10.3-FINAL-20261220`，`signed_at=2026-12-20T13:31:16+08:00`，`corrected_at=2026-12-20T15:20:00+08:00`；范围仅接受 DEF-01..07 延期至 2.10.4，不是 waiver 批准；`waiver_allowed_this_release=false`，`waivers=[]`（长度 0），无 APPROVED waiver，无 `release-waiver.json` | 通过 |
| `real_gui_ux_a11y_acceptance` | `status=PENDING`，`approval_ref=null`，`signed_at=null`；保留有限走查记录，不构成完整 GUI/UX/a11y 验收 | 通过 |
| `release_irreversible_ops` | `status=PENDING`，`approval_ref=null`，`signed_at=null`，`approver_role=null` | 通过 |
| 其余 5 类签收 | `historical_credential_handling`、`behavior_compat_changes`、`deferred_risk_and_release_claims`、`architecture_debt_timeline`、`real_machine_d_evidence_acceptance` 均 `SIGNED`，`approval_ref=USER-SIGNOFF-2.10.3-FINAL-20261220`；既有批准引用/限定语保留 | 通过 |
| 延期台账 | `deferred_items` 共 8 项：DEF-01..07 为 `DEFERRED_APPROVED`（引用 `USER-DEFER-2.10.3-FINAL-20261220`，目标 2.10.4）；HYG-01（P2 工具债）为 `DEFERRED_APPROVED`（引用 `USER-2.10.4-HYGIENE-20261220`，仅登记未实现，不豁 P0/P1/P2，不改变 F-02 先按 37 条规则清理闭环的要求） | 通过（不计为 PASS 或已修复） |
| final2 NO_GO 历史 | 台账 `findings_status` 保留 F-01..F-05 等：F-02 为 P1 `OPEN_REGRESSED`，note 记录 final2 在 `e42dac9` 上全根 fresh 复扫 1,445 文件/1,410 文本/424 命中/15 文件（67/5 真实本机/工作区/共享盘字面量或匹配式；357/10 合成/占位符/托管 runner；credential_hits=0），判 `NO_GO` 并待独立复核；`final2_internal_audit_input`：审计头 `e42dac9dd2a8933ca7c30b1a94306a0955715f02`、`verdict=NO_GO`；final2 `report.md` 20,905 B、SHA-256 `7c7c88df8c15685f6f1ba46f46c622f3220aad30c5819b49ad9e37d9c05a2972`，`internal-audit-result.json` 51,822 B、SHA-256 `c4e9fa44cc5d2d298f24c0035578f7765e9a89a789ec1e7995ecd9ddab2b1fcd`（Round-1 已核对归档实测一致，本轮 HEAD 未变）；历史 `historical_audit_input`（ef7fbc5，NO_GO）与 `final_internal_audit_input`（b12400b，BLOCKED）保留 | 通过：final2 `NO_GO` 未被改绿；e42dac9 时代对 F-02 的误绿已纠正为 `OPEN_REGRESSED` |
| 本轮报告与台账衔接 | 台账 F-02 仍为 `OPEN_REGRESSED` 并注明“待清理后全根复扫与独立复核”；本报告给出独立复核 `F-02: CLOSED`，但按授权不修改台账。台账状态更新（如 release-manager/Lead 签收后改写 F-02 至已闭环并重签 manifest）属后续簿记，见 §7 N1；本报告不代替其他门禁或整版裁决 | 已披露，非阻断 |

- **HEAD 提交核验（`git show --stat HEAD`）**：`20fd614d7c1748f43276b63b7a616bdfce803912`（`docs(audit-2.10.3): correct INT2-01 signoff ledger and record HYG-01`），仅改 `docs/audit-2.10.3/` 下 6 个文件：`counterproof/summary.json`、`security-evidence.md`、`signoffs.json`、`skip-ledger.json`、`skip-ledger.md`、`summary.md`；6 files changed，234 insertions(+)、65 deletions(-)。`git diff --name-only e42dac9..HEAD -- . ':(exclude)docs/audit-2.10.3'` 为空，无 `lib/`、`test/`、`scripts/`、`tools/`、配置、包或证据根改动。
- **本轮工作树状态**：HEAD 未动；`git status --porcelain=v1` 仅显示两份未跟踪审计报告 `docs/audit-2.10.3/hygiene-verification-final.md` 与 `docs/audit-2.10.3/hygiene-verification-r1-FAIL.md`。证据根为候选工作树之外的独立目录，本轮未写入；所有临时输出仅在 `<REVIEWER_TEMP>` 并已清理。

## 7. 残余风险与未验证项

- **N1（非阻断，台账/引用过渡）**：`signoffs.json` 的 F-02 仍记 `OPEN_REGRESSED`，根 `integration/release-manager-final/evidence-manifest.json` 仍引用 r3/r1 与旧 prep 哈希、不绑定 r2 产物/更新后的扫描器清单；r2 报告已披露。建议 release-manager/Lead 在流程中据本报告更新 F-02 状态并重签/明确 supersede 相关 manifest 后，再让发布材料引用当前哈希；本轮按只读授权未改这些文件。该簿记不改变本轮对证据根卫生的独立判定。
- **N2（非阻断，公开候选目录名的口径）**：独立编码审查在 38 个历史文件记录 57 处公开候选工作树目录名的直接出现（均为逻辑别名说明/`<WORKSPACE>\<WORKTREE>` 形态文本，无盘符根前缀，真实工作区父目录名 0 命中）；release-hygiene 的 `encoding-audit.json` 报直接命中 0。该类属于公开候选命名而非个人/内网/凭据信息，不阻断 F-02；若组织要求证据中连候选目录 basename 也统一替换为别名，应另行规范，不应把它混同为账户或其他本机标识。
- **N3（非阻断，可追溯性/健壮性）**：两个扫描器与 marker 脚本的旧字节已被就地覆盖、当前根无旧字节文件，故无法做字节级旧/新 diff 或重跑旧版本；等价性依赖 Round-1 记录的基线数字、通知/报告中的改前哈希、当前根复跑一致及本轮夹具验证。两个扫描器的 `ACCOUNT`/`WORKSPACE` 若通过环境变量注入含正则元字符的自定义值，未做正则转义（默认的 `os.userInfo()` 值及本次夹具值正常；属受信本地配置的轻微健壮性瑕疵，不构成 F-02 残留或规则放宽）。共享目录规则默认不激活，需要 `DSH_SCAN_SHARE_ROOT`；本轮设置后重跑一致，且五类候选直接/编码扫描共享目录名 0 命中。
- **N4（非阻断，提交扫描文件的序列化）**：r2 `scan-final.json` 的 `ruleNamesBase64` 是对原始 `rules` 字段的写后规范化，不是扫描器原样 stdout 字段；已解码核对 37 个名称一致、统计与命中多重集与独立实跑一致。若后续要求提交原始未加工 JSON，可作为工具改进项；不影响本轮判定。
- **N5（范围与未验证项）**：37 条规则与独立编码审查只覆盖 `<EVIDENCE_ROOT>` 当前磁盘快照的 1,426 个可判定文本文件（23,172,936 B）；**35 个二进制/归档类扩展文件（53,514,997 B，含压缩包）被跳过、未解包、未解码**，`tooLargeSkipped=0`、`symlinksSkipped=0`、`errors=0`。未扫描：git 历史、忽略/未跟踪文件、候选源码仓库全部文件、真实 profile/凭据、真实共享盘与部署主机、外审工作副本、npm tarball 及其他证据根/磁盘位置；marker 脚本仅在 `<REVIEWER_TEMP>` 的字节镜像上运行、未在原路径运行；`sanitize-final-signoff-logs` 未在 canonical 日志重跑（与报告一致，避免无必要改写），r9-02 部署 probe 与 prep 脚本未重跑；`r9-03` 仅为定向探针；证据根之外临时副本是否已删除无法从证据根确认。形态/启发式检查不能证明任意未知秘密不存在；本报告不对全仓、零风险或零明文作结论。
- **N6（流程提醒）**：本报告只覆盖 F-02 证据根卫生整改专项与相关签收台账事实复核；整版发布还取决于其他门禁、`real_gui_ux_a11y_acceptance`/`release_irreversible_ops` 等人类签收以及用户明确授权，本报告不构成发布批准或其他发现的豁免。

## 8. 证据六要素

| 要素 | 内容 |
| --- | --- |
| 对象范围（scope） | `<EVIDENCE_ROOT>` 当前全部 1,461 个磁盘文件（递归、含隐藏文件）的 37 规则扫描、哈希核对与多形态编码审查；r2 三个重写脚本、两份通知、两份 `SHA256SUMS.txt`、r2 六件套、旧 `SUPERSEDED.md`；Round-1 六个整改文件当前哈希与 r9-03 重跑；`<REPO>` HEAD `20fd614` 相对 `e42dac9` 的差异与签收台账/final2 历史 |
| 文件数 / 提交数（file_count / commit_count） | 证据根 1,461 个文件：1,426 个文本被扫描（23,172,936 B）、35 个二进制跳过（53,514,997 B）、0 过大跳过、0 符号链接、0 错误；命中 356 条 / 9 文件（分布 338/12/6）。r2 提交扫描 `scan_final` 同为 1,461/1,426/35/356/9；本轮独立实跑输出 `scan-ef7-r2.json`、`scan-438-r2.json` 与两次 share-env 复跑结果相同。候选工作树 HEAD 1 个提交（`20fd614`，父 `e42dac9`），仅 6 个 docs 文件 +234/−65，非 docs 改动 0；本轮写入 1 个报告文件（覆盖 final，r1-FAIL 原字节保留） |
| 规则版本（rules_version） | `audit-independent/2`（ef7fbc5，37 条＝仓库 `internal-identifiers` 28 条＋自定义 9 条；新 SHA-256 `344cf8ee6b65daf878858b4252388fe0f9cee4e14cda8e8c2cf1f45376049bd1`）与 `audit-independent/1`（438c8c1，37 条；新 SHA-256 `48feee142d0ff15866b0535dd44e48f724a97ccd19ce660d1509329c61df6177`）；两版规则名顺序一致，仅 3 处标识来源运行时化；仓库规则文件未改，规则未放宽、未加忽略；独立编码审查脚本为复核员临时自写，不在证据根 |
| 排除项（exclusions） | 扫描器按设计跳过的 35 个二进制/归档类扩展文件（未解包/未解码）；未扫描 git 历史、忽略/未跟踪文件、真实 profile、真实共享盘/主机、外审副本、npm 包内部、证据根之外目录；`tooLargeSkipped=0`；marker 脚本仅在临时字节镜像上运行（未在原路径）；`sanitize-final-signoff-logs` 未对真实日志重跑；r9-02 部署 probe 与 prep 脚本未执行；旧扫描器字节已不可得，无法重跑旧版；编码/形态检查为启发式，不能证明任意未知秘密不存在 |
| 检查时间（checked_at） | 2026-12-20 15:47–15:54 Asia/Shanghai（UTC 07:47–07:54）；提交 r2 扫描 `scannedAt=2026-12-20T07:45:43.498Z`；独立无 env 实跑 `07:48:29.597Z` / `07:48:30.961Z`；share-env 实跑 `07:51:33.295Z` / `07:51:34.518Z`；独立编码审查 `2026-12-20T07:49:48.940Z`；r2 文件 mtime 集中 07:37:20Z–07:45:56Z |
| 证据文件路径（evidence_path） | 本报告：`<REPO>/docs/audit-2.10.3/hygiene-verification-final.md`；Round-1 保留报告：`<REPO>/docs/audit-2.10.3/hygiene-verification-r1-FAIL.md`；被复核产物：`<EVIDENCE_ROOT>/integration/hygiene-remediation-r2-20261220/` 下 `report.md`、`scan-final.json`、`residual-allowlist.json`、`redaction-manifest.json`、`encoding-audit.json`、`SHA256SUMS.txt`；`<EVIDENCE_ROOT>/integration/internal-audit-v2-final-ef7fbc5/` 与 `.../internal-audit-v2-final-438c8c1/` 的改后扫描器、`REDACTION-NOTICE-F02-r2.md`、`SHA256SUMS.txt`；`<EVIDENCE_ROOT>/integration/hygiene-remediation-20261220/SUPERSEDED.md`；临时独立输出 `<REVIEWER_TEMP>/scan-ef7-r2.json`、`scan-438-r2.json`、`encoding-audit-independent.json`、夹具脚本与输出（证据根外临时目录，复核后已清理，可按 C3–C9 命令复现）；本报告写出后经字节/行尾自检与单文件扫描，结果记录于最终答复 |

## 9. 复核结论重述

- **Round 2 结论：`PASS_WITH_DEFERRED`；`F-02: CLOSED`；356 条 allowlist：接受**（仅作为合成夹具 / GitHub 托管 runner / 文档示例用户的残余说明清单，非 waiver、非全根零命中声明）。
- Round-1 的唯一阻断项（`final-marker-rescan-supplement.py` 可逆编码的账户目录标识及转义目录名备选项）已修复；三个重写脚本经源码审阅、独立编码审查与合成夹具实跑验证，当前证据根 1,461 个文件中不存留真实账户/工作区父目录/主机名/共享目录/临时标记的直接或已检查编码形态（五类均 0 命中）；两个扫描器 37 条规则在当前根复跑一致（356 条/9 文件，错误 0），规则未放宽。
- 其余已通过项保持有效：r2 产物哈希与绑定、旧原件无字节副本、r9-03 实跑 7/7、r9-02 日志占位符、canonical prep 字节一致、INT2-01 签收台账纠正、final2 `NO_GO` 未被改绿、HEAD 仅 docs 改动。
- 非阻断观察与未验证范围见 §7；整版发布授权不由本报告给出。Round-1 的 `FAIL` 结论作为历史原字节保留在 `hygiene-verification-r1-FAIL.md`，本报告仅反映 Round-2 复核时的证据状态。
