# 面板 UI 与无障碍指南（v2.10.3）

> 适用版本：`@wfcj/dsh-job-board` v2.10.3（`lib/client.js`，`CLIENT_VERSION='2.10.3'`）；文档日期：2026-12-19。
> 文档性质：源码仓库内的 UI 信息架构、交互、主题/对比度、键盘/焦点/无障碍、反馈状态、窄屏/桌宠规范与验收清单。**不是**“已通过真实 GUI/读屏验收”的证明。
> 事实来源：`lib/client.js`（内联 CSS、组件渲染、事件处理、localStorage 键）、`lib/index.js`（doctor/update-check/summary 等数据源）、`scripts/client-render-smoke.mjs`、`test/worker/console-update-notice.test.mjs`、`test/worker/recheck-p2-fixes.test.mjs`、`test/worker/panel-error-boundary.test.mjs`。仓库外审复盘与 `docs/ui-2.7.4/design.md`（历史评估卡设计）仅作背景参考。

## 0. 状态口径（先读）

- **已实现（代码事实）**：下文标注的实现项均可在 `lib/client.js` / `lib/index.js` 找到对应代码；仅说明“存在该行为”，不自动等于“体验合格”。
- **自动测试覆盖**：`scripts/client-render-smoke.mjs`（含 TA-44/TA-45 无障碍与容器响应式断言）；`test/worker/console-update-notice.test.mjs`（CU-01～CU-04，其中 CU-04 为无头浏览器 1366×768 布局回归）；`test/worker/recheck-p2-fixes.test.mjs`（R1 桌宠键盘、R3 浅色桌宠信息文字与芯片对比度）；`test/worker/panel-error-boundary.test.mjs`（EB-01/EB-02）。本工作树本轮只做文档修改，未重跑上述全部 UI 测试；引用其覆盖范围不代表已在本轮通过。
- **待验收 / 未验证**：真实 DSH Web GUI 中的渲染、多视口与移动窄屏、浅色/深色全量页面、200% 缩放/大字号、屏幕阅读器（NVDA/讲述人/VoiceOver）、真实键盘全流程、产品任务级可用性（发现性、理解成本、错误恢复、视觉层级）与性能；以及下文 §8 列出的已知缺口。**截至本文档时点，真实 DSH GUI / 读屏 / 多视口 / 产品签收尚未完成，不得对外宣称“体验已全面验收”。**

## 1. 信息架构（面板区块自上而下）

