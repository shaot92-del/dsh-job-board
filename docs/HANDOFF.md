# 当前交接状态（仅保留最新快照，≤40 行）

> 更新时间：2026-12-28 | 更新人：Lead（v2.10.6 预备任务）
> 规则：只写当前真实状态，每次阶段收尾直接覆写，不保留历史流水账；禁止写入本机绝对路径、账号名、主机名或凭据。

## 1. 最新主线基线与 v2.10.5 发布状态
- 本地 `main`：`0cb57fd1ad36a105d1dc393304f49a3484121116`（PR #28 合并提交；含 PR #27 `release/v2.10.5` 发布内容）。
- v2.10.5 已发布：npmjs `@wfcj/dsh-job-board@2.10.5`（75 文件，shasum `6a211c85…`），tag `v2.10.5` 与 GitHub Release 已建。
- `verify:public` 2/3（npm PASS、GitHub PASS、market FAIL `market-catalog-stale`：官方市场目录截至当日晚仍为 2.10.4）。**当前不得报“发布门已全闭环”**；待目录更新后重跑 `npm run verify:public` / `npm run public-release-gate`。

## 2. 第二发布渠道：GitHub Packages（npm registry，2026-12-28 上线）
- 两个仓库均已新增 `.github/workflows/github-packages-publish.yml` 并合并：dsh-job-board PR #28（merge `0cb57fd1`）、dsh-hardgate PR #9（merge `6d76004`）；本地 job-board main 已同步到 `0cb57fd1`，hardgate 副本 main 已同步到 `6d76004`（hardgate 主工作目录在其它分支，未动）。
- 镜像命名与内容：GitHub Packages 要求 npm scope 等于所有者，镜像名为 `@shaot92-del/dsh-job-board` 与 `@shaot92-del/dsh-hardgate`（与 npmjs 主名 `@wfcj/dsh-job-board` / `dsh-hardgate` 不同）。镜像只解包 npmjs 已发布 tarball 并把 `package.json` 的 `name` 改掉，不重建代码、不改版本；手工发布加 `--ignore-scripts`。
- 已手工镜像：`@shaot92-del/dsh-job-board@2.10.5`（75 文件，shasum `6a211c852cb6971f6ad3fa13862e6a0f4963c988`）；`@shaot92-del/dsh-hardgate@0.3.1`（27 文件，shasum `daf2316aaeb15f85ff9e10feb3eea54568cffe13`）。两包均已自动关联对应仓库。
- 自动镜像机制：workflow 触发条件为 `release: published` 与 `workflow_dispatch(version)`；用 `GITHUB_TOKEN` 查询 GitHub Packages 是否已有该版本，已有则跳过；否则从 npmjs `npm pack`、解包、校验源包名、`npm pkg set "name=@shaot92-del/<pkg>"` 后 `npm publish --registry=https://npm.pkg.github.com/ --ignore-scripts`。**尚未经新 Release 或 `workflow_dispatch` 实测**。
- 待办与边界：① 两包 GitHub Packages 可见性截至 2026-12-28 晚仍为 **private**（个人账号新包默认私有；PATCH API 404，无法用 CLI 改），要公开安装需用户在包页面 `Package settings → Danger Zone → Change visibility → Public` 手动改；② 待官方市场目录更新后重跑 `verify:public` / `public-release-gate` 才能关闭 v2.10.5；③ 可用 `workflow_dispatch` 镜像一个未镜像的旧版本或等下个 Release 实测自动链路。
- 工具注意：手工镜像不要把 GitHub token 写入 `.npmrc` 或仓库文件；用 `gh auth token` 放环境变量 `NODE_AUTH_TOKEN`，经 npm `--//npm.pkg.github.com/:_authToken=$env:NODE_AUTH_TOKEN` 传入；gh 授权需含 `write:packages` scope（当前已含）。

## 3. 已知限制与 OPEN（不得计为 PASS）
- `TODO-2104-06`（OPEN）：公网三渠道 `verify:public -- --version 2.10.5` 待市场目录更新后由发布门闭环。
- `TODO-2104-07`（OPEN，Track B/P2）：版本徽标/升级入口人工验收延期至下一版。
- v2.10.5 审计：`check-release-audit --strict` 为 `PASS_WITH_WAIVER`（waiver D1–D8，用户 `m04107`；≠ 无豁免 PASS / ≠ 真机 PASS）；`D1–D8` 未执行不计 PASS；D9–D12/A1 `NOT_RUN`；GUI/UX/a11y 人工 8 项 `PENDING`；`pickLatestTarball` 符号链接 skip ×1；`check-text` 487 WARN 历史基线。

## 4. 下一步
- v2.10.6 预备任务（无人值守，隔离 worktree）：任务 1 doctor-rescue 并发脆阈值修复 + 独立 Agy tester 验收；任务 2 机器名大小写重复根因只读调查；任务 3 Track B 最小方案只读调研；任务 4 文档卫生与旧 worktree 只读盘点。
