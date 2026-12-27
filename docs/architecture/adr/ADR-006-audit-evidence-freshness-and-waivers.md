# ADR-006：审计证据新鲜度与豁免限制

- 状态：已采纳（v2.10.2 严格化，v2.10.3 继续执行）
- 日期：2026-12-19
- 相关：`scripts/check-release-audit.mjs`、`scripts/deploy/check-deploy-defaults.mjs`、`scripts/audit-collect.mjs`、`package.json`（`gate`/`prepublishOnly`）、`docs/release-work-instruction.md`、`docs/release-audit-standard-R1.md`

## 背景

发布前安全复盘发现：审计留档可以用旧版本/沿用的真机证据充数，`DSH_SKIP_RELEASE_AUDIT=1` 可绕过检查；共享盘检查在未配置 `DSH_SHARE_DIR` 时 SKIP 却打印 PASSED；外部标识规则缺失时扫描可跳过。结果会出现「门禁绿但本版本未真机验证/未真实扫描」的假绿。维护期规则要求证据必须真实、新鲜、范围明确，豁免必须有批准人与到期边界；P0/P1 不得静默豁免。

## 决策

1. **`check-release-audit --strict`**（`scripts/check-release-audit.mjs`；`--strict` 或 `DSH_STRICT_RELEASE_AUDIT=1` 或 `npm_lifecycle_event==='prepublishOnly'` 时启用）：
   - 要求 `package.json` 版本非空，存在 `docs/audit-<ver>/summary.md` 与 `docs/audit-<ver>/counterproof/summary.json`。
   - `counterproof/summary.json` 的 `verdict` 必须严格为 `'PASS'`。
   - `summary.md` 的 D 矩阵中必须存在 `D1..D8` 行；任一行含 `UNKNOWN` 直接失败；含 `BLOCKED` 的行必须在备注列（或末列/状态列）写出实质原因（去掉标点/关键词后 ≥2 字符），且解析器只认真正的 Markdown 表格行。
   - **新鲜度**：严格模式要求 `freshly_executed > 0` 且 `carried_over === 0`；显式计数字段若出现任一，则 `freshly_executed` 与 `carried_over` 两者都必须存在、为非负整数（数组按长度），绝不默认缺失为 0。兼容等价：当两个显式计数都缺席时，允许 `d_matrix`/`rows` 每一行 `fresh_for === 当前版本`（非空）视为全新鲜；显式计数与逐行 `fresh_for` 矛盾（例如全行 fresh 却 carried>0，或 carried=0 却有非当前版本 `fresh_for`）直接失败。
   - **禁止绕过**：严格模式下检测到 `DSH_SKIP_RELEASE_AUDIT=1` 即失败（即使 `DSH_SKIP_RELEASE_AUDIT_ALLOW=1` 或在 CI 中）；非严格模式下 `DSH_SKIP_RELEASE_AUDIT=1` 必须同时有 `DSH_SKIP_RELEASE_AUDIT_ALLOW=1` 或 CI 环境才放行，且仅视为本地预演。
2. **版本绑定豁免（`release-waiver.json`）**：仅当新鲜度计数合法可解析且 `carried_over > 0` 时才考虑 `docs/audit-<ver>/counterproof/release-waiver.json`；要求：
   - `version` 必须等于当前 `package.json` 版本；
   - `waived_rows` 为非空数组，每项只能是具体 `D1..D8` 行号（正则 `^D[1-8](?:[′'])?$`），禁止通配（`*`、`D1-D8` 等）、禁止重复；
   - `waived_rows.length` 必须**精确等于** `carried_over`（逐行覆盖全部沿用项，不多不少）；
   - `approver` 为明确批准人标识（≥2 字符，拒绝 auto/bot/none/null/tbd/n/a），`approved_at` 为合法时间字符串（≥10 字符且可解析），`reason` ≥8 字符，`approval_ref`/`user_approval_ref` ≥4 字符；
   - 全部满足时放行并明确输出 `PASS_WITH_WAIVER` 及版本/行号/批准人/时间/引用/原因；否则失败。
   - 非严格模式只输出 WARN 并明示「不可用于正式发布」，退出码不作为发布依据。