| 区块 | 内容与操作 | 代码事实 / 备注 |
| --- | --- | --- |
| 根容器 | `.dsb-root[data-theme][role="region"][aria-label="多机调度台"]`，`container-type: inline-size`，`--dsb-fs` 控制字号 | 主题 `dark` / `light`；字号三档 16/18/20px（`dsh-board-fs`） |
| 顶部头部 `.dsb-head` | 品牌：`h1.dsb-title`「多机调度台」+ 常显版本徽标 `button.dsb-pill.dsb-v`（`插件 vX`，可带 `→ 磁盘 vY` / `↑ vZ`）+ 副标题「dsh-job-board · N 台副机在线」；计数 pill：待办/进行/完成/打回；操作区：更新时间 pill、主题切换（`☀/☾`，`aria-pressed`）、`字号+`、`省行:开/关`（`aria-pressed`，记忆 `dsh-board-merge-entry`）、桌宠显示切换（`aria-pressed`，记忆 `dsh-board-pet-hidden-v2`）、`能力探测`、`压测`、`改名`、`评估`、`📱`（扫码配对，`aria-label`，solo 或无 LAN/无 admin 时禁用并给 title 原因）、`刷新` | 头部三组在窄宽下整组换行（`.dsb-brand` / `.dsb-meta` / `.dsb-acts`） |
| 自检 banner（doctor） | 30 秒轮询 `/doctor`；只显示 `warn/error` 级检查项（错误用 `✕`、警告用 `!`，不单靠颜色）；有明细且自检可达时提供「收起 ▴」，折叠记忆 `dsh-doctor-collapsed-v1`，折叠为单行摘要（含错误/警告计数与运行版本、磁盘版本、角色）；真正不可用（`doctor.ok===false && !doctor.version`）强制展开且无收起按钮 | 有错误但自检可达时仍允许收起（v2.9.7 修复） |
| 更新提示 banner + 升级指引 | 有新版本时显示横幅「发现新版本 v…（当前运行 v…）：控制台不会自动覆盖安装…」+「查看升级指引」按钮；点击版本徽标或横幅按钮打开内联非模态面板 `#dsb-update-guide-panel`（`role="region"`、`aria-labelledby`）：当前运行版本 / 最新版本 / 磁盘已安装版本（不一致提示重启）、三条升级路径、`复制升级命令`、`重新检查更新`、`关闭`、复制结果 `role="status" aria-live="polite"` | 面板 `flex:0 0 auto; maxHeight:none; overflow:visible` 以防桌面视口被压扁或内部滚动裁切；重新检查只触发 GET 自检，不 POST；`Esc`/关闭焦点回位由 `openUpdateGuide` 记录触发元素实现 |
| 通知条 | `notice`（`role="status" aria-live="polite"`，带「知道了」）；`error`（连接/摘要失败，`role="alert" aria-live="assertive"`，带「重试」）；`actErr`（动作失败，alert，带「知道了」） | 错误文案对常见原因做人话映射（见 §6） |
| 工作能力评估 / 能力卡编辑（内联） | 未评估时显示工作能力评估卡（loading/error/重试/关闭，结果按能力摘要缓存在 localStorage `dsh-assess-done-v1`）；头部「能力探测」完成后进入内联能力卡编辑区：逐模型标签编辑、部署位置下拉（本机/局域网/云端/未定）、角色按钮（主职/副职/仅空闲/不接）、「允许高风险任务使用未验证模型」复选框、「保存能力卡 / 取消」；超过 3 个模型时折叠其余并可展开 | 保存走 `/api/board/ui/caps-apply`；失败 notice；按钮 `aria-label` 见源码 |
| 机器区 | 标题「机器 · N 台」+「收起机器卡/展开机器卡」（记忆 `dsh-board-machines-collapsed`；存在稳定性风险时强制展开并提示）；卡片网格 `.dsb-mach-grid`：在线状态、当前任务、能力徽章（内存/CPU/磁盘/开机时长/更新时间）、v2 能力卡摘要（CPU/内存/GPU/编码器/模型数/角色/允许未验证高风险/稳定性）、适配分与 ETA 原因；点击卡片打开机器详情弹窗（主面板机器卡当前只有 `onClick`，未设键盘/role，见 §4.2 缺口）；面板其余位置展示「节点 N/M」状态 pill 行 | 历史版本固定 `maxHeight` 内层裁切已移除（TA-44 UI-4）；机器卡在 1100px 以下单列堆叠 |
| 一句话派工条 `.dsb-filt` | 输入框（placeholder「一句话派工：写清目标，回车或点『派工』选机器」，`aria-label="一句话派工目标"`）+「派工」按钮（goal 为空禁用；回车打开派工弹窗） | 打开弹窗时重置上轮选择、以最新快照复核在线机器 |
| 任务筛选/搜索/清理条 | 视图按钮：未完成（`active`）/已完成（`done`）/全部（`all`）/打回（`bad`），带计数与 `aria-pressed`；搜索框（`aria-label="搜索任务（标题 / 备注 / 机器）"`）；「清理 N」危险按钮（仅对 `CLEANABLE = queued/stale/failed/blocked` 计数，`running/claimed` 永不入列） | 「已完成」视图按完成时间倒序，若服务端截断显示提示；视图定义：未完成=除 done/归档外全部，全部=一条不漏，打回=blocked+failed |
| 任务列表 `.dsb-main` | 每行：任务短 id（900px 以下隐藏）、标题（`role="button" tabIndex=0 aria-expanded`，`Enter`/`Space` 展开/收起）、状态 tag、机器 tag（显示别名，title 露节点 id）、更新时间/完成时间 tag、note 摘要（失败时前置「诊断：…」）、右侧快捷动作（按状态条件出现：批准并执行/认领/完成/打回）；展开详情：状态/机器/模型/时间、结果、回答、模式、远端任务、占位、目标、进度、产物+复制路径、诊断、复制 JSON、产物路径输入、打回原因输入、交付（带产物）/打回并留原因/重派；超过默认条数时提供「显示更多（+100）」「显示全部」 | 「完成」「打回」快捷按钮有 `window.confirm`（打回缺原因用 `window.prompt` 要求必填）；终态任务禁用再次交付/打回，失败任务提示先重派；空态/加载/离线文案见 §6 |
| 空态/更多 | `.dsb-empty`：`加载中…`、`板子连不上`、`没有匹配「关键词」的任务`、`还没有已完成的任务`、`没有被打回的任务`、`没有任务` | `error` 优先于 `data === null` |
| 桌宠 `.dsbp` | 固定悬浮立绘（`/api/board/ui/pet.png`）、状态气泡（整体状态、忙碌/离线机器、计数芯片）、收起悬浮条 `.dsbp-strip`；可拖、双击换尺寸（三档）、右键折叠/展开、`Enter`/`Space` 切换气泡、`Esc` 收起、头部按钮显示/隐藏 | 详见 §8；浅色主题只覆盖气泡与状态芯片，收起悬浮条仍为深色（已知范围） |

