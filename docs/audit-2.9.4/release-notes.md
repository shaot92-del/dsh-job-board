# v2.9.4 — DSH 0.3.0-rc.2（Cordis 4.2）兼容修复

## 修什么

1. **host 插件在 DSH 0.3.0-rc.2 下 `cannot get property "cli" without inject` 启动失败**（`lib/index.js`）
   - DSH 升级到 0.3.0-rc.2 后 Cordis 升级到 4.2：对未通过 `inject` 声明的服务属性读取会直接抛错，且新版没有 `cli` 服务。
   - 修复：可选 `cli` 服务改走 `ctx.inject(['cli'], ...)` 子 fiber；旧 DSH/测试环境回退 `ctx.get('cli')` 再回退 `ctx.cli`；`ctx.logger` 访问加 `try/catch`。
2. **agent 派发前模型预检在 Cordis 4.2 下静默失效**（`lib/worker/agent-runner.js`）
   - `readService()` 改回优先 `ctx.get(key)`（不再直接读 `ctx.llm`），修复 AUD-01/AUD-02 模型目录预检被 `try/catch` 吞掉的问题。
3. 版本三处同步 `2.9.4`（`package.json` / `lib/worker/version.js` / `lib/client.js`），运维手册示例与 `CHANGELOG.md` 同步更新。

## 怎么验

- `npm run gate`：**PASS** — 867 tests / 864 pass / 0 fail / 3 skip；pack-check **205 文件 / 1,836,163 B**（unpacked 4,042,350 B）。
- 定向回归：`test/worker/cli-optional-inject.test.mjs`（5/5）、`test/worker/agent-model-precheck.test.mjs`（9/9，含 P2 回归）、`test/worker/index.test.mjs`（16/16，含真实 Cordis 4.2 T4）→ 30/30 pass。
- 审计留档：（`docs/audit-2.9.4/`）
  - `audit-collect --version 2.9.4 --base v2.9.3` 5/5 命令 exit=0（check-text / plugcheck tools=18 routes=38 / smoke-client 94/94 / unit-test 867 / pack-check）。
  - `counterproof/summary.json` verdict=PASS（11/11 EXECUTED）。
  - `node scripts/check-release-audit.mjs` PASS。
- 真机：本机（DSH 0.3.0-rc.2，18 个插件工具全加载）、worker-1（`maint version` → `plugin=2.9.4 inst=worker-1/33168-644984e0`）、worker-3（`maint version` → `plugin=2.9.4 inst=worker-3/31872-eb5bd131`）均已升至 2.9.4。
- 包校验：`wfcj-dsh-job-board-2.9.4.tgz`，SHA256 `4E3C94B0B2292DE135512DC3DDB1E865ECB79F1360A56E5B61CA03395997F57E`。

## 已知限制

- D1–D7 真派工矩阵本轮热修未重跑（D8 三机版本探针 done，见 `docs/audit-2.9.4/summary.md` 五节，既有真机记录以 `docs/audit-2.9.2` 为准）。
- 2.9.3 与 2.9.4 未执行全量独立审计：2.9.4 为 `review-294` 增量复审 + 本轮审计留档；`docs/audit-2.9.3/` 未单独立档。
- npm 包以 `.tgz` 直接发布；GitHub Release 正文为本说明。

## 回滚方式

1. 配置回滚：用之前的 `cordis.patch.yml.bak-maint-*` 覆盖。
2. 插件回滚：把插件目录改名为 `.broken-<ts>`，将最近 `.bak-<ts>` 换回并重启 DSH（共享盘 `dsh-job-board` 目录保留历史版本）。
3. npm：发布更高补丁版覆盖 `latest`，并用 `npm deprecate @wfcj/dsh-job-board@2.9.4 "<原因>"` 标记坏版本（已发布版本不可撤销）。
4. 回滚后请在板上 `board_say` 留一句并补记 `docs/audit-2.9.4/summary.md`。