3. **共享盘检查三态 fail-closed**（`scripts/deploy/check-deploy-defaults.mjs`）：`checkShare` 返回 `pass`/`fail`/`skip`；未设 `DSH_SHARE_DIR` 默认 exit 1；仅显式 `DSH_ALLOW_SHARE_SKIP=1` 或 `--allow-share-skip` 且非严格模式时 exit 0 并输出 `INCOMPLETE — share: SKIPPED`；`--require-share`（`prepublishOnly` 强制）优先于豁免开关且必须真实共享盘通过。CI 只在 `check-deploy-defaults` 单步显式声明 `DSH_ALLOW_SHARE_SKIP=1`，禁止 job 级静默豁免（MR-09 对账）。
4. **强制串接**：`npm run gate` 包含 `check-identifiers --require-rules`、`check-text --require-git`、`check-release-audit --strict`、`pack-check --require-rules`；`prepublishOnly` 还包含 `check-deploy-defaults --require-share` 与 `npm run smoke`。`scripts/check-maintenance-rules.mjs`（MR-09）机械核对 workflow 与 `package.json` 是否保留这些严格开关及 CI secret 守卫。
5. **审计采集与证据范围**：`scripts/audit-collect.mjs` 负责生成 `docs/audit-<ver>/` 骨架（scope/coverage/commands/negative/counterproof），git 调用 64 MiB 缓冲并对非零退出/无效 ref/非 git 目录抛错（fail-closed，不静默写空 diff）；采集与证据组装不得收录真实凭据/个人目录/内网地址/原始 profile 备份。最终合流提交 `b18c599` 后的公开渠道门禁脚本 `scripts/check-public-channels.mjs` 另按 H-10 加固：仅 HTTPS、主机白名单、重定向视为错误、响应体大小上限、超时、错误输出脱敏。

## 后果

- 发布机若没有真实 `docs/audit-<ver>/` 留档、`counterproof` 非 PASS、D 矩阵有 UNKNOWN、或真机未在本版本重新执行（且无合法版本绑定 waiver），`prepublishOnly` 会在 `check-release-audit --strict` 处直接阻断。
- 豁免机制有明确边界：只能在 `carried_over > 0` 时覆盖具体 D 行、必须由用户/人类批准并留下引用、下一版本默认重新阻断（不能自动继承）；它不适用于 `verdict !== PASS`、计数非法/矛盾、`DSH_SKIP_RELEASE_AUDIT` 绕过或 P0/P1 安全修复豁免（后者按维护规则禁止豁免）。
- 残余风险：`check-release-audit` 检的是留档的**形式与新鲜度自述**（D 行、计数、verdict、waiver 字段），不验证每条真机证据本身是否真实/可复现；真实性依赖 tester/复核员的独立执行记录与审计文化。按外部复盘记录，v2.10.3 最终候选在某一时点 `check-release-audit --strict` 曾失败（D6 缺最终证据、`verdict=BLOCKED`）；`docs/audit-2.10.3/` 与 `docs/audit-2.10.4/` 已跟踪存在且不追溯改写，本文不以归档存在或历史失败推断其已通过。当前 main 增量未形成新版本发布归档、未做跨物理机 D1–D8、未做发布后 `verify:public`；本文件不替代独立审计与人类发布授权，发布负责人须以最新独立证据为准。证据卫生另见 [../threat-model.md](../threat-model.md) §3.8/§4。

## 证据

- `scripts/check-release-audit.mjs`：`evaluateFreshness`、`validateReleaseWaiver`、`checkReleaseAudit`、`main`（`PASS_WITH_WAIVER` 输出、错误分支）。
- `scripts/deploy/check-deploy-defaults.mjs` 与 `test/worker/deploy-defaults.test.mjs`、`test/worker/release-gates.test.mjs`。
- `package.json` 的 `gate` 与 `prepublishOnly`；`scripts/check-maintenance-rules.mjs` MR-09；`.github/workflows/plugcheck.yml`。
- `scripts/audit-collect.mjs`、`test/worker/audit-collect.test.mjs`（AUDIT-COLLECT-01/02）。