### 弹窗

| 弹窗 | 触发 | 关键内容 | 焦点 / 键盘 |
| --- | --- | --- | --- |
| 派工弹窗 | 「派工」按钮/回车 | 机器卡选择（离线不可选，键盘 `Enter`/`Space` + `aria-pressed`）、模式 `agent`（默认）/`exec`/`maint`（只读诊断或签名写动作）、模型下拉（机器上报清单/自动交集/默认）、`maint` 时显示 goal JSON、`票据（maint_ticket）` 输入与「复制主控公钥」（复制公钥与指纹，不含私钥）、`预览改动`（仅 config-set 可解析时显示）、确认派工（无在线副机或选择禁用） | `role="dialog" aria-modal="true" aria-labelledby` 挂在 `.dsb-card`；Tab 焦点陷阱 + Esc 关闭 + 关闭后焦点回位；同步锁防重复派发；写动词缺票前端拦截 |
| 清理确认弹窗 | 「清理 N」 | 将清理条数/状态分布/被认领数讲清；进度条；清理期间先暂停 Host 调度并核对 `paused`/`stopped`，已被认领的 queued 先 `untake`，running/claimed 跳过；结束/失败都恢复调度（`ms=0`） | `role="dialog" aria-modal="true" aria-label="清理未完成的历史任务"`；Tab 陷阱 + Esc（清理中 `closeClean` 自带守卫）+ 初始焦点/焦点回位 |
| 机器详情弹窗（只读） | 点机器卡 | 机器名/CPU/内存/GPU/OS、编码器列表、模型列表（id、实测/已声明/推测、location、tags）、稳定性摘要（TDR/蓝屏/WHEA/上次压测）、关闭 | `role="dialog" aria-modal="true" aria-label="机器详情"`；打开聚焦首个可聚焦元素、Tab 陷阱 + Esc + 焦点回位 |
| 能力探测弹窗 | 头部「能力探测」 | 本机工作负载小样本（checkbox 每项带 `aria-label`，约 40–90 秒），结果写本机能力卡；可关闭继续后台跑、重新探测；完成后在内联能力卡编辑区确认标签/角色后保存 | `role="dialog" aria-modal="true" aria-labelledby="dsb-wl-title"`；焦点陷阱/Esc/回位 |
| 稳定性压测弹窗 | 头部「压测」 | 快速 3 分钟/标准 10 分钟/深度 60 分钟单选项（`aria-label`），提示老硬件风险，可「取消压测」；结果显示温度/漂移/原因/是否写入能力卡 | `role="dialog" aria-modal="true" aria-labelledby="dsb-stress-title"`；焦点陷阱/Esc/回位 |
| 手机扫码配对弹窗 | 头部 `📱` | 角色选择（operator 读全板+建单 / viewer 只读全板，`aria-label="配对角色"`）；多 LAN IP 下拉（`aria-label="局域网地址"`）；180×180 二维码（`alt="配对二维码"`）；板子地址、配对码、只读凭据掩码框（显示 `****************`，`aria-label="派生凭据掩码"`，**非真实密码字段**）、倒计时；`pairErr`（`role="alert" aria-live="assertive"`）、`pairNotice`（`role="status" aria-live="polite"`）；过期/失败给提示；「换一张」/关闭 | `role="dialog" aria-modal="true" aria-labelledby="dsb-pair-title"`；焦点陷阱/Esc/回位；solo/无 admin/无 LAN 时 `📱` 禁用给 title；提示框对剩余 >3 秒且角色/IP 未变的码复用，避免连点耗尽 5 个活跃码 |

> 所有弹窗的 `role="dialog"` 都挂在内部 `.dsb-card` 而非遮罩 `.dsb-modal`（TA-45 断言，共 6 处）；表单控件（9 处）均带 `aria-label`。

## 2. 关键任务流程与反馈

### 2.1 发现并执行升级（核心修复）

