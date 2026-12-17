# dsh-job-board v2.10.1 安全整改架构方案与 WBS

- 文档类型：架构整改方案（只读分析产物；本文不授权执行发布、历史改写或运行时配置变更）
- 适用基线：`main` / `v2.10.1`（tag 指向提交 `7ffb147e61d4a2d2318642456081a7b6c653b0a8`，与主仓当前 HEAD 相同）
- 任务引用：tree `tree-9a3b2f00a9246b1b` / `task-5`（architect）
- 依据：独立复审报告 `docs/audit-2.10.1/independent-security-rereview-20261217.md`（有条件通过：P0=0、P1=2、P2=3）与主仓实际代码/公开产物
- 状态：方案完成，等待 lead 组织后续 WBS 实施；W0（本文档）之外的工作尚未开始

## 0. 脱敏约定

本文**不复述**任何真实用户目录名、旧内部机器代号、旧内部诊断盘根路径、私网具体网段/wildcard 原值、密钥或票据。扫描证据只给文件、行号、规则名与计数；命令记录中的路径统一写作 `%USERPROFILE%` 或 `<home>` 占位符。文中的“旧内部标识”均指被独立复审认定为内部信息的字面项；通用 RFC1918 示例、README 示例与测试夹具不属于真实内部标识，处理方式见 P1-2。

## 1. 结论摘要

1. **整体判断**：2.10.1 的发布链路存在“门禁看似通过、实际未覆盖或未执行”的缺口：规则能匹配字面量但看不穿 JSON 转义（P1-1）；规则集未覆盖旧机器代号/诊断根路径/网段通配，公开的 CHANGELOG 与审计留档仍含旧标识（P1-2）；CI 唯一红灯 F-04 是 smoke 断言与 goal 脱敏契约冲突，且发布早于 CI（P2-1）；新鲜真机证据为 0 仅 WARN（P2-2）；share 检查在未设 `DSH_SHARE_DIR` 时 SKIP 却打印 PASSED（P2-3）。
2. **整改主线**：把“标识检测、审计采集、发布前校验”改成 **同一规则源 + 解码感知 + fail-closed + 显式豁免留痕**；不在业务代码里写死敏感字面量，不对测试/路径做特判，不通过删断言或放宽门禁换绿。
3. **必须分开的三类处置**：
   - **A 当前源码与门禁修复**：改扫描器、采集器、smoke、发布门禁与对应测试（新提交，可回滚）。
   - **B 当前未发布工作树清理**：清理当前树中公开前仍存在的旧标识（CHANGELOG、审计留档、本地 ignored 残留）；不涉及重写 git 历史。
   - **C 已发布 npm/tag 历史暴露**：npm 2.10.1 与 tag 历史已经公开；只能选择“接受并公告 / 发布修复版并弃用旧版 / 经明确批准后重写历史与清理缓存”等路径，不可逆或对外动作必须由用户明确批准，本次不执行。
4. **推荐默认路线**：A+B 全做 → 独立复核 → 由用户批准发布新的补丁版本（建议版本号 `<next>`，如 `2.10.2`，由 lead 最终确认；**不得复用 2.10.1**）并生成全新审计留档；旧 npm 版本按用户批准决定是否 `npm deprecate`；历史改写仅在用户明确要求并接受不可逆后果时另行决议。
5. **WBS 结果**：W0–W10 见第 5 节；写入范围互不重叠，依赖清晰，tester 独立预检与回归、security-reviewer 独立终审、archivist 只写版本库工作稿、app-sync 只在隔离云盘克隆操作。

## 2. 基线证据（architect 本次只读复验）

> 以下命令均在仓库根目录以 PowerShell 7 执行；不修改主仓、不调用发布/历史命令、不改运行中看板。

| 项 | 命令（本地路径已占位/脱敏） | 实测结果 | 退出码 |
| --- | --- | --- | --- |
| 标识检查（现状） | `node scripts/worker/check-identifiers.mjs --require-rules` | `check-identifiers: PASS — 扫描 932 个 tracked 文本文件，0 命中` | 0 |
| 标识检查（宽松解码视图探测；仅输出计数） | 以本地外部规则做一次反斜杠/`\uXXXX` 解码后再匹配（临时只读脚本，不落盘） | tracked 树发现 **2 个文件 / 10 行** 命中（`docs/audit-2.10.1/commands/commands.json` 5 行、`commands/results.jsonl` 5 行；每行同时命中 user-path 与 user-account 两条规则）；当前扫描器报告 0 命中 | —（探测脚本） |
| 本地 ignored 审计日志探测（仅计数） | 对 `docs/audit-2.10.1/coverage/` 5 个 ignored 日志做原始规则匹配 | 1313 行中 1 行命中 user-path/user-account（未跟踪、未发布，但属于本地工作树残留） | —（探测脚本） |
| 旧诊断盘根路径统计 | 对 tracked 文件与 tag 内容做只读计数（不输出原值） | tracked 当前 5 个文件共 19 处，其中真实残留为 `CHANGELOG.md:4`（1 处）与 `docs/audit-2.10.1/counterproof/paths.json`（14 处）；其余 4 处为 README 通用示例与测试夹具中的合成路径。`v2.10.1:CHANGELOG.md` 第 4 行 376 字符，`v2.10.1:paths.json` 同样 14 处 | —（探测脚本） |
| 历史审计文档私网 IP 字面量统计 | 只读正则统计（含 `docs/audit-*` 与历史文档） | 约 156 处/22 文件：其中审计留档 56 处/9 文件，其余 100 处/13 文件多为测试/文档中的 RFC1918 通用保留网段说明示例。复审判断为通用示例或说明，非真实内网地址；不建议用泛化 RFC1918 正则一刀切（详见 P1-2） | —（探测脚本） |
| 发布审计门（现状） | `node scripts/check-release-audit.mjs` | 标准输出 `[PASS] ...`；标准错误 `[WARN] counterproof/summary.json 显示本版本无真机复跑：freshly_executed=0、carried_over=8 条（全部 D 行沿用旧版本留档）...` | **0** |
| share 检查（现状） | `$env:DSH_SHARE_DIR=''; node scripts/deploy/check-deploy-defaults.mjs` | `check-deploy-defaults: SKIP DSH_SHARE_DIR 未设置（未做 share 镜像检查；发布前请带 env 复跑）` + `check-deploy-defaults: PASSED` | **0** |
| 看板服务 smoke（现状） | `py -3 scripts/board-server-smoke.py`（本机 `python` 为 WindowsApps stub，使用 `py -3`，Python 3.12.10） | 末尾 `1 项失败`；失败行 `FAIL F-04 title/progress/artifact 写入与 GET / 脱敏  state/board/html=True/True/False`；`PASS F-04 take 响应剥除 maint_ticket` | **1** |
| npm 公开信息（只读） | `npm view @wfcj/dsh-job-board@2.10.1 version dist.shasum dist.fileCount --json` | version `2.10.1`；dist.shasum `32efcd9bd2157dc008f649235947c64c61082c57`；dist.fileCount `69` | 0 |
| tag 与 HEAD 关系 | `git rev-parse v2.10.1^{commit}`、`git diff --name-only v2.10.1^{commit} HEAD^{commit}` | tag 对象 `964037438e5c1c1ec53085298ff13e856e480536` → commit `7ffb147e...` == HEAD；tag..HEAD 差异文件数 0 | 0 |
| 工作树状态 | `git status --short --ignored` | 未跟踪：`docs/audit-2.10.1/independent-security-rereview-20261217.md`、`docs/version-library/`；ignored 本地残留：根目录 `.gate*.log`、`_runtime.log`、`_ui_*`、`_patch_agent.py`、`cordis.patch.yml.bak-*`、`wfcj-dsh-job-board-*.tgz`、`install-manifest.json`、`.internal-identifiers.local.json`（本地外部规则，5 条），以及 `docs/audit-*/coverage/` 等本地日志 | 0 |

补充事实：

- `git ls-tree` 显示 `docs/architecture` 在 HEAD 不存在；本文档是新建目录/新文件，不属于已跟踪文件改动，也不修改任何既有审计文档或版本库。
- 本地 `.internal-identifiers.local.json` 有 5 条字面规则（主机名、用户目录路径、用户账号、内部 IP、共享盘根路径），未入库；其正则针对真实字面量，故当前对 CHANGELOG 的旧机器代号、诊断盘路径、私网通配写法均不命中，并且只做原始行匹配。
- `docs/audit-2.10.1/commands/*`、`counterproof/paths.json` 与 `docs/audit-2.10.1/summary.md` 是 2.10.1 审计留档；`coverage/` 等日志被 `.gitignore` 忽略、未跟踪、未进入 tag 或 npm 包（仍属本地残留）。
- npm 发布包由 `files` 白名单打包，`docs/audit-*` 不在包内；`CHANGELOG.md` 在包内，因此 P1-2 的 CHANGELOG 旧标识同时存在于 npm 2.10.1 与公开 git/tag。

## 3. 分问题整改设计

### 3.1 P1-1：`check-identifiers` 对 JSON 转义路径漏检（含审计采集源头）

#### 定性与暴露面

- 严重度：P1（已发布公开审计留档泄露真实用户目录路径的转义形态）。
- 目标文件：`docs/audit-2.10.1/commands/commands.json` 第 10/18/26/34/42 行（5 行）、`docs/audit-2.10.1/commands/results.jsonl` 第 1–5 行（5 行）；两文件均在 `v2.10.1` tag 中，公开可达。npm 包白名单不含 `docs/audit-*`，故 npm tarball 不含此两文件。

#### 根因（代码级）

1. `scripts/worker/internal-identifiers.mjs` → `scanFilesWithPatterns`：按行读取 UTF-8 文本后，只用原始行文本执行 `p.re().test(line)`；没有 JSON/C 风格反转义或路径分隔符归一化视图。JSON 文件中 Windows 路径的反斜杠被写成 `\\`（或 `\/`、`\uXXXX`），规则中的 `[\\/]` 只能匹配一个反斜杠，因而漏检。
2. `scripts/audit-collect.mjs` → `run()`：记录命令时使用 `[command, ...cmdArgs].join(' ')`，其中 `command = process.execPath` 带有本机用户目录绝对路径；`commands.json` / `results.jsonl` 写入前没有脱敏，导致泄漏从采集器源头进入审计留档。`coverage` 日志写入前也没有统一脱敏。
3. 扫描器只看原始文本，导致 `check-identifiers --require-rules` 在 2.10.1 报告 `PASS 0 命中`，与真实公开产物矛盾；`pack-check` 的解包全文扫描若共用同一原始扫描函数，也会被同样绕过（纳入本次统一修复）。

#### 修改方向（文件/函数级）

