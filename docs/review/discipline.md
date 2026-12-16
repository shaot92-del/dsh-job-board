# dsh-job-board 工程纪律（不变量台账）

> 这份文件不是决心书，是**可执行检查的索引**。每条不变量都指向一个能在 `npm run gate`
> 或 `npm run smoke` 里跑红的检查；新增代码如果让某条失去检查，gate 就要红。

## 为什么要有它

2026-11-24 到 11-28 这段，同一个类别的错误反复出现（team 块被清空 → agentAllowlist 被清空 →
fix-allowlist 把 boardUrl/token 删光；看门狗自注销 → 重启脚本自注销）。每次都「按报告修了
点名的那一个」，下一次换个脚本又犯。根因不是单点 bug，是**验证的对象错了**：
用「文件里有这行 / 测试名存在 / gate 单次绿」这种存在性证据，去验收一个行为性缺陷。

## 不变量 → 检查

| # | 不变量 | 历史事故 | 可执行检查 |
|---|---|---|---|
| I-1 | 重写 YAML 必须保留未识别键、嵌套列表和原有缩进；每个写 YAML 的脚本必须有 4 空格用例或显式登记为缺口 | team 块丢失；agentAllowlist 清空；fix-allowlist 删键 | `test/worker/yaml-writers.test.mjs`（注册表：新写入者不登记就红） |
| I-2 | 任何会停进程/删任务的操作，不得作用于「执行它的那条进程链」；安装器不得在自身调用栈里 `StopDsh` | upgrade-worker 两次把 DSH 杀掉、安装中断 | 部署脚本静态断言（`upgrade-worker` 的 `-StopDsh` 仅非 DryRun；安装器不得自行杀宿主）+ `deploy-defaults` |
| I-3 | 计划任务/常驻守护进程必须在真实 Task Scheduler 里活到第一次有效动作；启动期不得自注销自己的任务 | P1-A：helper 第 5 行自注销，60s 复查永远到不了 | `scripts/rescue-lifecycle-smoke.mjs`（20 秒断言任务仍 `Running`，进 `npm run smoke`） |
| I-4 | 共享盘镜像清单从「被引用关系」推导，不靠人手抄 | `restart-guard.ps1` 没进 `MIRRORED_SCRIPTS` | `test/worker/mirror-closure.test.mjs`（引用闭包 ⊆ 镜像清单） |
| I-5 | 关键失败模式必须有命名用例兜底；删用例与加用例不能互相抵消 | `install-manifest.test.mjs` 从 9 条删到 4 条，总数还涨了 | `test/required-cases.json` + `test/worker/test-inventory.test.mjs` |
| I-6 | 「门禁单次全绿」不算证据；放行前必须连续 3 次全绿 | flaky：单跑必过、并发偶发 633/634 | `npm run gate:stable`（3 次，任一失败即非 0） |
| I-7 | P1 闭环必须附「修前失败、修后通过」的可执行复现；grep/测试名/单次绿不算 | 2.8.10 判「可发」但看门狗生产不可达 | 外审请求模板 + 主控回执模板（见下） |
| I-8 | 真机未验不 tag、不 publish；先上车后验收的顺序不允许 | 2.8.0 曾建议打 tag；2.8.10 未验就判可发 | 发布前检查清单（本文末） |
| I-9 | 授权/审批类判定必须由执行侧从可信来源（看板任务原文、本机配置）重算；不得接受调用方自报的凭据、指纹或哈希。负向用例必须包含「伪造来源」场景，而不是只测形状 | 2.8.16 面板审批直接落盘调用方给的 `fp`；note 可由提交者写 → 良性任务骗一次批准即可放行恶意 goal | 审批/授权路径的「修前失败」反例（伪造 fp 不得授权、终态/非 agent 任务不得审批）+ 外审回执逐条核对 |
| I-10 | 收尾与维护期防 P0/P1 十条红线（版本四处同步、零幽灵脚本、D4 跨机隔离、双板对齐、远程 `config-set` 5 键冻结、fail-closed 默认、UI session 不被覆盖、资源有界、CI/prepublish 强绑定、测试台账防萎缩） | 2.8.24 上架前外审暴露 4 条 P1 + 9 条同类面漏网 | `scripts/check-maintenance-rules.mjs`（`MR-01` ~ `MR-10`，进 `npm run gate`）+ `docs/maintenance-rules.md` |

## 提示词闸不是文件沙箱（v2.8.15 G-03）

`lib/worker/agent-gate.js` 的 `dsh-home` / `token-in-prompt` 等规则是**启发式提示词闸**，
不是文件沙箱：规则只做归一化后的字符串匹配，编码、换行、未列出的写法始终可能绕过。
`.dsh*` / `.dsh?` / `.dsh[` 等 glob 形态已纳入规则，但不要把它当成「agent 读不到 .dsh」的保证。
真正的边界是：谁能提交任务 + preset 授予了哪些工具 + `allowedRoots` + 本机审批。

## 新增检查的顺序（谁改代码谁付检查）

1. 新增「写 YAML」的脚本 → 必须登记进 `yaml-writers` 注册表，并给它一个 4 空格 fixture；
   没有 fixture 就登记为 `gap`（带原因），并在下一个版本内补上。
2. 新增「被其它部署脚本引用」的文件 → 自动被 `mirror-closure` 要求进镜像清单。
3. 新增/改写关键失败模式 → 在 `required-cases.json` 里加一条命名用例；删除时同步删条目
   （两者一起消失才算有意为之）。
4. 任何计划任务入口 → 必须有生命周期 smoke；新增入口不做真实任务跑一遍，不算完成。

## 主控的汇报口径

- 不说「已修复」，说「修前：<命令> → <输出>；修后：<命令> → <输出>」。
- 不给「grep 到 X 处」当作行为证明；grep 只能用来定位。
- 每次放行前附：`gate:stable` 三次日志、`smoke` 输出、真机证据（若涉及副机）。

## 发布前检查清单（缺一不可）

- [ ] `npm run gate:stable` 3× 全绿，日志留档
- [ ] `npm run smoke` 全绿（含 `rescue-lifecycle-smoke`）
- [ ] `git status` 干净；`npm pack` 的文件数与 CHANGELOG 一致
- [ ] worker-1 真机：版本、实例号、看门狗任务 `State=Running` 且 60s 复查日志存在
- [ ] `git push` / tag / `npm publish` 由用户明确授权