1. **发现**：`doctor.updateAvailable && latestVersion && version` 时，头部版本徽标显示 `↑ vX`，下方出现提示横幅；徽标 `title` / `aria-label` 同时说明当前版本、最新版本与「点击查看升级指引」，徽标带 `aria-expanded` 与 `aria-controls="dsb-update-guide-panel"`。
2. **展开**：鼠标点击或聚焦后 `Enter`/`Space` → `openUpdateGuide(triggerEl)` 记录触发元素、展开内联面板并把焦点移入面板首个可聚焦控件；横幅按钮「查看升级指引」同样展开。
3. **阅读与操作**：面板显示运行版本 vs 最新版本（有 `verSkew` 时追加磁盘版本与「重启 DSH 后生效」）；三条路径（DSH 原生 / CLI 通用 profile 占位命令 / GitHub Releases 外链）；「复制升级命令」使用 `navigator.clipboard.writeText`，成功/失败（含浏览器不支持）都以 `role="status" aria-live="polite"` 文本反馈；「重新检查更新」只 `setTick` 触发 GET 自检，不发送 POST、不安装任何东西；外链 `target="_blank" rel="noopener noreferrer"`。
4. **关闭与恢复**：`Esc`、`关闭` 按钮或触发逻辑收起面板，焦点回到触发按钮（`updateTriggerRef` / 展开前的 `document.activeElement`）。
5. **边界**：无更新时点击徽标仅重取自检；自检离线时徽标显示「（自检离线）」、点击仍重取；更新检查失败不新增打扰式错误（Host 缓存失败 60 秒）。
6. **待验收项**：面板复用 `makeDialogKeyHandler` 做 Tab 焦点循环（非模态但陷阱），需在真实浏览器判断是否困住键盘用户；CU-04 仅覆盖 1366×768 一种无头视口，其他视口/缩放/读屏待验。

### 2.2 派工

- 打开弹窗时清空旧选择并按最新快照计算机器卡；离线机器不可选（`setNetErr('… 当前离线，不能派工')`）；切换机器清掉不兼容模型；无在线副机时确认按钮禁用并有 title 原因。
- `maint` 写动词前端先检查票据非空；「预览改动」调 `/api/board/ui/config-diff`（只反映 Host 本机配置，提示远程实际写目标副机）；派发前用同步 ref 锁 + 最新快照复核目标机仍在线，防连点重复建单；派发失败把板子返回的 reason/状态码转成可读提示（`failureHint`）。
- 派发成功后任务出现于列表（`dispatch:'auto'`），由目标机 `workerMode:'on'` 的内置 worker 认领。

### 2.3 任务操作

- 行标题 `Enter`/`Space` 切换展开；快捷按钮按状态显示；「完成」需确认（无产物）；「打回」需 `window.confirm` 并在备注为空时 `window.prompt` 要求原因；失败/阻塞/被取代任务出现「重派」；`agentApprovalRequired(task)` 仅认结构化 `task.reason === 'agent-approval-required'`（不靠 note 子串），显示「批准并执行」（带 `approvalBusy` + `approvalLock` 防重入，失败回执 `kind` 为 pending/failure 时给出提示）。
- 展开详情里的「复制路径」「复制 JSON」有剪贴板失败回退（textarea+`execCommand`）与 notice 反馈；复制的是当前快照，字段可能被服务端截断（文案已说明）。

### 2.4 清理

- 只清 `CLEANABLE` 状态；`running/claimed` 永不处理，已被认领的 `queued` 先 `untake` 再归档为 `superseded`。清理前暂停 Host 调度（最长 10 分钟自动过期），暂停接口失败或 `paused !== true` 时中止并不归档任何任务；进度条显示已处理/总数；结束或中断都恢复调度并给出成功/跳过/失败汇总；被中断时未完成任务保持原状。

## 3. 视觉系统、主题与对比度

### 3.1 令牌

根容器使用 DSH 宿主别名变量（`--dsw-alias-*`）并带深色回退；`data-theme="dark|light"` 切换到插件自带调色板：

| 语义令牌 | dark | light |
| --- | --- | --- |
| `--dsb-bg` / `--dsb-bg1` / `--dsb-bg2` | `#161b22` / `#0d1117` / `#21262d` | `#f6f8fa` / `#ffffff` / `#eaeef2` |
| `--dsb-bd` / `--dsb-bd2` | `#30363d` / `#3d444d` | `#d0d7de` / `#afb8c1` |
| `--dsb-fg` / `--dsb-fg2` | `#e6edf3` / `#adbac7` | `#1f2328` / `#656d76` |
| `--dsb-accent` / `--dsb-ok` / `--dsb-warn` / `--dsb-bad` | `#58a6ff` / `#3fb950` / `#d29922` / `#f85149` | `#0969da` / `#1a7f37` / `#7a4f00` / `#a40e26` |