1. **`scripts/worker/internal-identifiers.mjs`（核心检测）**
   - 新增导出函数（名称可微调，语义固定）：`scanTextWithPatterns(text, rules)` 或 `candidateViewsForLine(line)`；`scanFilesWithPatterns` 与 `pack-check` 的解包扫描统一改为调用它，禁止两套检测逻辑。
   - 对每一行生成有限个候选视图并逐一匹配：
     - `raw`：原始行（保持现有语义）。
     - `decoded-1..N`：迭代解码 JSON/C 转义——`\\` → `\`、`\/` → `/`、`\"` → `"`、`\uXXXX` → 对应字符（含代理对按字符处理即可）；最多固定轮数（建议 3 轮）或直到稳定；为避免误伤，不要跨行拆分。
     - 反斜杠/斜杠归一视图：对解码结果把 `\` 规范成 `/`（或同时提供 `[\\/]` 兼容的规范化视图），保证只写 `/` 或只写 `\` 的规则都能命中；规则文件约定路径分隔符用 `[\\/]`。
   - 每条规则用独立正则实例或在每次 `.test` 前重置 `lastIndex = 0`，避免 `/g` 状态在候选视图间造成漏检/抖动。
   - 命中结果按 `(file, line, ruleName)` 去重，保留命中视图来源（`raw` 或 `decoded`）便于排障；严禁在输出里回显被命中的原始行/标识值。
   - 对超长行设置合理内存保护（如超长行用流式/截断安全的多遍扫描），但不得静默跳过可解析文本造成新盲区；如需上限应在规则测试中明确并记录。
   - 规则文件 schema 不变（`{name, pattern}` 列表）；不把真实标识写进脚本或测试。可增加规则加载期校验（非法正则在加载时报错 fail-closed；已由现有加载逻辑覆盖则复用）。
2. **`scripts/audit-collect.mjs`（源头脱敏 + 自检）**
   - 新增通用 `sanitizeForAudit(text, { home = os.homedir(), execPath = process.execPath })`：
     - 将 `home` 的原始反斜杠、正斜杠、JSON 双反斜杠三种形态替换为 `%USERPROFILE%`。
     - 记录命令时优先写入逻辑命令 `node scripts/...`（或把 `process.execPath` 规范成 `node`），不要让绝对可执行路径进入 `commands.json` / `results.jsonl`；若命令确需绝对路径，先经 `sanitizeForAudit`。
     - 所有写盘文本（`commands.json`、`results.jsonl`、`coverage/*`、`counterproof/paths.json` 骨架）统一在写出前过 `sanitizeForAudit`，避免日志旁路。
   - 产出后自检：归档写完后用同一 `scanFilesWithPatterns`（含解码视图）扫描本次生成的审计文本；发现命中即非零退出并提示 `audit-collect: identifier leak detected ...`（不回显原值、不留下“看起来成功”的归档）。外部规则缺失时建议 fail-closed（审计是发布证据；如确需无规则草稿，显式 `--draft` 且不得提交）。
3. **`scripts/worker/pack-check.mjs`**
   - 解包 tarball 的全文扫描改用同一解码感知函数；确认 `.internal-identifiers.local.json` 在 `isForbiddenPackPath` 禁止清单中且不会进包（防御纵深；`files` 白名单已大概率排除）。
4. **测试**
   - 在 `test/worker/clean-guards.test.mjs` 增加合成规则与临时文件的单测（**只用合成字面量**，如虚构账号 `ZzTestUser42`）：正例覆盖 `C:\\Users\\ZzTestUser42\\x`（JSON 双反斜杠）、`C:\/Users\/ZzTestUser42\/x`（`\/`）、含 `\uXXXX` 的转义形式、多层转义一行、HTTP/日志路径；反例覆盖普通字符串、无关转义、合法 40-hex 摘要、通用示例路径不应被合成规则命中；并断言 `/g` 正则跨多行/多视图不丢命中、输出不包含敏感原文、重复视图不重复计数。
   - 增加 `audit-collect` 脱敏单测：把临时假 home 路径注入模拟命令/日志，断言落地文本只含 `%USERPROFILE%`；模拟“规则可检出但脱敏遗漏”的输入时采集自检必须失败（可用可注入的伪规则/临时目录）。
   - 如新增独立测试文件，必须同步 `test/required-cases.json`（维护规则 I-5 / MR-10：键集合与 `test/worker/*.test.mjs` 一致）；为减少联动，优先扩展 `clean-guards.test.mjs`。

#### 允许 / 禁止的捷径

- 允许：有限轮次标准 JSON/C 解码；合成标识单测；源头替换 home 为 `%USERPROFILE%`/`<home>`；把 `process.execPath` 记录为 `node`。
- 禁止：
  - 在扫描器/测试里硬编码本机用户名、真实规则或真实敏感字面量（必须走未跟踪外部规则文件）。
  - 把 `docs/audit-*`、`docs/audit-2.10.1/commands/*` 加入忽略列表/白名单/跳过分支来“通过”。
  - 只把 `commands.json` 做一次性手工替换而不修采集器与扫描器；只让测试在 JSON 字符串上特判而不改通用扫描函数。
  - 修改审计留档里的退出码/命令语义来伪装未发生过的执行；删除两个审计文件或删掉断言。
  - 对 `counts=0` 做兜底打印、吞掉自检错误、用 `|| true` 之类绕过门禁。

#### 正反例

| 场景 | 期望 |
| --- | --- |
| 规则 `user-account` 匹配真实字面账号；文件含 JSON 转义路径 `"C:\\Users\\<account>\\work"` | 命中（file:line:ruleName），退出码非 0（仓库检查） |
| 同上，文件含 `"C:\/Users\/<account>\/work"` 或 `\uXXXX` 编码的账号字符 | 命中 |
| 文件含普通字符串、合法 git 40-hex SHA、通用示例路径（不匹配真实规则） | 不命中；不产生噪音 |
| `commands.json` 本身含合法的 `\\` 转义但无任何真实标识规则命中 | 通过；不因“存在反斜杠”而误报 |
| `audit-collect` 在假 home 下运行并生成命令记录/日志 | 文本中无真实 home，出现 `%USERPROFILE%`；自检通过 |
| `audit-collect` 生成的文本残留可命中规则的内容 | 工具退出码非 0，明确报 leak，不输出原值 |
| 未配置外部规则的 `npm run audit:collect` | 默认 fail-closed（或显式 `--draft` 非发布草稿），不能悄悄产出发布用归档 |

#### 验收命令与期望退出码

| 时点 | 命令（仓库根，PowerShell 7） | 期望 |
| --- | --- | --- |
| 红态（W1 规则补齐后、W2 解码修复后、W3 清理前） | `node scripts/worker/check-identifiers.mjs --require-rules` | **exit 1**；输出按 `file:line (rule)` 列出 `commands.json`/`results.jsonl` 等命中，不回显原值/原行 |
| 单测（解码/采集器） | `node --test --test-name-pattern "escaped|audit-collect|decoded" test/worker/clean-guards.test.mjs`（最终测试名以 coder 新增为准；整套也可 `node --test test/worker/clean-guards.test.mjs`） | **exit 0**；合成正反例全部通过 |
| 绿态（W3 清理后） | `node scripts/worker/check-identifiers.mjs --require-rules` | **exit 0**；`PASS ... 0 命中`，扫描文件数 ≥ 当前 932 |
| 打包扫描 | `node scripts/worker/pack-check.mjs --require-rules` | **exit 0**；解包全文本 0 命中 |
| 审计采集自测 | 使用临时目录/临时假 home 的采集自测命令（由 coder 提供可复现 npm script 或单测） | 正常路径 **exit 0** 且产物仅含占位符；注入泄漏路径的负例 **exit 1** |

#### 残余风险

- 只解码 JSON/C 转义；Base64、UTF-16/UTF-7、URL `%5C` 编码、HTML 实体编码、更深的嵌套编码仍可能绕过，需在后续威胁模型迭代中扩展（本次不假称全编码覆盖）。
- 规则仍是未跟踪外部字面量集合，只检出“已知内部标识”；新增主机名/账号/路径若未同步追加规则仍会漏。规则文件必须保持仅本机/受限保存，不提交、不进包。
- 忽略日志、构建产物、二进制文件不在 `git ls-files` 文本扫描范围；只能通过采集器源头脱敏和工作树卫生弥补。
- 解码视图可能让原本只在转义后出现的通用示例命中真实规则；应按 `file:line:rule` 人工复核，不得反过来扩大白名单。

---

### 3.2 P1-2：公开包 / 公开审计 / 工作树残留旧内部标识

#### 定性与暴露面

- 严重度：P1（公开 npm 包与公开 git tag 均含旧内部标识）。
- 已确认残留（不复述原值）：
  1. `CHANGELOG.md` 第 4 行（2.10.1 清洗说明）含 **3 个旧内部机器代号**、**1 处私网 `/24` 通配写法**、**1 段旧内部诊断盘根路径**；该文件在 npm 2.10.1 的 69 文件中，也在 git/tag 中。
  2. `docs/audit-2.10.1/counterproof/paths.json` 含旧内部诊断盘根路径 **14 处**（tag 中同样存在；修订形态与证据见 P1-1 的 git 探测）。
  3. `docs/audit-2.10.1/commands/commands.json`（5 行）与 `results.jsonl`（5 行）含转义用户目录路径（见 P1-1）。
  4. 本地 ignored 残留（未进 tag/npm）：根目录 `.gate*.log`、`_runtime.log`、`_ui_*`、`_patch_agent.py`、`cordis.patch.yml.bak-*`、`wfcj-dsh-job-board-*.tgz`、`install-manifest.json`，以及 `docs/audit-2.10.1/coverage/` 的 5 个 ignored 日志（探测到 1 行命中 user-path/user-account）；其他旧版本 `docs/audit-*/coverage/`、`gate.log` 等同类本地残留亦应纳入清查。
  5. 历史审计文档中 RFC1918 私网 IP 形态字面量（审计留档约 56 处/9 文件，非审计约 100 处/13 文件）经复审认定为通用示例/阻塞说明，非真实内网地址；`docs/operator-playbook.md` 的私网示例是 npm 包中唯一私网形态命中，亦为通用示例。
- 不在本次清理范围：真实用户机器上的 profile 安装副本、运行中看板状态/配置、`docs/version-library/`（archivist 工作稿）、独立复审报告本身。

#### 根因

1. **规则集覆盖不足**：`.internal-identifiers.local.json` 只有 5 条真实字面规则，未包含旧机器代号、诊断盘根路径、私网 `/24` 通配写法；因此 `check-identifiers` 与 `pack-check` 对 CHANGELOG 第 4 行、paths.json 均不命中。清理 2.10.1 的脚本/评审把“通用化描述”写进了 CHANGELOG，却仍把被清理的原值当作说明文字留存，属于清理不彻底与自指泄漏。
2. **发布链误放行**：`pack-check` 原始文本扫描依赖同一规则集，规则未覆盖 → npm 2.10.1 带病发布；`docs/audit-2.10.1/counterproof/paths.json` 的描述文本混入旧诊断盘路径未被规则拦截。
3. **历史不可变**：2.10.1 已发布到 npm 与 git tag，当前树修复不会自动从公开历史中消失（见第 4.3 节 C 类）。
4. **工作树卫生边界模糊**：`coverage/*.log` 等被 `.gitignore` 忽略，`git status` 干净并不代表本地磁盘无旧路径；`git ls-files` 不覆盖它们，若无清理清单会长期残留。

#### 修改方向（分三层）

**(A) 当前源码/门禁修复（新提交，针对未来版本）**

1. **补齐本地外部规则文件 `.internal-identifiers.local.json`**（由 lead/W1 维护，未跟踪、仅本机；不写入任何 tracked 文件）：
   - 新增真实字面量规则：3 个旧内部机器代号（必要时按大小写不敏感或逐字面列举）、旧内部诊断盘根路径（按实际形态写正则）、私网 `/24` 通配写法（把用户已认定需清除的具体私网段原值作为字面规则，不用泛化 RFC1918）。
   - 既有 5 条保留。规则名使用中性名称，不把原值写进规则名。
   - 规则文件必须在 `.gitignore` 中保持 ignored；`git check-ignore` 验证；`pack-check` 的禁止清单显式包含它。
2. **统一扫描实现**：`check-identifiers` 与 `pack-check` 共用 P1-1 的解码感知扫描；`listTrackedTextFiles`（`git ls-files`）覆盖 CHANGELOG、docs、tests 全部 tracked 文本。真实规则只命中真实字面量，测试夹具与 README 通用示例天然不命中，**不添加文件白名单/跳过测试或 docs 的分支**。
3. **发布门禁**：保持 `prepublishOnly` 中的 `check-identifiers --require-rules`、`pack-check --require-rules`（并叠加 P2-1/P2-2/P2-3 的新严格门）；`pack-check` 解包扫描必须对 `CHANGELOG.md` 等全部打包文本生效，确保升级后新包 0 命中。
4. **测试**：`clean-guards.test.mjs` 用合成规则验证“真实规则命中即失败、无规则/规则为空 fail-closed、tarball 中任意文本/转义文本命中即失败、通用示例不被误伤”；`no-internal-identifiers.test.mjs` 保持无敏感字面量、依赖本地规则时在无规则环境按既有方式跳过/合成测试。

**(B) 当前未发布工作树清理（W3，需记录脱敏事实，不伪造审计执行）**

| 文件/范围 | 处理 | 约束 |
| --- | --- | --- |
| `CHANGELOG.md` 第 4 行 | 改写为中性描述（如“旧内部机器代号、账号目录、内网地址、共享盘/本地路径与诊断根路径统一中性化；诊断路径改由参数/环境变量提供”）；不写任何被清除原值、代号、通配网段或诊断盘路径 | 保留版本历史语义与换行 LF；不改版本号/日期事实；由 coder 在新提交中完成 |
| `docs/audit-2.10.1/counterproof/paths.json` | 将 14 处旧诊断盘根路径替换为 `<DIAG_ROOT>`（或 `%DIAG_ROOT%`）占位符；保留路径清单结构、条目数量与“未执行/未运行看板”的负证据语义；在新审计留档中说明“旧归档做最小脱敏，未改变结论与条目” | 不趁机重写历史结论；不做全局正则破坏 JSON；清理后 JSON 可解析 |
| `docs/audit-2.10.1/commands/commands.json` 与 `results.jsonl` | 仅将已记录命令中的真实 home 前缀做占位符化（如 `%USERPROFILE%`/`<home>`），保留命令名、参数结构、退出码与原有执行记录的真实性；或由 W4 重新采集新版本留档后，在旧归档说明中标注最小脱敏 | 不伪造新命令/新退出码；用 JSON/JSONL 解析器改字段而非无脑 sed；变更后行数/记录数一致；由 W3 处理（与 W2 采集器修复分开验收） |
| `docs/audit-2.10.1/coverage/` 等 ignored 日志 | 本地清理：移出仓库到受限归档或删除（仅经 lead 确认后执行）；不提交；后续 `audit-collect` 用脱敏后日志重新生成 | 不进 git；不误删 `docs/version-library/`、独立复审报告、本地规则文件；属于本机工作树卫生，非公开历史修复 |
| 根目录 ignored 残留（`.gate*.log`、`_runtime.log`、`_ui_*`、`_patch_agent.py`、`cordis.patch.yml.bak-*`、`install-manifest.json`、`wfcj-dsh-job-board-*.tgz` 等） | 由 lead 清点：保留必要的本地规则文件；旧日志/临时 UI 产物/备份/旧 tgz 移出仓库或删除；`wfcj-*.tgz` 若保留必须作为受限本地副本，不得再上传到共享盘/公共位置 | 仅 lead 操作 ignored 文件；不触碰运行中看板/profile 安装目录；清点结果只列文件名与类别，不输出内容 |
| `.internal-identifiers.local.json` | 保留（ignored，未跟踪），作为 W1 外部规则源；禁止 `git add`/推送/打包 | `git ls-files` 不得包含；`pack-check` 禁止 |

**(C) 已发布 npm/tag 历史暴露处置**：见第 4.3 节选项矩阵；需用户明确批准，不纳入 coder 自动执行。

#### 允许 / 禁止的捷径

- 允许：外部规则文件追加真实字面量规则；CHANGELOG 中性重写；审计归档做**最小、留痕**的占位符脱敏；新版本重新采集全套审计留档。
- 禁止：
  - 在扫描器/测试/代码中硬编码屏蔽词、旧代号、诊断路径或特定文件名的特判；禁止把 `CHANGELOG.md`/`docs/audit-*` 加入白名单。
  - 用泛化 RFC1918/任意盘符路径正则一刀切，制造上百条通用示例假阳性再加忽略名单（噪音不可审查且掩盖真实泄漏）。
  - 删除既有审计文件、删测试或修改审计结论来“变干净”；修改历史 tag/commit 来让历史扫描通过（属 C 类，必须用户明确批准）。
  - 在 npm 上覆盖/重发 2.10.1 或伪造新 tarball 元数据；在未获批准前执行 `npm deprecate`/`npm unpublish`/tag 删除/force push。
  - 把真实敏感字面量写入规则名、报告、工单或测试输出；把 `.internal-identifiers.local.json` 提交/打包。
- 正向反例：合成规则命中 `CHANGELOG` 中的合成代号 → 必须 fail；通用示例/夹具子串不命中真实规则 → 不应报错；清理后真实扫描 0 命中。

#### 正反例

| 场景 | 期望 |
| --- | --- |
| W1 补齐规则后、W3 清理前：`check-identifiers --require-rules` | 非 0；命中 `CHANGELOG.md:4`、`paths.json`（及 P1-1 修复后的 commands 两文件，如规则覆盖转义），输出仅文件/行/规则名 |
| W3 清理后：`check-identifiers --require-rules` | exit 0，0 命中 |
| `pack-check --require-rules` 对新版本 tarball 解包文本扫描 | exit 0，0 命中；若临时在合成夹具放入真实规则字面量或转义形态 → 必须失败（单测） |
| 通用示例 `README`/测试夹具里的合成路径、RFC1918 说明、合法 40-hex | 不被真实规则误命中；不靠文件白名单 |
| 旧 tag/npm 2.10.1 仍含旧内容 | 现状事实保留为 C 类；不能声称已从互联网删除 |
| `git check-ignore -v .internal-identifiers.local.json` | 输出 ignored 规则且退出 0；`git ls-files` 无该文件 |

#### 验收命令与期望退出码

| 时点 | 命令 | 期望 |
| --- | --- | --- |
| 红态（W1 后、W3 前） | `node scripts/worker/check-identifiers.mjs --require-rules` | **exit 1**；至少命中 `CHANGELOG.md:4` 与 `docs/audit-2.10.1/counterproof/paths.json` 若干行；不输出原值 |
| 规则文件未跟踪 | `git ls-files --error-unmatch .internal-identifiers.local.json` | **exit 1**（确认未跟踪；反向断言）；`git check-ignore -q .internal-identifiers.local.json` **exit 0** |
| 绿态（W3 后） | `node scripts/worker/check-identifiers.mjs --require-rules` | **exit 0**；`PASS ... 0 命中` |
| 打包绿态（W2+W3 后） | `node scripts/worker/pack-check.mjs --require-rules` | **exit 0**；解包全文本 0 命中；且验证解包后的 `CHANGELOG.md` 不含旧标识（由 pack-check 扫描覆盖） |
| 结构单测 | `node --test test/worker/clean-guards.test.mjs` | **exit 0** |
| 旧归档 JSON 完整性（若 W3 脱敏） | `node -e "JSON.parse(require('fs').readFileSync('docs/audit-2.10.1/counterproof/paths.json','utf8')); console.log('paths.json OK')"` | **exit 0**，输出 `paths.json OK` |
| 公开 npm 现状核对（只读） | `npm view @wfcj/dsh-job-board@2.10.1 dist.shasum` 等 | 仅作事实记录；旧版内容不会因 W3 改变 |

#### 残余风险

- 外部规则集依赖人工维护：未来出现新的机器代号/目录/内部域名且未加入规则仍会漏；建议发布检查单固定“新增内部标识必须同步本地规则”。
- 解码覆盖面有限（见 P1-1 残余风险）；二进制/图片/压缩包内嵌文字不在文本扫描范围。
- 历史提交（2.10.1 之前与之后的已发布提交）、npm 2.10.1 tarball、共享盘/镜像上的旧 tgz、其他机器上的旧包副本不会因新提交自动消失，需 C 类决策与发布/分发流程处理。
- 对旧审计归档做最小脱敏会改变历史文件哈希/字节内容；必须在新审计中记录说明，保持“旧结论未被篡改”的可审计性；若 lead/用户认为旧归档应完全不动，则改为只在新审计中标注并在新版本重新采集（见开放决策）。

---

### 3.3 P2-1：smoke F-04 失败与 CI/发布门禁缺口

#### 定性与暴露面

- 严重度：P2（公开 CI 连续失败，且 npm 发布早于 CI 绿灯，发布门禁形同虚设；不影响包内已发布代码的运行时安全，但属于供应链/质量门禁缺陷）。
- 现状：`v2.10.1` 发布时 GitHub Actions（run 49830133237，windows + ubuntu）在 `board-server-smoke` 处失败；本地 `npm run smoke` 14/15，仅 F-04 失败。`prepublishOnly` 没有 `smoke`，本地 `gate` 也不跑 smoke；CI 是唯一执行处且发布未等待它。

#### 根因

1. **契约冲突（测试 vs 实现）**：
   - `scripts/board-server-smoke.py` 的 F-04 用例把同一个合成 40-hex `fake_token` 同时写入 title/goal/workspace/note/progress/artifact/caps/metrics 与 seed 字段，随后断言 `fake_token not in persisted_text`、`not in board/HTML`。
   - `tools/board_server.py` 的 `redact()` 对 40–128 hex 串做 `<redacted>`，但 `redact_obj()` 对非 maint 任务 goal 调用 `redact(v, hex_values=False)`（`do_create` 约 L905–916、`do_seed` 约 L1772–1812 的 `_txt(..., hex_values=False)`），刻意保留 goal 中的 40-hex（用于 git SHA/诊断信息）；同时字面配置 token 仍在 goal 内被替换。于是持久化文本与 board 响应中的 goal 仍含 `fake_token`，断言 `state/board=True`；HTML 侧期望的 `<redacted>` 标记未出现（`html=False`）导致诊断 `True/True/False`。
   - 这不是单纯“测试挂了”：它暴露 smoke 与真实脱敏契约不一致，且 2.10.0/2.9.9 基线已存在、长期带病发布。
2. **门禁缺口**：CI workflow 有 `python scripts/board-server-smoke.py`，但 `prepublishOnly` 链没有 `smoke`/`board-server-smoke`；发布者未等 CI 绿灯即发布；本地 `npm run smoke` 的失败被当作“已知基线问题”容忍。发布后即使修复代码，公开 CI 仍长期红灯，破坏“CI 绿才可发布”的信号。

#### 修改方向（文件/函数级）

1. **明确并固定脱敏契约（推荐保留 goal 的 hex 容忍设计，不改业务脱敏语义）**：
   - 公开契约：非 maint 任务的 `goal` 保留通用 40–128 hex（git SHA/诊断 ID），但字面配置 token（operator token、maint_ticket 等 `BOARD_TOKENS/_APP_TOKENS/_RECENT_DEVICE_TOKENS`）与密钥形态仍必须脱敏；除 goal 外的 title/workspace/note/progress/artifact/caps/metrics/seed 非 goal 字段必须对 40–128 hex 做 `<redacted>`；maint 模式 goal/ticket 保真（既有明文维护通道语义）。
   - 如果 lead/用户决定改为“所有字段包括 goal 一律脱敏 40-hex”，那是**另一项产品契约变更**，需单列风险评估与调用方兼容测试，不在本最小整改内偷偷改。
2. **修 `scripts/board-server-smoke.py` F-04**：
   - 拆分检查与断言：
     - 合成 `fake_token` 只放在必须被脱敏的字段（title/progress/artifact/caps/metrics/workspace/note/seed title 等），断言这些字段在持久化 state、`GET /api/board`（或实际 board 接口）与 HTML 中均不含 `fake_token`，且包含 `<redacted>` 标记（HTML 需兼容实体转义 `&lt;redacted&gt;` 或先 `html.unescape` 后断言，不得只匹配单一生字符串）。
     - `goal` 使用合法通用 40-hex（或直接断言保留）验证“goal 保留 hex”的正向契约；另在 goal 中放入**字面配置 token/密钥形态**，断言其仍被 `<redacted>`，证明 goal 并非法外之地。
     - 保持 `PASS F-04 take 响应剥除 maint_ticket` 用例（L168 起）不动或增强；确保非 maint goal 脱敏测试不用同一枚 fake_token 做全局 `not in` 断言。
   - 不修改 `redact()`/`redact_obj()` 的既有语义，除非另立决策；若诊断 HTML 路径确有漏脱敏（不是测试断言问题），才修 `tools/board_server.py` 对应渲染处并增加专门用例，不能靠放宽测试掩盖真实泄漏。
3. **发布/CI 门禁（`package.json`、`.github/workflows/plugcheck.yml`、`scripts/check-maintenance-rules.mjs`、相关测试）**：
   - 把 `npm run smoke` 加入 `prepublishOnly`（放在 `npm run gate` 之后、`pack-check` 之前或之后均可，但必须被严格执行）；建议同时保留 CI 的 smoke 步骤；本地与 CI 跑同一脚本。
   - 修复 `scripts/smoke-all.mjs` 的 Python 解析健壮性：优先 `DSH_PYTHON` 环境变量，其次 `python`/`python3`，Windows 无 `python` 时回退 `py -3`；失败时明确诊断（本机观察到 `python` 为 WindowsApps stub，`py -3` 实证可用），避免发布门禁因环境差异误杀或静默跳过。
   - 更新 `scripts/check-maintenance-rules.mjs` MR-09 的断言字符串：`prepublishOnly` 必须含 `npm run smoke`（并保持原有 `--require-git`、`npm run gate`、`check-identifiers --require-rules`、`pack-check --require-rules` 子串）；同步 `.github/workflows/plugcheck.yml` 保留/明确 smoke 步骤；更新 `clean-guards.test.mjs` 对 `prepublishOnly` 的断言与任何 gate 清单测试。改动 `gate`/`prepublishOnly` 时必须保持 MR-09/MR-10 与测试一致。
   - 发布流程要求：**CI 绿灯（含 windows/ubuntu）后**才允许发布；发布前本地执行 `npm run prepublishOnly`、`npm run gate`（按 P2-3 规则带 share 环境）与 `npm run smoke` 并留证。发布后 CI 仍必须保持绿。

#### 允许 / 禁止的捷径

- 允许：拆分 F-04 断言以匹配已文档化契约；在 HTML 断言中正确解码实体；将 smoke 纳入 prepublishOnly；增强 Python 启动解析。
- 禁止：
  - 为了通过测试而删除/缩短 `fake_token`（如改成 8 位避开 hex 规则）、删除 F-04 或其中 token 不外泄的断言、`skip` F-04、把 `fake_token` 从 goal 移走就假装 hex 保留契约已被测试。
  - 为过测把 `redact_obj` goal 改成吞掉/保留配置 token，或关闭全部 hex 脱敏；不经验证修改业务脱敏语义。
  - 仅改 smoke 不改 prepublishOnly；继续“先 publish 再观察 CI”；在 CI 中用 `continue-on-error`/`|| true` 吞 smoke 失败；移除 CI 的 windows 或 ubuntu 矩阵。
  - 把 `smoke` 改成只打印不失败，或删掉 `scripts/check-maintenance-rules.mjs` 对应断言。

#### 正反例

| 场景 | 期望 |
| --- | --- |
| 非 maint 任务 title/progress/artifact/seed 非 goal 字段含 40-hex 测试串 | 持久化/board/HTML 均不出现该串，出现 `<redacted>`（HTML 兼容实体）→ F-04 通过 |
| 非 maint goal 含普通 40-hex（如 git SHA） | 保留不脱敏（契约正向）；若同时含配置 token/密钥形态 → token 必须被 `<redacted>` |
| maint 任务 goal/ticket | 保真；take 响应剥除 `maint_ticket`（既有 PASS 保持） |
| smoke 任一用例失败 | `npm run smoke` 非 0；`prepublishOnly` 非 0，阻断发布 |
| 本机仅 `py -3` 可用、无 `python` | `smoke-all.mjs` 正确回退并运行，不因找不到 `python` 误判/跳过 |
| GitHub Actions windows/ubuntu | 同一提交两端 smoke 绿；红灯期间不得发布新版本 |

#### 验收命令与期望退出码

| 时点 | 命令 | 期望 |
| --- | --- | --- |
| 红态基线（已验证） | `py -3 scripts/board-server-smoke.py` | **exit 1**；`FAIL F-04 ... state/board/html=True/True/False`；`1 项失败` |
| 绿态（W2 后） | `py -3 scripts/board-server-smoke.py` | **exit 0**；`F-04 title/progress/artifact...` PASS，`F-04 take 响应剥除 maint_ticket` PASS，0 项失败 |
| 全套 smoke（W2 后，环境具备 Python） | `npm run smoke` | **exit 0**；无失败用例（允许环境性 skip 必须显式列出，不能把失败当 skip；Windows 使用可用的 `py -3` 回退） |
| 发布脚本结构 | `node scripts/check-maintenance-rules.mjs` | **exit 0**；MR-09 包含 `npm run smoke` 断言并通过 |
| 单元回归 | `node --test test/worker/clean-guards.test.mjs`；`node --test test/worker/release-gates.test.mjs` | **exit 0** |
| 发布链自检 | 具备 share 环境后 `npm run prepublishOnly` | **exit 0**（任一 smoke 失败必须非 0，由 W2 负例测试/脚本顺序保证） |
| 公开 CI 核验（lead 推送后） | GitHub Actions 对应提交 windows/ubuntu 两 job | 必须绿；若红则不得继续发布（本机无 `gh`，由 lead 在网页/API 核对并留证） |

#### 残余风险

- smoke 是单机集成测试，不能替代真实浏览器/多机环境；HTML 断言只覆盖渲染文本标记，不保证所有前端上下文都无泄漏需依赖其他用例。
- `prepublishOnly` 增加 smoke 延长发布耗时并强依赖 Python（已加解析回退，仍需在发布机确认 Python 3 可用）；`smoke-all` 中其他 skip 用例的覆盖不足仍是长期测试债。
- 若业务方希望 goal 完全禁止 40-hex，本方案默认不涵盖该策略变更，需另立需求与兼容评估。
- 发布等待 CI 是流程纪律，代码门只能保证本地 prepublish 失败会阻断；远端“发布前必须等 CI 绿”仍须 lead 在发布检查单中执行并留证（可后续考虑 tag 触发的发布 workflow 强绑定，但不属本次最小改动）。

---

### 3.4 P2-2：`freshly_executed=0` 真机记录被复用 / 正式发布门禁过松

#### 定性与暴露面

- 严重度：P2（正式发布可带着“本版本 0 次真机复跑、8 条 D 矩阵全部沿用旧版”的 WARN 通过；证据强度不足会让用户误以为 2.10.1 已在本版真机复验）。
- 现状：`scripts/check-release-audit.mjs` 的 `carryOverWarning(cp)` 检测到 `freshly_executed` 为 0（或无法解析）时只输出 stderr WARN，退出码仍 0；`docs/audit-2.10.1/counterproof/summary.json` 的 `freshly_executed=0`、`carried_over=8`；`prepublishOnly` 直接调用非严格模式。

#### 根因

1. **WARN 与门禁混用**：脚本把“归档格式/D 矩阵可解析/verdict=PASS”当作发布通过条件，而把“本轮是否有真机新执行”降级为提示；`prepublishOnly` 使用该默认模式，导致复用旧记录可发布。
2. **反绕过缺失**：`DSH_SKIP_RELEASE_AUDIT` 既有跳过开关在严格发布路径中没有被禁止；per-row 证据结构缺失，只有汇总计数，无法证明哪些 D 行是新跑、哪些是沿用。
3. **流程未固化**：文档里写了“正式上架前请真机复跑 D3/D8”，但不是阻塞门，也没有豁免留痕规范；2.10.1 发布早于升级后真机复跑。

#### 修改方向（文件/函数级）

1. **`scripts/check-release-audit.mjs` 增加显式严格模式**（保留默认非严格模式用于本地归档体检，但发布链不得再用它）：
   - CLI/环境：`--strict` 或 `--require-fresh`（建议两者接受其一，`prepublishOnly` 使用 `--strict`），并新增 npm script 如 `check-release-audit:strict`；严格模式强制禁止 `DSH_SKIP_RELEASE_AUDIT` 跳过（检测到即报错退出非 0，不因 `DSH_SKIP_RELEASE_AUDIT_ALLOW` 放行）。
   - 数据模型（尽量向后兼容旧归档）：`counterproof/summary.json` 扩展可选字段：
     - `rows`: `[{ "id": "D3", "status": "FRESH|CARRIED|BLOCKED|NA", "fresh_for": "<version>", "evidence": "coverage/..." }]`（具体键名 coder 可按现有格式命名，但语义明确）；
     - 或保留计数同时由 `carryOverWarning` 兼容旧格式。
   - 严格判定：
     - 基础校验（现有 verdict=PASS、D 矩阵无无说明 UNKNOWN/BLOCKED、文件存在）继续执行；
     - 要求 `freshly_executed` 为可解析数值且 > 0；`carried_over` 为 0 或不存在；或按行模型要求所有非 `BLOCKED`/`NA` 行满足 `fresh_for == 当前 package version`；
     - 旧格式缺少逐行 fresh 信息时，以 `freshly_executed > 0 && carried_over === 0` 为通过；若 `freshly_executed==0` 或 `carried_over>0` → **exit 1**。
     - **显式豁免**：允许在归档中放 `counterproof/release-waiver.json`，必须含 `version`（等于当前版本）、`approver`（用户/负责人可追溯标识，不写敏感信息）、`approved_at`、`reason`、`waived_rows`（明确列出的沿用/未跑行，禁止“全部自动豁免”通配）与用户批准引用；缺任一字段、版本不符、或 `freshly_executed==0` 且无逐行真实新证据时不得通过。带豁免时输出醒目的 `PASS_WITH_WAIVER` 与豁免摘要，退出 0 仅用于“基础门通过 + 用户明确豁免”；CI 摘要/发布说明必须带出 `freshly_executed`、`carried_over`、waived rows。
     - 失败信息明确：`check-release-audit: FAIL — freshly_executed=0 (carried_over=N); 真机复跑并回填本版本记录，或提交经用户批准的 release-waiver 后方可发布`，不输出敏感信息。
   - **非严格默认行为**：保留现有 exit 0 + WARN 兼容，但 WARN 文案明确“不可用于正式发布”；避免破坏直接运行脚本的旧习惯；是否把默认也改为严格可由 lead 决定（若改，只需同步文档/测试，prepublishOnly 始终显式 `--strict`）。
2. **`package.json` / `scripts/check-maintenance-rules.mjs` / 测试**：
   - `prepublishOnly` 调用严格模式（如 `node scripts/check-release-audit.mjs --strict`），保持已有必需子串不破坏 MR-09；更新 MR-09 断言并加测试，确保“发布脚本包含 strict 调用”。
   - 新增 `test/worker/release-gates.test.mjs`（并同步 `test/required-cases.json` 键），用临时目录生成最小审计归档做单测：
     - 正例：`freshly_executed>0, carried_over=0` + 全部 D 行有说明 → strict exit 0；
     - 反例：`freshly_executed=0, carried_over=8` → strict exit 1（当前归档即此形态）；
     - 反例：`freshly_executed` 缺失/非数值 → strict exit 1；
     - 反例：旧 WARN 仍 exit 0（非严格）但输出明确不可发布；
     - 豁免正例：合法 `release-waiver.json` 绑定当前版本、列出 waived rows、approver/reason 完整 → exit 0 且输出 `PASS_WITH_WAIVER`；
     - 豁免反例：版本不符、缺 approver/reason/waived_rows、缺用户批准引用、`DSH_SKIP_RELEASE_AUDIT=1` 试图绕过 → 非 0。
3. **真机证据补采流程（W4b，由 lead 协调，禁止伪造）**：
   - 在升级至新候选版本后，在可用的真机（host / worker-1 / worker-3 等中性机器标签）真实运行 D3/D8，必要时全量重跑可执行 D 行；记录版本、提交、时间、机器角色、命令、退出码与证据文件（不写真实主机名/账号/私网信息）；把 `freshly_executed`、`carried_over`、逐行来源/备注回填到新版本 `docs/audit-<next>/counterproof/summary.json` 与 `summary.md` D 矩阵；旧记录只能作为历史参考，不能改标为 fresh。
   - 若确实无法全部重跑（例如 host 无节点 D1 属历史 BLOCKED 有说明），由用户/负责人决定是否接受“已跑 D3/D8 + 对其余沿用行出具显式豁免”；不得由 coder 或自动化流程替用户自批。

#### 允许 / 禁止的捷径

- 允许：保留非严格本地体检；严格模式 + 显式用户豁免；在真实机器上复跑并如实回填。
- 禁止：
  - 直接把 WARN 改成静默/把 `freshly_executed=0` 当 PASS 或把 `carried_over=8` 改取名 fresh；coder 手改 `summary.json` 数字或伪造 D 记录/证据以变绿。
  - 使用 `DSH_SKIP_RELEASE_AUDIT` 或任何默认环境变量绕过严格发布门禁；把 `--strict` 写成可选不强制、或 prepublishOnly 仍调用旧命令。
  - 把豁免做成默认通过/空文件通过/无版本绑定/由实现者自签；在报告或发布说明里隐藏豁免与 carried_over 数字。
  - 把旧版审计直接复制成新版本审计而不重新采集，或篡改旧版本审计结论。

#### 正反例

| 场景 | 期望（`--strict`） |
| --- | --- |
| 当前 2.10.1 归档：`freshly_executed=0, carried_over=8`，无豁免 | **exit 1**，stderr/stdout 明确缺真机新执行；`prepublishOnly` 随之失败 |
| 本版本真机复跑并回填：`freshly_executed>0, carried_over=0`，D 矩阵完整 | exit 0，正常 PASS |
| 部分行沿用，但用户批准的 waiver 绑定当前版本并列出 waived_rows/approver/reason/批准引用 | exit 0，输出 `PASS_WITH_WAIVER` + 豁免明细；发布说明必须披露 |
| waiver 版本是旧版本或缺字段，或 `DSH_SKIP_RELEASE_AUDIT=1` | 非 0；不得放行 |
| 非严格模式当前归档 | 仍 exit 0 但只打印明确“不可用于正式发布”的 WARN |

#### 验收命令与期望退出码

| 时点 | 命令 | 期望 |
| --- | --- | --- |
| 红态（W2 后、W4b 前） | `node scripts/check-release-audit.mjs --strict` | **exit 1**；指出 `freshly_executed=0`、`carried_over=8`；`npm run prepublishOnly` 也应为非 0 |
| 单测 | `node --test test/worker/release-gates.test.mjs` | **exit 0**；覆盖 fresh 正例、`freshly_executed=0` 反例、缺字段反例、合法豁免、非法豁免、skip 绕过反例 |
| 绿态（W4b 真机回填后，或用户批准豁免） | `node scripts/check-release-audit.mjs --strict` | **exit 0**；正常 PASS 或 `PASS_WITH_WAIVER` 且输出 fresh/carried 数字与豁免明细 |
| 维护规则 | `node scripts/check-maintenance-rules.mjs` | **exit 0**；MR-09 断言 prepublishOnly 含 strict 调用 |
| 最终发布自检 | 具备 share 环境与 Python 时 `npm run prepublishOnly` | **exit 0**（在 W4b 完成且真机证据真实后） |

#### 残余风险

- 脚本只能校验记录字段与格式，不能技术性证明记录来自真机；仍需 tester/security-reviewer 核对命令输出、时间与机器角色，防止人工造假或复制旧日志；建议 `evidence` 指向新版本 coverage 文件并带哈希，后续可加签。
- 豁免若被滥用会弱化门禁：必须由用户/负责人批准、版本绑定、列出具体行，并在发布说明公开；本方案不给予任何角色默认豁免权。
- 真机复跑成本与机器可用性（D1 仍 BLOCKED 的历史情况）可能需要部分豁免；版本升级后需重跑，证据时效管理是长期流程债。
- 严格模式会让发布在当前归档上直接失败，这是预期行为；必须等真机证据/用户豁免才能放行，不能把红灯当回归问题回退门禁。

---

### 3.5 P2-3：`check-deploy-defaults` 的 share 检查可 SKIP 却显示 PASSED

#### 定性与暴露面

- 严重度：P2（共享盘镜像一致性是部署安全/升级正确性的检查项；CI 与本地门禁在 `DSH_SHARE_DIR` 未设时实际未检查却打印 `PASSED`，绿灯具有误导性）。
- 现状：`scripts/deploy/check-deploy-defaults.mjs` 中 `checkShare(shareDir, repoRoot)` 在 `!shareDir.trim()` 时 push note `SKIP DSH_SHARE_DIR 未设置...` 并返回无 errors；`main()` 只根据 errors 决定退出码，于是输出 SKIP 后仍打印 `check-deploy-defaults: PASSED` exit 0；`npm run gate` 含此步、`prepublishOnly` 经 gate 间接依赖它。

#### 根因

1. **状态表示丢失**：`checkShare` 返回值只有 `{errors, warnings, notes}`，SKIP 仅是一句 note，未形成机器可判定的 `skipped`/`status` 状态；`main` 无法区分“检查通过”与“根本没查”。
2. **默认策略 fail-open**：未配置共享盘被当作合法无错误；正式发布链没有 separately 强制 share 校验；CI 无共享盘也一直绿灯，`summary.md` 把“DSH_SHARE_DIR 未设 → share 镜像条件 SKIP”记为 PASS。
3. **豁免无留痕**：没有显式 allow-skip 开关/记录要求，导致跳过与通过不可审计。

#### 修改方向（文件/函数级）

1. **`scripts/deploy/check-deploy-defaults.mjs`**
   - `checkShare(shareDir)` 返回结构扩展（保持现有 `errors/warnings/notes` 兼容，新增 `status: 'pass' | 'fail' | 'skip'`、`skipped: boolean`；`checkDeployDir` 同样可给 `status`）。`checkShare('', ...)` 仍返回 `status:'skip'` 且保留 SKIP note（兼容现有直接调用它的单测）。
   - `main(argv = process.argv.slice(2), env = process.env)`（或等价可注入函数）实现判定优先级：
     1. 计算 `share = checkShare(env.DSH_SHARE_DIR || '')`、`deploy = checkDeployDir(...)`。
     2. 环境变量/flag：`--require-share` 或 `DSH_REQUIRE_SHARE=1` 为严格发布模式；`--allow-share-skip` 或 `DSH_ALLOW_SHARE_SKIP=1` 为显式开发豁免；**严格模式优先于豁免开关**（两者同时出现时仍不得跳过；最好直接报错提示冲突）。
     3. 若 `deploy.errors` 或 `share.errors` 非空 → 打印错误和 `check-deploy-defaults: FAILED`，exit 1。
     4. 若 `share.status === 'skip'`：
        - 严格模式或既无 allow-skip 开关 → 打印 `check-deploy-defaults: FAILED — DSH_SHARE_DIR 未设置；share 镜像检查不可跳过（开发机如确无共享盘，请显式设置 DSH_ALLOW_SHARE_SKIP=1 记录豁免）`，**exit 1**。
        - 仅当显式 allow-skip 且非严格模式 → 打印 `check-deploy-defaults: INCOMPLETE — share: SKIPPED（豁免：DSH_ALLOW_SHARE_SKIP=1，本次未校验共享盘镜像）`，**exit 0**（绝不是 `PASSED`，不打印误导性通过字样单独出现）。
     5. 若 `share.status === 'pass'` → 打印 `check-deploy-defaults: PASSED — share: PASS`（可附校验到的版本/哈希摘要），exit 0。
     - 显式提供但不存在/不一致的目录继续按现有 errors 处理 exit 1；真实共享盘检查仍覆盖 tarball 存在/版本、镜像包一致性、prep 脚本与入口一致、重启器等既有断言，不要弱化。
   - 保持 `checkDeployDir`/`checkShare` 既有导出的直接调用兼容；需要更新/新增主函数测试时通过 child process 或注入 env/argv 验证退出码与输出。
2. **`package.json`、`.github/workflows/plugcheck.yml`、`scripts/check-maintenance-rules.mjs`**
   - `prepublishOnly` 增加显式严格调用 `node scripts/deploy/check-deploy-defaults.mjs --require-share`（可在 `npm run gate` 之前/之后；确保即使环境中误设 `DSH_ALLOW_SHARE_SKIP=1` 也不能绕过发布；MR-09 断言加入 `--require-share`）。
   - CI：`.github/workflows/plugcheck.yml` 的 job env 显式设置 `DSH_ALLOW_SHARE_SKIP: '1'`（CI 无私有共享盘，属于**已记录的豁免**），或在具体 step 设置；CI 日志必须显示 `INCOMPLETE — share: SKIPPED（豁免...）`，不得再出现无条件的 `PASSED`。如果 workflow 有 release tag 触发路径且能访问 share，则不应设置 allow-skip（按实际 workflow 能力决定；本仓当前为 PR/push 自检，真实 share 校验在发布主机执行）。
   - `package.json` 的 `gate` 中 `check-deploy-defaults` 保持默认调用（不内嵌 allow 开关）：未设共享盘且无显式豁免时 `npm run gate` 默认失败，这是 fail-closed 的预期结果；开发者本地运行 gate 需设置真实 `DSH_SHARE_DIR` 或显式 `$env:DSH_ALLOW_SHARE_SKIP='1'`（并看到 INCOMPLETE 提示）；CI 设置豁免 env 后 gate 通过但日志为 SKIPPED waived。发布/审计文档需同步说明该行为（`docs/operator-playbook.md`、`docs/maintenance-rules.md` 中相关门禁说明，如涉及 MR 校验一并更新）。
3. **测试（`test/worker/deploy-defaults.test.mjs` 等）**
   - 保留现有 `checkShare` 断言（空串返回 SKIP note、显式不存在目录报错、镜像不一致/缺 tgz/脚本不一致失败）。
   - 新增 `main` 行为测试（临时 cwd/temp repo 或 `spawnSync` 子进程，不依赖真实共享盘）：
     - 未设 `DSH_SHARE_DIR`、无豁免、无严格 flag → exit 1，输出含 `FAILED` 且不出现 `PASSED`；
     - 未设 + `DSH_ALLOW_SHARE_SKIP=1` + 无严格 flag → exit 0，输出含 `INCOMPLETE` 与 `SKIPPED`，不含孤立 `PASSED`；
     - 未设 + 同时有 allow-skip 与 `--require-share`/`DSH_REQUIRE_SHARE=1` → exit 1（严格优先；或参数冲突报错非 0）；
     - 显式 `DSH_SHARE_DIR=<missing>` → exit 1（即使带豁免也不放行缺失目录，保持现有语义）；
     - 临时构造一致的最小 share 夹具 + repo → 输出 `PASSED — share: PASS` exit 0（复用现有夹具构造方式）。
   - 更新 `clean-guards.test.mjs` 中 prepublishOnly/CI 结构断言（若 MR-09 改动同步）。

#### 允许 / 禁止的捷径

- 允许：三态状态 + 显式豁免开关 + 严格模式；CI 以记录式豁免运行并在日志中显著标 SKIPPED；发布链强制 `--require-share`。
- 禁止：
  - 只把 SKIP 文案改成 PASSED/去掉 SKIP 打印而不改退出码或检查逻辑；只在 `summary.md` 里补一句说明。
  - 默认允许 SKIP（未设环境变量即通过且仍称 PASSED）；把 `DSH_ALLOW_SHARE_SKIP=1` 写进 `gate` 或 `prepublishOnly` 默认值（那样发布永远跳过）；用假共享盘/临时目录伪装真实镜像 PASS。
  - 删除/放宽既有共享盘镜像不一致、缺 tgz、脚本入口不一致、重启器检查等断言。
  - 让严格模式被 allow-skip 覆盖；豁免不留痕、不在 CI 日志与审计中披露。

#### 正反例

| 场景 | 期望 |
| --- | --- |
| 未设 `DSH_SHARE_DIR`，无任何豁免，默认命令 | **exit 1**，`FAILED`，不能出现 `PASSED` |
| 未设 `DSH_SHARE_DIR`，`DSH_ALLOW_SHARE_SKIP=1`，非严格 | exit 0，`INCOMPLETE — share: SKIPPED（豁免...）`，明确未校验 |
| 未设 + allow-skip + `--require-share`（或 `DSH_REQUIRE_SHARE=1`） | **exit 1**（严格优先，不能被豁免绕过） |
| `DSH_SHARE_DIR` 指向显式不存在目录，即使带 allow-skip | exit 1（显式指定就必须校验） |
| `DSH_SHARE_DIR` 指向版本/镜像/脚本全部一致的真实镜像，`--require-share` | exit 0，`PASSED — share: PASS`（带校验证据） |
| CI Windows/Ubuntu job 设置 `DSH_ALLOW_SHARE_SKIP=1` | 步骤绿但日志明确 `INCOMPLETE / SKIPPED`，不伪称 share 已验证 |
| `npm run prepublishOnly` 未设共享盘 | 非 0（即使 shell 里此前设过 allow-skip）；设好真实共享盘后 exit 0 |

#### 验收命令与期望退出码

| 时点 | 命令（PowerShell 7，仓库根） | 期望 |
| --- | --- | --- |
| 红态基线（已验证） | `$env:DSH_SHARE_DIR=''; node scripts/deploy/check-deploy-defaults.mjs` | **exit 0** 且输出 SKIP + `PASSED`（当前缺陷证据） |
| 绿态-默认 fail-closed（W2 后） | `$env:DSH_SHARE_DIR=''; Remove-Item Env:DSH_ALLOW_SHARE_SKIP -ErrorAction SilentlyContinue; node scripts/deploy/check-deploy-defaults.mjs` | **exit 1**；`FAILED`；不打印 `PASSED` |
| 绿态-显式开发豁免 | `$env:DSH_SHARE_DIR=''; $env:DSH_ALLOW_SHARE_SKIP='1'; node scripts/deploy/check-deploy-defaults.mjs` | **exit 0**；输出 `INCOMPLETE` + `SKIPPED` + 豁免来源；不出现孤立 `PASSED` |
| 绿态-严格优先 | `$env:DSH_SHARE_DIR=''; $env:DSH_ALLOW_SHARE_SKIP='1'; node scripts/deploy/check-deploy-defaults.mjs --require-share` | **exit 1**；严格模式拒绝跳过 |
| 绿态-真实 share 校验 | `$env:DSH_SHARE_DIR='<真实共享盘镜像目录>'; Remove-Item Env:DSH_ALLOW_SHARE_SKIP -ErrorAction SilentlyContinue; node scripts/deploy/check-deploy-defaults.mjs --require-share` | **exit 0**；`PASSED — share: PASS`；须由 lead 在发布主机用真实镜像路径执行并留证 |
| 单元测试 | `node --test test/worker/deploy-defaults.test.mjs` | **exit 0**；覆盖默认失败/豁免/严格优先/显式缺失/一致夹具通过 |
| 维护规则 | `node scripts/check-maintenance-rules.mjs` | **exit 0**；MR-09 断言 prepublishOnly 含 `--require-share` 与既有必需项 |

#### 残余风险

- 托管 CI 无私有共享盘访问权，只能带显式豁免运行；真正的 share 镜像校验只能在发布主机完成，CI 绿灯不代表镜像已验证（通过日志明确显示 SKIPPED 缓解误读）。
- 开发豁免环境变量可能被随手设置；发布链 `--require-share` 优先级与 MR-09 结构断言可防绕过，但仍需 lead 在发布检查单确认最终 `npm run prepublishOnly` 在未设 allow-skip 的环境下通过。
- 共享盘镜像本身可能滞后或内容漂移；现有 `checkShare` 只校验本地可见镜像与当前 repo 期望，发布主机需在打包上传后重新生成/校验镜像再运行该门。
- 改变默认 `npm run gate` 行为（未设 share 且无豁免将失败）会影响开发者习惯与旧文档/审计表述，需要发布前更新说明与新审计记录；旧版 `docs/audit-2.10.1/summary.md` 的“PASS（share SKIP）”仍是历史事实，不得回写成已验证。

---

## 4. 三类处置分离（A / B / C）

### 4.1 A 类：当前源码与门禁修复（允许本轮实施，新提交，可回滚）

| 问题 | 源码/门禁文件（W2 范围） | 测试/门禁验证 |
| --- | --- | --- |
| P1-1 | `scripts/worker/internal-identifiers.mjs`、`scripts/worker/check-identifiers.mjs`（如需 CLI）、`scripts/worker/pack-check.mjs`、`scripts/audit-collect.mjs` | 合成转义路径单测、采集器脱敏/自检单测、`clean-guards.test.mjs` |
| P1-2 | 外部规则由 W1 写入未跟踪 `.internal-identifiers.local.json`；扫描/打包代码同 P1-1；`pack-check` 禁止清单 | 红→绿扫描、pack-check、clean-guards 单测 |
| P2-1 | `scripts/board-server-smoke.py`（仅 F-04 契约对齐；不轻易改业务脱敏）、`scripts/smoke-all.mjs`（Python 解析）、`package.json`（prepublishOnly 加 smoke）、`scripts/check-maintenance-rules.mjs`、`.github/workflows/plugcheck.yml` | `py -3 scripts/board-server-smoke.py`、`npm run smoke`、MR-09/clean-guards 单测、CI 两平台 |
| P2-2 | `scripts/check-release-audit.mjs`（严格模式/逐行证据/豁免校验）、`package.json`、`scripts/check-maintenance-rules.mjs` | 新增 `test/worker/release-gates.test.mjs` + `test/required-cases.json`；严格门红/绿 |
| P2-3 | `scripts/deploy/check-deploy-defaults.mjs`、`package.json`、`.github/workflows/plugcheck.yml`、`scripts/check-maintenance-rules.mjs`、相关 docs 门禁说明 | `deploy-defaults.test.mjs` + MR-09；默认失败/豁免/严格优先/真实镜像通过 |
| 公共测试与文档 | `test/worker/clean-guards.test.mjs`、`test/worker/deploy-defaults.test.mjs`、`test/worker/release-gates.test.mjs`、`test/required-cases.json`、`docs/maintenance-rules.md`、`docs/operator-playbook.md`（只改门禁说明与版本基线处，不碰旧审计） | `npm run gate`（按 P2-3 带环境/豁免）、`npm run prepublishOnly`（最终状态） |

约束：W2 只改源码/测试/门禁说明；不写 CHANGELOG、不清理 `docs/audit-2.10.1/*`、不生成新审计；不改变运行中看板/profile/共享盘/密钥；不 commit/push。

### 4.2 B 类：当前未发布工作树清理（允许本轮实施，需留痕）

| 对象 | 是否已公开 | 动作 | 验收 |
| --- | --- | --- | --- |
| `CHANGELOG.md:4` | npm 2.10.1 与 git/tag 已公开 | 中性重写，移除旧机器代号、私网 `/24` 通配、诊断盘路径字面 | `check-identifiers --require-rules` 0 命中；审阅 diff 无原值 |
| `docs/audit-2.10.1/counterproof/paths.json` | git/tag 已公开 | 14 处诊断盘路径换 `<DIAG_ROOT>` 占位；JSON 结构/条目保留；新审计说明脱敏 | 同一扫描 0 命中；`JSON.parse` OK；条目数不变 |
| `docs/audit-2.10.1/commands/commands.json`、`results.jsonl` | git/tag 已公开 | 记录中真实 home 路径占位符化；保留命令语义/退出码/行数；在新审计说明“最小脱敏” | 同一扫描（含解码）0 命中；解析通过且记录数不变 |
| 本地 `docs/audit-2.10.1/coverage/` ignored 日志 | 未跟踪/未发布 | 由 lead 移出或删除；后续新版本用脱敏采集器重生成 | `git status --ignored` 无该类含标识残留（或记录为受限归档） |
| 根目录 ignored 日志/临时 UI/备份/旧 tgz/安装清单 | 未跟踪/未发布（除已上传共享盘的旧 tgz 属外部副本） | 由 lead 清点，移出或删除；本地保留的 tgz 标记受限；不得再上传公共位置 | `git status --ignored` 清点记录；不误删规则文件/版本库工作稿/独立复审报告 |
| `docs/version-library/` | 未跟踪工作稿 | 不在清理范围；archivist 继续专有写入 | 无 B 类操作触碰 |
| 外部共享盘/其他机器旧包/已发布 npm/tag | 已公开/外部状态 | 不在 B 类；见 C 类与发布主机的后续分发流程 | 不能声称已清理 |

B 类不做 git 历史改写；仅改变新提交的树内容。旧 tag 仍指向旧树（C 类事实）。

### 4.3 C 类：已发布 npm / tag 历史暴露的处置选项（不自行执行；需用户明确批准）

**已暴露面事实**：

- npm `@wfcj/dsh-job-board@2.10.1`（69 文件，shasum `32efcd9b...`）：包含 `CHANGELOG.md` 旧标识（P1-2）；不包含 `docs/audit-*`，故 P1-1 的命令记录与 paths.json 不在 npm 包内。
- GitHub 公开仓库/tag `v2.10.1`（annotated tag `9640374...` → commit `7ffb147...`）与历史提交：包含 CHANGELOG、`commands.json`/`results.jsonl` 转义用户路径、`counterproof/paths.json` 诊断路径；2.10.1 之前的旧提交可能还保留更早期的原始内部标识（清理提交只改了新树，没有重写历史），历史审计 docs 也含被判定为通用示例的私网 IP 形态文本。
- 共享盘/镜像与其他机器上的旧 tgz 副本：同一 tarball 内容（CHANGELOG 旧标识）；不属于 npm/git 但属于分发面。

**选项矩阵（按推荐顺序；均非本次自动执行）**：

| 选项 | 具体动作 | 效果/代价 | 可逆性 | 需谁批准 |
| --- | --- | --- | --- | --- |
| **C0 接受并记录（基线选项）** | 不处理旧 npm/tag；在新版本说明/安全公告中披露旧 2.10.1 含已公开的内部目录/代号信息，建议升级新版本；B/A 修复阻止继续扩散 | 旧内容继续公开可下载；透明度好；不破坏任何集成 | 可逆（之后仍可选其他） | lead 记录、用户知情 |
| **C1 推荐默认：发布干净补丁版 + 弃用旧 npm 版本** | 完成 A+B 与独立复核后发布 `<next>`（新审计、新 tarball）；经用户批准执行 `npm deprecate @wfcj/dsh-job-board@2.10.1 "contains legacy internal identifiers; upgrade to <next>"`（仅警告标记）；共享盘换新包并通知升级；GitHub Release 新版本 | npm 旧版本不可修改但会被标记弃用，用户升级到干净版本；旧 tarball 仍可被直接下载/被锁版本者使用；不动 git 历史 | 发布/弃用本身不可撤回（deprecate 可取消但已公开信息不会消失）；发布新版本可继续发后续版本 | 用户明确批准发布与 deprecate（lead 执行） |
| **C2 npm 侧不可变处置** | 超过 72 小时原则上不能 unpublish；即使短时间内 unpublish 也会破坏依赖者锁文件/CI，且 npm 策略受限；不支持替换同版本 tarball（会改变完整性校验） | 风险大、通常不可行；不能靠“重发 2.10.1”洗白 | 高破坏/不可逆 | 用户明确批准才可进一步咨询 npm；本方案不建议 |
| **C3 Git 历史重写 + 强推 + 重打 tag（可选，仅用户明确要求时）** | 用 `git filter-repo`/BFG 清理所有历史、分支、tag 中的敏感字面量，重写 commit hash；删除或重建 `v2.10.1` tag；`git push --force --tags`；通知协作者重新克隆；必要时请 GitHub Support 清理缓存/PR/forks | 历史 commit SHA 全变、克隆/分叉/签名/发布引用断裂；GitHub 缓存、fork、其他克隆与已发布 npm 仍可能保留旧内容；GitHub 无自助全文清理；不是“彻底删除” | **不可逆/高影响**：重写后难以恢复原 SHA 与协作分支；旧对象可能残留 | 用户书面明确批准（含接受破坏性与备份/通知计划）；不得由 coder/tester/archivist/app-sync 擅自执行 |
| **C4 平台支持请求** | 向 npm/GitHub Support 提交敏感信息移除/缓存清理请求（若用户认定确需） | 不确定、耗时、可能拒绝；不能作为唯一控制 | 外部不可控 | 用户授权后 lead 联系 |
| **C5 凭据轮换** | 仅当泄露出真实密钥/令牌/密码时执行；本次已确认的是机器代号、目录/路径、内部网段形态，不包含真实密钥/令牌（smoke 用的是公开合成假值）；除非用户/安全复核发现其他秘密，不建议无谓轮换 | 若有隐藏凭据泄露需优先轮换；当前无证据 | 轮换有运维成本/可能影响服务 | 用户决策 |

**推荐默认决策**：C1（发布 `<next>` 干净版本 + 对 npm 2.10.1 做用户批准的 deprecate/升级提示 + 共享盘更新新包）；不默认做 C3 历史重写（除非用户明确要求“必须从公开 git 历史抹除”并书面接受 SHA 变化、不可逆与残留风险）。无论选哪项，**不得在未获用户明确批准前**执行 publish/deprecate/tag 删除/force push/历史重写/unpublish。

## 5. WBS 与分工（互斥写入范围 + 依赖）

> 说明：仓库根写作 `<repo>`；行号/路径为相对路径。以下为后续实施建议任务；本文档只完成 W0。任何 WBS 任务不得修改其它任务的写入范围；发现跨范围改动必须先回报 lead 调整。

| WBS | 任务 | 负责人角色 | 写入范围（互斥；相对 `<repo>` 除非注明） | 依赖 | 交付物 / 完成判据 |
| --- | --- | --- | --- | --- | --- |
| **W0** | 架构整改方案与 WBS（本次已完成） | architect | 仅 `docs/architecture/remediation-2.10.1.md`（新建；不触碰既有文件） | — | 本文档；task-5 note+complete；主仓其余文件无改动 |
| **W1** | 追加本地真实标识规则（保持未跟踪、不输出原值） | lead（规则保管） | 仅 `.internal-identifiers.local.json`（git-ignored、未跟踪） | W0 | 规则文件新增旧机器代号/诊断盘根路径/私网 `/24` 通配字面规则（不写进本文/工单/提交）；`git check-ignore -q .internal-identifiers.local.json` exit 0；`git ls-files` 无此文件；当前 HEAD 原始扫描出现预期红态（只记文件名/计数） |
| **T1** | 独立预检（冻结基线，确认各门禁“假绿/红灯”可复现） | tester | 仓库只读；仅在系统临时目录写证据（如 `%TEMP%\jobboard-remediation-precheck\`），不写 `<repo>` | W0、W1（W1 后跑一次红态规则扫描） | 预检报告：F-04 exit 1 精确行；`check-release-audit` 非严格 WARN exit 0；`check-deploy-defaults` 空 env SKIP+PASSED exit 0；W1 规则后 `check-identifiers --require-rules` 在 HEAD 红（命中 CHANGELOG/paths，不含被转义 commands 因解码尚未修）；合成转义路径当前漏检证据；记录命令+exit code |
| **W2** | 最小源码/门禁修复 + 自测 | coder | 仅：`scripts/worker/internal-identifiers.mjs`、`scripts/worker/check-identifiers.mjs`、`scripts/worker/pack-check.mjs`、`scripts/audit-collect.mjs`、`scripts/check-release-audit.mjs`、`scripts/deploy/check-deploy-defaults.mjs`、`scripts/board-server-smoke.py`、`scripts/smoke-all.mjs`、`scripts/check-maintenance-rules.mjs`、`package.json`、`.github/workflows/plugcheck.yml`、`test/worker/clean-guards.test.mjs`、`test/worker/deploy-defaults.test.mjs`、新增 `test/worker/release-gates.test.mjs`、`test/required-cases.json`、`docs/maintenance-rules.md`、`docs/operator-playbook.md`（仅门禁说明/版本基线） | T1（避免预检基线被改脏）；W0/W1 | 五个问题 A 类修复全部落地；合成规则单测/新增单测全绿；`check-maintenance-rules` exit 0；不修改 CHANGELOG/旧审计/版本库；不 commit/push/publish；仍处红态项如实报告（例如未清理前 `check-identifiers` 应 exit 1、`--strict` 应 exit 1），不得造假通过 |
| **W3** | 当前工作树清理（tracked 泄漏 + 本地 ignored 清点） | coder（仅 tracked 文件）+ lead（仅 ignored 本地残留） | coder：`CHANGELOG.md`、`docs/audit-2.10.1/commands/commands.json`、`docs/audit-2.10.1/commands/results.jsonl`、`docs/audit-2.10.1/counterproof/paths.json`；lead：仅根目录及 `docs/audit-*/` 下 ignored 残留（不碰 `docs/version-library/`、独立复审报告、`.internal-identifiers.local.json`） | W2（脱敏采集器/扫描器就绪）；W1（规则就绪） | coder：`node scripts/worker/check-identifiers.mjs --require-rules` exit 0、0 命中；`pack-check --require-rules` exit 0；paths.json JSON 可解析且条目数不变；CHANGELOG 中性描述经 lead 人工复核无原值。lead：ignored 残留移出/删除清单与结果（不输出内容）；本地规则文件保留 |
| **W4a** | 冻结候选提交并由修复后的采集器生成 `<next>` 审计归档骨架 | lead（冻结候选提交，git 元数据）+ coder（仅运行 audit-collect 写新归档） | 新目录 `docs/audit-<next>/scope/**`、`docs/audit-<next>/commands/**`、`docs/audit-<next>/coverage/**`、`docs/audit-<next>/counterproof/paths.json`、采集脚本生成的初始 `counterproof/summary.json`（骨架）与 `summary.md`（骨架）；不碰 `docs/audit-2.10.1/` | W2、W3；lead 在完成后台 W2/W3 改动后创建候选提交（不含发布/不改 tag） | 候选 commit 冻结（记录 SHA）；在候选 commit 上运行 `node scripts/audit-collect.mjs --version <next> --base v2.10.1` 全部采集命令 exit 0；归档不含真实 home/旧标识；`freshly_executed` 初始可为 0 但必须在 W4b 处理，不许伪造 |
| **W4b** | 真机复跑并回填本版本 D 证据 | lead（协调 host/真实 worker 机器执行；记录中性机器角色） | 仅 `docs/audit-<next>/counterproof/summary.json`、`docs/audit-<next>/counterproof/release-waiver.json`（如经用户批准）、`docs/audit-<next>/summary.md` 的 D 矩阵/证据节 | W4a；候选版本已部署到相应真机（部署动作由 lead 按用户既有流程另行确认） | D3/D8 及可行的其余 D 行在本版本真机实跑；如实填写 `freshly_executed`/`carried_over`/逐行来源；优先 `freshly_executed>0, carried_over=0`；如确需部分沿用，必须有用户/负责人批准的具体行豁免文件，否则 `check-release-audit.mjs --strict` 保持失败（这是正确拦截） |
| **W5** | 独立回归验收（实现后） | tester | 仓库只读；仅在系统临时目录写回归证据（`%TEMP%\jobboard-remediation-regression\`）；不写 `<repo>` | W2、W3、W4a、W4b | 独立执行全部验收命令（见第 6 节）并核验：转义漏检已修、真实规则 0 命中、smoke 15/15 或 0 fail、strict 门禁按预期（未补证时红/补证或合法豁免后绿）、share 三态与严格优先、`npm run prepublishOnly` 带真实 share env 绿；CI workflow 静态检查；产出回归报告（命令+exit code+摘要）交 lead/security-reviewer |
| **W6** | 独立最终安全复核 | security-reviewer | 仓库只读；仅新建 `docs/audit-<next>/independent-security-rereview-<YYYYMMDD>.md`（不覆盖旧报告/其它归档文件） | W5（以及可读 W1–W4 产物） | 复核计划/证据/残余风险；确认 P0/P1=0、P2 已关闭或有明确豁免；给出独立最终结论与证据块；若发现不安全项则退回 coder（不直接改代码） |
| **W7** | 版本库留档工作稿 | archivist | 仅 `docs/version-library/**`（未跟踪工作稿；可在 W0 后先起草，W6 后补最终事实） | W0（起稿）；W6（定稿事实） | 记录 2.10.1 暴露事实、整改方案/验收结论与新版本条目；严禁写入真实敏感原值；不修改源码/测试/审计/CHANGELOG |
| **W8** | 发布执行（新补丁版本；含旧 npm 版本弃用，若用户批准） | lead | 主仓 git 提交/分支/tag 与发布产物（新版本 tarball/共享盘/新 tag/新 GitHub Release）；npm 发布与 `npm deprecate`；不修改旧归档既有结论（除 W3 已做的最小脱敏） | W6 全部通过 + **用户明确批准**（发布新版本与 deprecate 分别批准）；W4b 证据真实 | 本地 `npm run prepublishOnly` 带真实 `DSH_SHARE_DIR` 与完整证据通过；按发布顺序执行 `npm publish` → 校验 `dist.shasum`/`fileCount`/版本 → tag/Release；更新共享盘新包；CI windows+ubuntu 绿；发布说明披露从 2.10.1 升级与旧版处置；不得未经批准做 C3/C4 |
| **W9** | C 类历史处置（仅当用户明确要求） | 用户决策；lead 执行（其他人只读/不参与） | 仅在用户书面批准指定范围内操作（可能涉及 git 历史/远端 tag/npm/支持请求）；不在默认 WBS 路径 | 用户书面明确批准（建议在 W8 之后）；需备份与回滚/通知计划 | 记录用户批准原文引用、执行范围、不可逆风险告知、执行结果与残留；未获批准则保持 C0/C1，不得执行 |
| **W10** | 隔离云盘克隆同步 | app-sync | 仅在隔离的云盘克隆目录（主仓之外）操作；不写主仓任何文件、不碰运行中看板/profile | W8 新版本已发布且用户明确批准同步 | 在隔离克隆中拉取/校验版本与哈希并同步；报告结果；不修改主仓 |

### 依赖图（文本）

```
W0 ──┬─> W1 ──> T1 ──────────────┐
     │                           v
     ├──────────────> W2 ──> W3 ─┴─> W4a ─> W4b ─┐
     │                  │        │              │
     │                  └────────┼──────────────┼──> W5 ─> W6 ─┬─> W8 ─> W10
     │                           │              │                │
     └─> W7（起稿，W6 后定稿） <──────────────────────────────────┘
用户书面明确批准 ────────────────────────────────────────────────┴──────────> W8 / W9
```

- 关键顺序：T1 预检必须在 W2 动手前完成（共享工作树，避免基线被改脏）；W2/W3 不同文件集可交接，但 W3 依赖 W2 的采集器/扫描器先就绪；W4a 依赖 lead 先冻结候选提交；W4b 依赖 W4a 且只能如实填写真机结果；W5 独立回归需在 W4b 后形成最终结论；W6 终审后 W8 才可执行且必须用户明确批准。
- 并行机会：W7 起稿可与 W1/W2 并行；W1 与 W0 收尾可立即衔接；但 W2 与 W7 的写入范围完全隔离。

### 协作红线（所有角色）

- 禁止重叠写入；禁止任何子角色 commit/push/tag/publish/force-push/历史改写；W8/W9 仅由 lead 在用户明确批准后执行。
- 禁止修改运行中看板、profile 配置、密钥文件、真实看板状态；禁止在命令日志/对话/文档中输出真实敏感原值。规则文件只保留本机 ignored。
- coder 不伪造测试通过、不伪造审计记录/真机记录；tester 独立执行不改源码；security-reviewer 只读复核（仅写自己新报告）；archivist 只写版本库工作稿；app-sync 只在隔离克隆。
- 所有改动保持 LF（仓库强制 LF），`.cmd` 保持 CRLF/ASCII（本次不应触碰 `.cmd`）；不修改 `docs/audit-2.10.1/independent-security-rereview-20261217.md` 既有复审报告与 `docs/version-library/` 工作稿。

## 6. 总验收门与发布前检查单

### 6.1 最终绿态验收命令（W5/V5 与 lead 发布前复跑）

| # | 命令（PowerShell 7，仓库根；占位符按实际环境设置） | 期望退出码 / 关键输出 |
| --- | --- | --- |
| 1 | `node scripts/worker/check-identifiers.mjs --require-rules` | **0**；`PASS ... 0 命中`（扫描 ≥932 tracked 文件） |
| 2 | `node scripts/worker/pack-check.mjs --require-rules` | **0**；tarball 解包全文本 0 命中 |
| 3 | `node --test test/worker/clean-guards.test.mjs` | **0**（含合成转义正反例/规则加载/发布字符串断言） |
| 4 | `node --test test/worker/deploy-defaults.test.mjs` | **0**（share 三态/严格优先/夹具一致通过） |
| 5 | `node --test test/worker/release-gates.test.mjs` | **0**（fresh 正反例、豁免校验、skip 反例） |
| 6 | `py -3 scripts/board-server-smoke.py`（或 `DSH_PYTHON` 指向可用 Python 的 `npm run smoke`） | **0**；F-04 两行均 PASS，0 项失败 |
| 7 | `$env:DSH_SHARE_DIR=''; Remove-Item Env:DSH_ALLOW_SHARE_SKIP -ErrorAction SilentlyContinue; node scripts/deploy/check-deploy-defaults.mjs` | **1**（默认 fail-closed，证明未误报 PASSED） |
| 8 | `$env:DSH_SHARE_DIR=''; $env:DSH_ALLOW_SHARE_SKIP='1'; node scripts/deploy/check-deploy-defaults.mjs` | **0**；输出 `INCOMPLETE`/`SKIPPED (waived)`，不输出孤立 PASSED |
| 9 | `$env:DSH_SHARE_DIR=''; $env:DSH_ALLOW_SHARE_SKIP='1'; node scripts/deploy/check-deploy-defaults.mjs --require-share` | **1**（严格优先） |
| 10 | `$env:DSH_SHARE_DIR='<真实镜像目录>'; Remove-Item Env:DSH_ALLOW_SHARE_SKIP -ErrorAction SilentlyContinue; node scripts/deploy/check-deploy-defaults.mjs --require-share` | **0**；`PASSED — share: PASS`（发布主机真实镜像；W5 可用夹具单测先行） |
| 11 | `node scripts/check-release-audit.mjs --strict` | 完成 W4b 后 **0**（或合法豁免 `PASS_WITH_WAIVER` 且明细可见）；未回填/W4b 前应为 **1**（正确拦截） |
| 12 | `node scripts/check-maintenance-rules.mjs` | **0**（MR-09 断言含 `npm run smoke`、`--strict`、`--require-share` 且既有必需子串保留） |
| 13 | `npm test` / `npm run gate`（gate 按 P2-3：真实 share 环境，或开发 `DSH_ALLOW_SHARE_SKIP=1` 带 INCOMPLETE 提示） | **0**；无失败；gate 的豁免输出如实可见 |
| 14 | 发布主机最终：带真实 `DSH_SHARE_DIR`、无 allow-skip、Python 可用时 `npm run prepublishOnly` | **0**；任一门禁失败必须非 0；不得使用 `DSH_SKIP_RELEASE_AUDIT` 绕过 |
| 15 | `git status --short` / `git diff --stat` / `git diff --check` | 只含预期改动；无 `.cmd` 异常；无真实规则文件入库；LF 正常 |

### 6.2 发布前置条件（全部满足才进入 W8）

1. W5 tester 独立回归通过，W6 security-reviewer 终审通过（P0/P1=0，P2 全关闭或有用户批准豁免）。
2. `check-identifiers --require-rules` 与 `pack-check --require-rules` 在新版本树/新 tarball 上 0 命中；CHANGELOG/旧审计最小脱敏已完成并留说明；新审计目录为 `<next>` 采集，不复用 2.10.1 归档充当新证据。
3. `npm run prepublishOnly` 全部严格项通过；`npm run smoke` 绿；本地与 GitHub Actions windows/ubuntu 在待发布 commit 上均绿（lead 留证）。
4. 真机证据已回填（`freshly_executed>0`，`carried_over` 按实际情况为 0 或经用户合法豁免）；`check-release-audit.mjs --strict` exit 0。
5. 版本一致性按既有维护规则（`docs/operator-playbook.md` 基线、`package.json`、版本常量、CHANGELOG 顶部等）检查通过；不得重新写入任何被清除标识。
6. 用户明确批准发布新版本、是否 `npm deprecate` 旧版、是否做任何 C 类历史处置。未获批准则停在 W6 后的代码/方案状态，不进行任何对外动作。

## 7. 开放决策与残余风险总览

| # | 需确认事项 | 建议默认 | 影响 |
| --- | --- | --- | --- |
| 1 | 补丁版本号与审计目录名 `<next>`（建议 `2.10.2`） | lead 定版本并同步版本常量/文档基线 | 避免复用已公开的 2.10.1；新 tarball 哈希必然变化 |
| 2 | W1 本地真实规则由谁录入（lead）及规则保管流程；旧代号/诊断路径/网段通配原值来源 | lead 仅写入 ignored 本地规则文件，禁止把原值落进任何 tracked 文件/报告 | 规则有效性高但依赖人工维护；规则文件丢失会影响未来扫描 |
| 3 | F-04：保留 goal 的 40-hex 容忍契约还是改为全字段脱敏 | 按独立复审建议：保留 goal 通用 hex；非 goal 全脱敏、配置 token 在任何字段脱敏 | 改变业务脱敏策略需单列需求；现有 smoke 必须与契约一致 |
| 4 | P2-2：真机复跑范围（全部可执行 D 行 vs D3/D8 + 其余行用户豁免）；谁执行与证据形式 | 尽量全部可执行行 fresh；至少 D3/D8；部分沿用须用户批准 `release-waiver.json` 并公开披露 | 决定 `check-release-audit --strict` 何时可绿；豁免滥用风险需治理 |
| 5 | P2-3：默认 fail-closed 是否接受（本地 `npm run gate` 未设 share 将失败，需显式开发豁免或真实 share env）；CI 以 waiver 运行是否接受 | 接受：默认 fail-closed；CI 显式 `DSH_ALLOW_SHARE_SKIP=1` 且日志标 SKIPPED；发布链 `--require-share` 忽略豁免 | 开发者习惯与旧文档需更新；确保不再有“未验证却 PASSED” |
| 6 | 旧审计归档 `docs/audit-2.10.1/*` 做最小脱敏是否获得同意 | 允许最小占位符脱敏并在新审计记录说明；不篡改结论/计数 | 若不允许，则只能在新版本重新采集，旧树/git 历史中的泄漏继续存在 |
| 7 | C 类历史处置选型（C0 接受 / C1 建议：新版本+deprecate 旧 npm；是否 C3 历史重写/强推/重打 tag） | C1；C3 仅用户明确要求并书面接受不可逆/SHA 变更/残留风险后另行执行 | 涉及对外发布、npm 弃用、git 历史不可逆操作，必须用户批准 |
| 8 | 其他未发现编码/历史分支/镜像副本的残余风险接受度 | 记录为残余风险，后续可加编码扩展与镜像清查 | 不能承诺“所有历史与所有编码已清除” |

**总残余风险声明**：本方案解决可复现的 P1-1、P1-2（当前树与门禁）、P2-1、P2-2、P2-3 的设计与验证路径，但：

- 扫描器的编码覆盖有限（当前设计覆盖 JSON/C 常见转义及双反斜杠/`\uXXXX`），规则集依赖外部维护；二进制与未跟踪内容不在 tracked 扫描范围。
- 已公开的 npm 2.10.1、git 历史/tag、其他机器/共享盘上的旧副本不会因新提交自动消失；彻底清理公开历史属于 C 类，有不可逆与残留风险，需用户明确决策。
- 真机 D 证据、CI 远程绿灯、共享盘真实镜像校验都需在后续真实环境中执行并留证，本次 architect 未运行任何有副作用操作，也未替用户批准发布、弃用或历史处理。

## 8. 证据块（architect，截至本文档完成时）

### 执行命令与结果（均只读；未修改主仓代码/配置/审计/版本库）

| 命令 | 关键输出 | exit code |
| --- | --- | --- |
| `git status --short --ignored`（开始/过程中） | 仅未跟踪 `docs/audit-2.10.1/independent-security-rereview-20261217.md`、`docs/version-library/`，加若干 ignored 本地残留；无已跟踪修改 | 0 |
| `git rev-parse 'v2.10.1^{commit}'`、`git rev-parse 'HEAD^{commit}'`、`git diff --name-only 'v2.10.1^{commit}' 'HEAD^{commit}'` | tag commit 与 HEAD 均为 `7ffb147e61d4a2d2318642456081a7b6c653b0a8`；差异文件数 0 | 0 |
| `node scripts/worker/check-identifiers.mjs --require-rules` | `check-identifiers: PASS — 扫描 932 个 tracked 文本文件，0 命中` | 0 |
| 解码视图 + 本地规则探测（临时脚本，只输出计数） | tracked 2 文件 10 行命中（commands.json 5、results.jsonl 5；每条同时命中 user-path/user-account） | — |
| `node scripts/check-release-audit.mjs` | PASS + stderr WARN：`freshly_executed=0、carried_over=8` | 0 |
| `$env:DSH_SHARE_DIR=''; node scripts/deploy/check-deploy-defaults.mjs` | SKIP `DSH_SHARE_DIR 未设置...` + `PASSED` | 0 |
| `py -3 scripts/board-server-smoke.py` | `FAIL F-04 title/progress/artifact 写入与 GET / 脱敏  state/board/html=True/True/False`；`1 项失败` | 1 |
| `npm view @wfcj/dsh-job-board@2.10.1 version dist.shasum dist.fileCount --json` | `version=2.10.1`、`dist.shasum=32efcd9bd2157dc008f649235947c64c61082c57`、`dist.fileCount=69` | 0 |
| `git ls-tree -r --name-only v2.10.1 docs/audit-2.10.1/commands docs/audit-2.10.1/counterproof` | `commands/commands.json`、`commands/results.jsonl`、`counterproof/paths.json`、`counterproof/summary.json` 在 tag 中 | 0 |
| `git show v2.10.1:docs/audit-2.10.1/counterproof/paths.json` + 只读计数 | 旧诊断盘根路径形态 14 处 | 0 |
| 只读 lenient 探测（tracked 树 / ignored coverage 日志） | tracked：20 条 rule-hits（2 文件 10 行 ×2 规则）；`docs/audit-2.10.1/coverage/` 5 文件 1313 行中 1 行命中 | — |

### 变更文件（本 architect session）

- 新建：`docs/architecture/remediation-2.10.1.md`（本文件；不触碰主仓其他文件、不 commit/push/tag/publish、不改运行中看板/配置/密钥）。
- 未修改：业务代码、测试、`CHANGELOG.md`、`package.json`、既有审计文档、`docs/version-library/`、`.internal-identifiers.local.json`。
