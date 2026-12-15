# v2.9.8 — 能力探测自动发现并刷新本机模型清单

## 修什么

1. **能力探测自动发现并刷新本机模型清单**（`lib/index.js`）
   - 新增 `probeLocalModels()` 与 `LOCAL_MODEL_PORTS = [8080, 8088, 11434, 1234]`：在 `collectCaps()` 定时（每 10 分钟）及评估上报时并发扫描 `127.0.0.1` 常用模型端点的 `/v1/models`（单端口超时 800ms、`redirect: 'manual'`、单次响应体 ≤ 1 MiB、仅收 JSON `data:[{id,...}]`、按 `endpoint|id` 去重、总数 ≤ 80、单端口失败静默跳过不阻断上报）。
   - 删除本机模型后无需手工清理，下次能力上报（≤10 分钟）自动从 `caps.models` 刷新移除；扫描为空且旧快照可读时显式上报 `models: []`。
2. **保留人工编辑标签与外部/非四端口模型，防 413 截断**（`lib/index.js`）
   - 新增 `mergeLocalModels()`、`normalizeModelLocation()`、`cleanPreservedModelEntry()` 与 `readPrevCapsModels()`（`snapshot(0)`）：
     - 对同 `endpoint + id` 条目保留人工编辑的 `tags`（≤12）、非空 `modalities`、`source`（`bench`/`declared`）、`loaded: true` 及正数值 `ctx`（无效值归 `null`）；
     - 对非四端口或非 `local`（LAN / 云端 / 其他本机端口）的旧条目按 `caps-apply` 形状清洗后原样保留并追加在扫描结果后；
     - 仅属于四端口且本次未扫到的本机旧条目移除；旧快照读取失败时本次省略 `models` 字段，避免覆盖人工编辑。
   - `collectCaps()` 返回前按 **7000 B** UTF-8 预算从尾部裁剪 `caps.models`，防止与 `caps.agentModels` 叠加超过板子 `MAX_CAPS_BYTES = 8192` 触发 HTTP 413；与 `caps.agentModels` 保持完全隔离。
3. **版本同步与文档脱敏**
   - `package.json`、`lib/worker/version.js`、`lib/client.js`、`docs/operator-playbook.md`、`CHANGELOG.md` 五处同步 `2.9.8`；同步脱敏 `docs/audit-2.9.7/summary.md` 中的共享盘路径以通过 `no-internal-identifiers` 门禁。
   - 注：自检横幅含错误时无法折叠的 UI 修复已于上一版 v2.9.7 发布。

## 怎么验

- **新增单元测试**（`test/worker/caps-local-models.test.mjs`，已登记 `test/required-cases.json`）：**9/9 通过**，覆盖多端口形状/去重/80 条截断、错误/超时/非 2xx/非 JSON/`redirect: 'manual'` 静默、超 1 MiB 响应跳过、同 `endpoint+id` 人工标签与 `ctx` 保留、LAN/云端/非四端口保留与四端口消失移除、旧快照失败省略 `models`、扫描为空上报 `models: []`，以及 80 模型 + `agentModels` 按 7000 B 预算裁剪（`< 8192 B`）。
- **主控 `npm run gate`**：**PASS（`exit=0`）** — `check-text` PASSED（483 warnings）；`plugcheck` PASS（`tools=18 routes=38`）；`client-render-smoke` **97/97**；`npm test` **886 tests / 883 pass / 0 fail / 3 skip**；`pack-check` **206 文件 / 1,821,047 B**（unpacked 4,001,906 B）。
- **审计留档**（`docs/audit-2.9.8/`）：
  - `audit-collect --version 2.9.8 --base v2.9.7`：5/5 命令 exit=0；
  - `counterproof/summary.json`：`verdict=PASS`（7/7 `EXECUTED`）；
  - 独立复审：`review-298`（NEEDS-CHANGE）→ 修复 commit `697aa35` → `review-298b` **PASS**（无 P0/P1/P2，仅 1 条 P3 观察）。

## 已知限制

- 四端口（`8080` / `8088` / `11434` / `1234`）内暂时停服但未删除的本机模型，停服期间会被移出 `caps.models`，恢复后下次探测重现（但人工标签与 `ctx` 清空）；非四端口本机模型与 LAN / 云端模型则不受影响、原样保留。
- 旧版（≤2.9.7）不包含本机模型自动探测逻辑，需升级至 `2.9.8` 并重启 DSH 生效。
- 本轮为增量复审（`review-298` / `review-298b`），未执行全量独立审计；真机 D1–D8 矩阵待发布部署三机后由主控补跑回填（见 `docs/audit-2.9.8/summary.md` 五节）。

## 回滚方式

1. **npm**：发布更高补丁版覆盖 `latest`，并用 `npm deprecate @wfcj/dsh-job-board@2.9.8 "<原因>"` 标记坏版本（已发布版本不可撤销）。
2. **本地 / 副机回滚**：重装 `2.9.7` tgz（或将插件目录回退至升级前 `.bak-<ts>` 备份）并重启 DSH，同步确认 `install-manifest.json` 与回退版本一致。
3. 回滚后请在板上 `board_say` 留一句并补记 `docs/audit-2.9.8/summary.md`。