- 状态 pill / tag：待办（q，黄）、进行中/已认领（run，蓝）、完成（ok，绿）、卡住/失败（bad，红）、被取代/已取消（off，灰）；浅色主题对 pill（`.dsb-q/.dsb-r/.dsb-d/.dsb-b`）、tag（`.st-ok/.st-run/.st-q/.st-bad`）与桌宠芯片有专门浅色覆盖；不允许只用颜色传达状态（都带文字标签）。
- 主题初始化：读 `localStorage['dsh-board-theme']`；无保存值时若 `prefers-color-scheme: light` 则 `light`，否则 `dark`；切换时写 localStorage 并派发 `dsh-board-theme-change` 事件供桌宠同步。
- 字号：`字号+` 在 16/18/20px 循环，写 `dsh-board-fs`，根容器以 `--dsb-fs` 驱动 `calc(var(--dsb-fs) - npx)` 派生字号。
- 已知对比度控制：浅色主题中信息性文本 `opacity:1` 或 ≥0.78，禁用态保留 `.45`、装饰态除外；R3 测试断言桌宠浅色 `.dsbp-chip*` 文本与背景 WCAG 对比度 ≥4.5:1、信息文字 opacity ≥0.78。**已知缺口**：离线机器相关提示存在 `opacity: .5` 的低对比表达（外审复盘列为待修/待核实，本版未修改）；未做全站 axe/WCAG 对比度审计。

### 3.2 动效与装饰

- 当前未实现 `prefers-reduced-motion` 媒体查询（外审复盘列为待办）；面板主要使用静态样式与状态切换，若后续加入过渡动画须同时补 reduced-motion 降级。
- 压测/探测等长任务用文字状态（“压测中…”“探测中…”）与禁用态表达，不依赖 spinner。

## 4. 键盘、焦点与无障碍

### 4.1 已实现

- **全局焦点环**：`.dsb-root :focus-visible{outline:2px solid var(--dsb-accent); outline-offset:2px}`；输入类 `.dsb-input` 聚焦态有边框/阴影（去掉浏览器默认 outline 但提供可见替代）。
- **弹窗通用辅助** `makeDialogKeyHandler(ref, onClose)`：`Esc` 关闭（阻止冒泡）、`Tab`/`Shift+Tab` 在 `.dsb-card` 内可用控件（button/select/input/textarea/a[href]/tabindex≥0）之间循环；打开时聚焦首个可聚焦元素（无则聚焦卡片 `tabIndex:-1`）；卸载/关闭时恢复打开前焦点。用于派工、清理、机器详情、能力探测、压测、扫码配对与升级指引（升级指引的陷阱行为见待验收项）。
- **键盘可达**：任务标题 `role="button" tabIndex=0 aria-expanded` + `Enter`/`Space`；派工弹窗机器卡 `role`/`tabIndex=0` + `Enter`/`Space` + `aria-pressed`；桌宠 `tabIndex=0` + `Enter`/`Space`/`Esc` + `aria-label`（“大肥鱼桌宠：回车或空格切换状态气泡，Esc 收起”）；版本徽标为原生 `<button type="button">` 且额外显式处理 `Enter`/`Space`。
- **状态通知**：`error` / `actErr` / `pairErr` 使用 `role="alert" aria-live="assertive"`；`notice` / `pairNotice` / 更新复制结果使用 `role="status" aria-live="polite"`；按钮切换态用 `aria-pressed` / `aria-expanded`。
- **名称与角色**：根 `role="region" aria-label="多机调度台"`；主标题 `h1.dsb-title`；6 处 `role="dialog" aria-modal="true"` 带 `aria-labelledby` 或 `aria-label`；9 处表单控件带 `aria-label`；配对二维码 `alt="配对二维码"`；图标按钮（主题、桌宠、手机扫码）有 `aria-label`。
- **折叠记忆**：doctor 折叠（`dsh-doctor-collapsed-v1`）、机器卡折叠（`dsh-board-machines-collapsed`）、桌宠隐藏/折叠/位置/尺寸均有本地记忆；localStorage 不可用时优雅降级（`try/catch`）。

### 4.2 已知缺口 / 待验证

| 项 | 现状 | 要求 |
| --- | --- | --- |
| 升级指引 Tab 焦点循环 | 非模态内联 panel 复用对话框 Tab 陷阱（`onKeyDown: makeDialogKeyHandler(updateDialogRef, closeUpdateGuide)`） | 真实浏览器验证键盘用户能否离开面板；评估改为不陷阱（仅保留 Esc/焦点回位）或显式对话框语义 |
| 主面板机器卡键盘可达性 | 机器卡 `div.dsb-mach` 仅绑定 `onClick`，无 `role`/`tabIndex`/`onKeyDown`；只有派工弹窗内的机器卡做了 Enter/Space/`aria-pressed` | 建议补键盘触发与读屏名称；真实 GUI 验收时记录 |
| 任务行可展开标题 | 用 `span/div role="button" tabIndex=0` 而非原生 `<button>` | 用读屏验证角色、展开状态、可操作名称；嵌套按钮/可点击区域语义需复查 |
| 配对弹窗「凭据掩码」 | 只读 `<input type="password" value="****************">` 展示固定星号，不是真实凭据 | 读屏/产品复核是否会被误读为密码输入；考虑改为纯文本 `<code>` 或明确说明 |
| 触摸目标尺寸 | `.dsb-btn` `min-height: 28px`（部分小按钮更小）；旧设计文档声称 ≥44px 与当前 CSS 不符 | 按 WCAG 2.5.8（至少 24×24 CSS px）/移动端最佳实践 44px 评估并补测；勿沿用旧文档数字 |
| 离线/低对比文本 | 部分离线提示 `opacity: .5` | 提升对比度或改用边框/图标+文字表达，跑对比度审计 |
| 减弱动效 | 无 `prefers-reduced-motion` | 若保留任何动效/滚动动画，增加降级规则 |
| 读屏整体可用性 | 未做真实 NVDA/讲述人/VoiceOver 走查 | 按 §7 清单逐项记录；自动 DOM 断言不能替代 |

## 5. 加载、空态、离线与错误反馈

| 场景 | 表现 | 恢复路径 |
| --- | --- | --- |
| 首次加载（无数据且无错） | 任务列表显示 `加载中…`；机器区不渲染 0 台提示（`data === null` 判断） | 自动 8 秒刷新或「刷新」 |
| 板子连不上 / 摘要失败 | `error` alert（`role="alert" aria-live="assertive"`）+「重试」按钮；列表空态显示「板子连不上」；节点状态行显示 `netErr` | 点「重试」或 `setTick` 立即重取 |
| 板子不可达但旧数据仍在 | 顶部 `updatedAgeSec` 显示「更新 …前」，时钟/更新时间 pill 保留最近状态；网络错误条独立显示 | 恢复后自动刷新 |
| 空数据 | `data !== null && machines.length === 0` 时给出「机器 · 0 台 —— 尚未检测到副机在线。单机接单可在配置里设 workerMode: on；多机请在副机安装…」 | 按提示配置 worker 或 token |
| 无匹配搜索/各视图空 | 对应空态文案（见 §1） | 清空搜索/切换视图 |
| 动作失败（claim/交付/打回/派发等） | `actErr` alert +「知道了」；派发错误按 reason 映射为可操作中文（票据过期/重放/绑定不符、缺工作根目录、板子包缺失、DSH 启动失败等） | 修正后重试；网络抖动可点重试 |
| 自检异常 | 有 warn/error 时 doctor 横幅显示明细（错误/警告计数 + 诊断文案）；可达但含错误可收起；真正不可用（接口失败/未加载）强制展开显示「自检不可用：…」并无收起按钮 | 按 hint 修复后自动/手动重取 |
| 畸形 `/summary` 回包 | `normalizeSummaryPayload` 把非数组 `tasks/machines`、`null` 项、`nodeModels` 非法项归一为空/合法结构，避免渲染崩 | 自动恢复；不显示半坏数据 |
| 面板渲染异常 | `PanelSafe`（真实 React 类 `ErrorBoundary`）捕获并渲染 `.dsb-panel-err`（`role="alert" aria-live="assertive"`）占位、附「诊断摘要：window.__dsbCrash」而非整槽白屏 | 刷新/修复数据后恢复；`window.__dsbCrash` 记录错误信息 |
| 复制成功/失败 | `notice` 或 `role="status"` 文案提示「已复制…」「复制失败：…（浏览器拒绝/当前环境不支持…）」 | 可手动全选文本复制（如公钥 textarea、升级命令 code） |
| 更新检查失败/离线 | Host 静默缓存错误 60 秒，不弹错误；面板保持上次已知版本或仅显示「自检离线」；点击徽标只重试 GET 自检 | 网络恢复后 10 分钟/点徽标重试 |
| 长任务/进行中 | 按钮显示「派发中…」「清理中…」「保存中…」「批准中…」「预览中…」「取公钥…」「探测中…」「压测中…」等并禁用防重入；结果 notice/弹窗内结果区展示 | 完成后自动解除；失败保留错误提示 |

## 6. 文案与诊断映射

- 状态标签固定映射：`queued 待办`、`claimed 已认领`、`running 进行中`、`stale 超时`、`done 完成`、`blocked 卡住`、`failed 失败`、`superseded 被取代`、`cancelled 已取消`（最后一项主要用于历史兼容展示）。
- 失败诊断 `failureHint(note)` 优先从 note 的最后一个 `error=` 之后取详情，按常见原因给可操作中文（如 `maint-ticket-expired` → 票据过期重新签发；`maint-ticket-replayed` → 票据已用过；`cwd-root-unset` → 配 `execCwdRoot`；`agent-not-allowlisted` → 检查目标机 allowlist 等）。结构化程序分支以 `task.reason` 为准，不靠 note 子串猜状态（审批按钮只认证 `task.reason`）。
- 面板不显示 token/密钥/ticket 原文；维护票据输入框 `type` 为普通文本但 `aria-label="维护写票据（maint_ticket）"`，提示“写动词必填；只读动词可空”；公钥可复制但不显示私钥路径。
- 颜色、emoji（☀/☾/📱/🔴 等）均有文字或 `aria-label` 兜底，不单独承载唯一语义。

## 7. 响应式、窄屏与桌宠

### 7.1 断点（`lib/client.js` 内联 CSS，按源码实际值）

| 断点 | 规则 |
| --- | --- |
| `max-width: 1240px`（media） | 头部缩小间隙与按钮/pill 内边距 |
| `max-width: 980px`（media 与 `@container`） | 隐藏副标题 `.dsb-sub`；`.dsb-acts` 整行靠右换行 |
| `max-width: 1100px`（media 与 `@container`） | 布局由 flex 固定高度改为整页滚动：`.dsb-root{display:block;height:100%;overflow:auto}`；头部/筛选条 `flex:none`；主区 `flex:none; overflow:visible`；机器卡单列纵向堆叠、去掉固定 `max-height` 裁切、宽度 100%；任务列表不再被压缩为 0 高（历史 1024/800/375 宽 bug 已修） |
| `max-width: 900px`（media 与 `@container`） | 隐藏任务短 id 列 `.dsb-col-id`；行内边距/间距缩小；标题允许省略号收缩 |
| `max-width: 640px`（media 与 `@container`） | 弹窗顶部对齐、`padding:8px`，`.dsb-card` 宽 100%、`max-height: calc(100vh - 16px)`、内部 `overflow:auto`；任务行 padding 缩小、动作区换行 |

- 根容器设置 `container-type: inline-size`，面板嵌入 DSH 侧栏/窄容器时 `@container` 规则生效（与视口 media 规则成对维护，TA-44 UI-3 断言）。
- 推荐验收视口（至少覆盖，不代表已通过）：桌面 1366×768、1280×720、1024×768；窄屏 768×1024、390×844（或 375×667）；字体缩放 200% / 浏览器缩放 200%；浅色与深色分别检查。

### 7.2 桌宠

- **元素**：`#dsb-pet-root` / `.dsbp`；三档尺寸 `[[96,128],[134,180],[176,236]]`（localStorage `dsh-board-pet-size`）；位置 `left/top` 记忆 `dsh-board-pet-pos`；隐藏标记 `dsh-board-pet-hidden-v2`；折叠标记 `dsh-board-pet-collapsed`。
- **鼠标/触摸**：指针按下拖动（`pointerdown`/`pointermove`/`pointerup`，位置夹在视口内并记忆）；双击循环三档尺寸；右键折叠/展开成悬浮条；头部 `🐟` 按钮显示/隐藏；悬停显示气泡，移出延迟收起。
- **键盘**：根元素 `tabIndex=0`，`Enter`/`Space` 切换气泡、`Esc` 收起；`aria-label` 写明操作；收起后悬浮条仍可点击/键盘展开。
- **主题**：`resolvePetTheme()` 优先读 `dsh-board-theme`，否则按 `prefers-color-scheme: light`，默认 `dark`；监听 `dsh-board-theme-change` 自定义事件切换 `data-theme`。浅色主题覆盖气泡（`.dsbp-bubble`）与状态芯片（`.dsbp-chip.q/r/b/d`）；收起悬浮条 `.dsbp-strip` 保持深色是已知范围（不得对外宣称“全部跟随主题”）。
- **内容**：气泡头部状态来自 `petState`（连不上/全部离线/忙碌/空闲等）、离线/忙碌机器摘要、计数芯片（待办/进行/风险/失败等）；仅文本渲染，不解析 HTML。
- **生命周期**：卸载时移除事件监听与定时器（`disposePet`），`window.__dsbCrash` / merge entry 定时器清理；气泡/拖拽事件与面板 `省行`/桌宠显示按钮联动。

## 8. 验收清单（真实 GUI / 多视口 / 读屏 / 键盘）

> 使用说明：下表 **状态列在当前分支一律为「待验收」或「未验证」**（本工作树只改文档，未操作真实 DSH GUI）。验收时由产品/设计负责人或指定 tester 在真实 DSH Web GUI（非静态 HTML、非仅 JSDOM/无头单视口）逐项执行，保留截图/DOM 可访问性树/录屏/命令日志并写明视口、主题、缩放、浏览器版本与结论。

### A. 真实 DSH GUI 与多视口 / 主题

- [ ] 在真实 DSH Web GUI 打开「多机调度台」，确认插件已加载、面板非占位/非崩溃；记录 DSH 版本、浏览器、OS。状态：待验收。
- [ ] 1366×768、1280×720、1024×768、768×1024、390×844（或 375×667）分别检查：无横向滚动条、无关键信息被裁（机器卡内存/磁盘、任务行状态/机器/时间/操作、弹窗按钮在视口内）；1100px 以下整页滚动且任务列表可见、机器卡单列。状态：待验收。
- [ ] 浅色与深色主题分别检查全部区块（头部、doctor/更新横幅、机器卡、任务行、详情、六个弹窗、桌宠气泡/悬浮条）；检查文字/按钮/错误/禁用态对比度（可用 axe 或人工色值计算）；记录已知的离线 opacity、桌宠收起条深色等遗留。状态：待验收。
- [ ] 字号三档 16/18/20px 与浏览器/系统 200% 缩放：文本不截断关键操作、不重叠、弹窗仍可滚动到确认/取消按钮。状态：待验收。
- [ ] 系统开启「减弱动态效果」无异常动画/滚动（当前代码无 reduced-motion 规则，记为缺口）。状态：未验证。

### B. 键盘全流程

- [ ] 只用键盘 Tab/Shift+Tab 遍历头部操作、筛选、任务列表、展开/收起任务、填写产物/原因并交付/打回；焦点环始终可见。状态：待验收。
- [ ] 打开/关闭每个弹窗（派工含 maint 票据/机器卡选择、清理、机器详情、能力探测、压测、扫码配对）：初始焦点在弹窗内、Tab 不逃逸、Esc 关闭且焦点回到触发按钮。状态：待验收。
- [ ] 更新指引：`Enter`/`Space` 点开、`Tab` 可达各按钮与链接、`Esc`/关闭后焦点回触发按钮；**特别验证非模态面板的 Tab 陷阱是否可接受/是否困住用户**。状态：待验收（CU-01/02/04 只覆盖无头模拟与 1366×768 布局）。
- [ ] 桌宠：`Tab` 聚焦、`Enter`/`Space` 切换气泡、`Esc` 收起、右键折叠后仍可键盘展开。状态：待验收（R1 为无头行为测试）。

### C. 屏幕阅读器

- [ ] 使用 NVDA（Windows）或系统讲述人/VoiceOver 检查：根 region 名称「多机调度台」、标题层级、按钮可访问名称、`aria-pressed`/`aria-expanded` 状态播报；错误 `role="alert"`/`aria-live="assertive"` 与成功/提示 `role="status"`/`aria-live="polite"` 的播报时机与去重。状态：待验收。
- [ ] 六个弹窗：读屏播报对话框名称/模态；焦点进入与退出正确；升级指引 `role="region"` + `aria-labelledby` 可理解。状态：待验收。
- [ ] 任务行标题（`role="button"`）与状态/机器/时间组合读法可理解；配对弹窗只读掩码框、维护票据输入框、公钥复制区的读法与隐私不被误读。状态：待验收。

### D. 产品任务验收（由产品/设计负责人签收）

- [ ] 首次打开一眼识别：是否落后版本（徽标 `↑ vX`/横幅文案）、当前运行版本与最新版本的差异、磁盘已安装版本需重启。状态：待验收。
- [ ] 从发现更新 → 打开升级指引 → 复制 CLI 命令成功/剪贴板被拒时的降级提示 → 打开 GitHub Releases（新窗口）→「重新检查更新」只触发自检（网络面板确认无 POST）→ 关闭后焦点回位，全程键盘/鼠标/读屏均可完成且不打断主任务。状态：待验收。
- [ ] 板子断网/恢复、空数据、慢响应、自检离线与有错可折叠、畸形回包：提示可理解、有明确下一步、恢复路径有效。状态：待验收。
- [ ] 任务派工/ maint 票据/批准并执行/清理确认等高风险操作的主次层级、二次确认、错误提示可操作。状态：待验收。

### E. 已知缺口闭环跟踪（不阻塞当前文档任务，但属 UI 债务）

- [ ] 升级指引 Tab 焦点陷阱与真实键盘路径；配对弹窗假密码掩码；离线低对比 `opacity:.5`；`prefers-reduced-motion`；桌宠浅色收起条；`min-height:28px` 触摸目标；全站对比度审计；真实读屏/多视口自动 E2E（如 Playwright/axe）。责任与目标版本由产品/Lead 在后续 UI 专项立项时指定；**不得把本清单的“已实现”当作“已验收”。**

### F. 本分支可执行的自动检查（仅作有限证据）

```powershell
node scripts/client-render-smoke.mjs
node --test test/worker/console-update-notice.test.mjs
node --test test/worker/recheck-p2-fixes.test.mjs
node --test test/worker/panel-error-boundary.test.mjs
```

上述命令的通过只代表其断言范围（DOM/静态规则/无头布局/行为），不能替代本清单 A–D 的真实 GUI、多视口、主题、缩放、读屏与产品签收。
