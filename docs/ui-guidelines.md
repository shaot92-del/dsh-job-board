# 面板 UI 与无障碍指南（v2.10.5）

> 适用版本：`@wfcj/dsh-job-board` v2.10.5（`lib/client.js`，`CLIENT_VERSION='2.10.5'`；源码基线 `5daf63578d191a10abd0fa0fed08d5bf0d08bff8`，PR #13～#26 已合入，发版准备中不虚构发版；UI 整改来源为历史快照 `8a4ca69` 的 U-01～U-04）；文档日期：2026-12-19，同步日期：2026-12-28。
> 文档性质：源码仓库内的 UI 信息架构、交互、主题/对比度、键盘/焦点/无障碍、反馈状态、窄屏/桌宠规范与验收清单。**不是**“已通过真实 GUI/读屏验收”的证明。
> 事实来源：`lib/client.js`（内联 CSS、组件渲染、事件处理、localStorage 键）、`lib/index.js`（doctor/update-check/summary 等数据源）、`scripts/client-render-smoke.mjs`、`test/worker/console-update-notice.test.mjs`、`test/worker/recheck-p2-fixes.test.mjs`、`test/worker/panel-error-boundary.test.mjs`、`test/worker/ui-consolidated-v2103.test.mjs`。仓库外审复盘与 `docs/ui-2.7.4/design.md`（历史评估卡设计）仅作背景参考。

## 0. 状态口径（先读）

- **已实现（代码事实）**：下文标注的实现项均可在 `lib/client.js` / `lib/index.js` 找到对应代码；仅说明“存在该行为”，不自动等于“体验合格”。
- **自动测试覆盖**：`scripts/client-render-smoke.mjs`（含 TA-44/TA-45 无障碍与容器响应式断言）；`test/worker/console-update-notice.test.mjs`（CU-01～CU-04，其中 CU-04 为无头浏览器 1366×768 布局回归）；`test/worker/recheck-p2-fixes.test.mjs`（R1 桌宠键盘、R3 浅色桌宠信息文字与芯片对比度）；`test/worker/panel-error-boundary.test.mjs`（EB-01/EB-02）；`test/worker/ui-consolidated-v2103.test.mjs`（U-01～U-04，15 个测试：整页滚动/主区保底高度/桌宠安全区、窄屏隐藏桌宠、派工失败弹窗内 role=alert 与锁释放、加载/空态/离线 data-state、畸形 payload、模型列表去重与原型键防护、配对弹窗去假密码框、浅色对比度与 reduced-motion、桌宠主题/收起态/拖动阈值）。2026-12-19 旧版文档收敛曾实跑四个 UI 测试文件得到 26/26，但该记录**不再作为现行快照**；当前通过情况以独立 tester 最新日志为准，本批文档任务未重跑 UI 测试。自动测试 ≠ 真实 GUI/读屏验收。
- **待验收 / 未验证**：真实 DSH Web GUI 中的渲染、多视口与移动窄屏、浅色/深色全量页面、200% 缩放/大字号、屏幕阅读器（NVDA/讲述人/VoiceOver）、真实键盘全流程、产品任务级可用性（发现性、理解成本、错误恢复、视觉层级）与性能；以及下文 §8 列出的已知缺口。**截至文档时点，真实 DSH GUI / 读屏 / 多视口 / 产品签收尚未完成，不得对外宣称“体验已全面验收”。**

## 1. 信息架构（面板区块自上而下）

| 区块 | 内容与操作 | 代码事实 / 备注 |
| --- | --- | --- |
| 根容器 | `.dsb-root[data-theme][role="region"][aria-label="多机调度台"]`，`container-type: inline-size`，`--dsb-fs` 控制字号 | 主题 `dark` / `light`；字号三档 16/18/20px（`dsh-board-fs`） |
| 顶部头部 `.dsb-head` | 品牌：`h1.dsb-title`「多机调度台」+ 常显版本徽标 `button.dsb-pill.dsb-v`（`插件 vX`，可带 `→ 磁盘 vY` / `↑ vZ`）+ 副标题「dsh-job-board · N 台副机在线」；计数 pill：待办/进行/完成/打回；操作区：更新时间 pill、主题切换（`☀/☾`，`aria-pressed`）、`字号+`、`省行:开/关`（`aria-pressed`，记忆 `dsh-board-merge-entry`）、桌宠显示切换（`aria-pressed`，记忆 `dsh-board-pet-hidden-v2`）、`能力探测`、`压测`、`改名`、`评估`、`📱`（扫码配对，`aria-label`，solo 或无 LAN/无 admin 时禁用并给 title 原因）、`刷新` | 头部三组在窄宽下整组换行（`.dsb-brand` / `.dsb-meta` / `.dsb-acts`）；≤900px 隐藏桌宠并把底部安全区收回，头部回归文档流（U-01） |
| 自检 banner（doctor） | 30 秒轮询 `/doctor`；只显示 `warn/error` 级检查项（错误用 `✕`、警告用 `!`，不单靠颜色）；有明细且自检可达时提供「收起 ▴」，折叠记忆 `dsh-doctor-collapsed-v1`，折叠为单行摘要（含错误/警告计数与运行版本、磁盘版本、角色）；真正不可用（`doctor.ok===false && !doctor.version`）强制展开且无收起按钮 | 有错误但自检可达时仍允许收起（v2.9.7 修复） |
| 更新提示 banner + 升级指引 | 有新版本时显示横幅「发现新版本 v…（当前运行 v…）：控制台不会自动覆盖安装…」+「查看升级指引」按钮；点击版本徽标或横幅按钮打开内联非模态面板 `#dsb-update-guide-panel`（`role="region"`、`aria-labelledby`）：当前运行版本 / 最新版本 / 磁盘已安装版本（不一致提示重启）、三条升级路径、`复制升级命令`、`重新检查更新`、`关闭`、复制结果 `role="status" aria-live="polite"` | 面板 `flex:0 0 auto; maxHeight:none; overflow:visible` 以防桌面视口被压扁或内部滚动裁切；重新检查只触发 GET 自检，不 POST；`openUpdateGuide` 记录触发元素并在展开时聚焦面板首个可聚焦控件，`Esc`/关闭后焦点回位；**仅处理 Escape，Tab 可正常离开（不是焦点陷阱）**；版本徽标带 `aria-expanded` / `aria-controls` |
| 通知条 | `notice`（`role="status" aria-live="polite"`，带「知道了」）；`error`（连接/摘要失败，`role="alert" aria-live="assertive"`，带「重试」）；`actErr`（动作失败，alert，带「知道了」） | 错误文案对常见原因做人话映射（见 §6） |
| 工作能力评估 / 能力卡编辑（内联） | 未评估时显示工作能力评估卡（loading/error/重试/关闭，结果按能力摘要缓存在 localStorage `dsh-assess-done-v1`）；头部「能力探测」完成后进入内联能力卡编辑区：逐模型标签编辑、部署位置下拉（本机/局域网/云端/未定）、角色按钮（主职/副职/仅空闲/不接）、「允许高风险任务使用未验证模型」复选框、「保存能力卡 / 取消」；超过 3 个模型时折叠其余并可展开 | 保存走 `/api/board/ui/caps-apply`；失败 notice；按钮 `aria-label` 见源码 |
| 机器区 | 标题「机器 · N 台」+「收起机器卡/展开机器卡」（记忆 `dsh-board-machines-collapsed`；存在稳定性风险时强制展开并提示）；卡片网格 `.dsb-mach-grid`：在线状态、当前任务、能力徽章（内存/CPU/磁盘/开机时长/更新时间）、v2 能力卡摘要（CPU/内存/GPU/编码器/模型数/角色/允许未验证高风险/稳定性）、适配分与 ETA 原因；点击卡片打开机器详情弹窗（主面板机器卡当前只有 `onClick`，未设键盘/role，见 §4.2 缺口）；面板其余位置展示「节点 N/M」状态 pill 行 | 离线卡用虚线边框 + 状态标签 + `opacity:1`，不再整卡降透明度（U-03）；历史版本固定 `maxHeight` 内层裁切已移除（TA-44 UI-4）；机器卡在 1100px 以下单列堆叠 |
| 一句话派工条 `.dsb-filt` | 输入框（placeholder「一句话派工：写清目标，回车或点『派工』选机器」，`aria-label="一句话派工目标"`）+「派工」按钮（goal 为空禁用；回车打开派工弹窗） | 打开弹窗时重置上轮选择、以最新快照复核在线机器；未提交草稿在重连后保留（U-02） |
| 任务筛选/搜索/清理条 | 视图按钮：未完成（`active`）/已完成（`done`）/全部（`all`）/打回（`bad`），带计数与 `aria-pressed`；搜索框（`aria-label="搜索任务（标题 / 备注 / 机器）"`）；「清理 N」危险按钮（仅对 `CLEANABLE = queued/stale/failed/blocked` 计数，`running/claimed` 永不入列） | 「已完成」视图按完成时间倒序，若服务端截断显示提示；视图定义：未完成=除 done/归档外全部，全部=一条不漏，打回=blocked+failed |
| 任务列表 `.dsb-main` | 每行：任务短 id（900px 以下隐藏）、标题（`role="button" tabIndex=0 aria-expanded`，`Enter`/`Space` 展开/收起）、状态 tag、机器 tag（显示别名，title 露节点 id）、更新时间/完成时间 tag、note 摘要（失败时前置「诊断：…」）、右侧快捷动作（按状态条件出现：批准并执行/认领/完成/打回）；展开详情：状态/机器/模型/时间、结果、回答、模式、远端任务、占位、目标、进度、产物+复制路径、诊断、复制 JSON、产物路径输入、打回原因输入、交付（带产物）/打回并留原因/重派；超过默认条数时提供「显示更多（+100）」「显示全部」 | 「完成」「打回」快捷按钮有 `window.confirm`（打回缺原因用 `window.prompt` 要求必填）；终态任务禁用再次交付/打回，失败任务提示先重派；空态/加载/离线文案见 §5；宽屏下主区保留保底高度，面板整体可滚动（U-01） |
| 空态/更多 | `.dsb-empty`：`加载中…`、`板子连不上`、`没有匹配「关键词」的任务`、`还没有已完成的任务`、`没有被打回的任务`、`没有任务` | 根节点带 `data-state="loading|empty|offline"`：loading 用 `--dsb-fg2`、`opacity:1`；empty `opacity:.85`；offline 用 `--dsb-bad` 且 `opacity:1`（U-02）；首次离线 `aria-busy="false"` |
| 桌宠 `.dsbp` | 固定悬浮立绘（`/api/board/ui/pet.png`）、状态气泡（整体状态、忙碌/离线机器、计数芯片）、收起悬浮条 `.dsbp-strip`；可拖、轻点切换气泡、双击换尺寸（三档）、右键折叠/展开、`Enter`/`Space` 切换、`Esc` 隐藏气泡、头部按钮显示/隐藏 | 详见 §7.2；浅色主题下气泡、状态芯片与收起悬浮条**全部跟随主题**（CSS 变量化，U-03/U-04）；≤900px 隐藏桌宠 |

### 弹窗

| 弹窗 | 触发 | 关键内容 | 焦点 / 键盘 |
| --- | --- | --- | --- |
| 派工弹窗 | 「派工」按钮/回车 | 机器卡选择（离线不可选，键盘 `Enter`/`Space` + `aria-pressed`）、模式 `agent`（默认）/`exec`/`maint`（只读诊断或签名写动作）、模型下拉（机器上报清单/自动交集/默认；option 值经去重与 `__proto__`/`constructor` 等键防护）、`maint` 时显示 goal JSON、`票据（maint_ticket）` 输入与「复制主控公钥」（复制公钥与指纹，不含私钥）、`预览改动`（仅 config-set 可解析时显示）、确认派工（无在线副机或选择禁用并给 title 原因） | `role="dialog" aria-modal="true" aria-labelledby` 挂在 `.dsb-card`；Tab 焦点陷阱 + Esc 关闭 + 关闭后焦点回位；派发中禁 Esc/遮罩关闭并同步锁防重复派发；**弹窗内 `#dsb-ask-err` 以 `role="alert" aria-live="assertive"` 展示建单失败/网络异常原因，确认按钮以 `aria-describedby` 关联；模型告警区 `role="status" aria-live="polite"`；模型下拉带 `aria-label="派工模型"`、`aria-invalid`、`aria-describedby`（U-02/U-03）**；锁在 `finally` 释放，可修正后重试 |
| 清理确认弹窗 | 「清理 N」 | 将清理条数/状态分布/被认领数讲清；进度条；清理期间先暂停 Host 调度并核对 `paused`/`stopped`，已被认领的 queued 先 `untake`，running/claimed 跳过；结束/失败都恢复调度（`ms=0`） | `role="dialog" aria-modal="true" aria-label="清理未完成的历史任务"`；Tab 陷阱 + Esc（清理中 `closeClean` 自带守卫）+ 初始焦点/焦点回位 |
| 机器详情弹窗（只读） | 点机器卡 | 机器名/CPU/内存/GPU/OS、编码器列表、模型列表（id、实测/已声明/推测、location、tags）、稳定性摘要（TDR/蓝屏/WHEA/上次压测）、关闭 | `role="dialog" aria-modal="true" aria-label="机器详情"`；打开聚焦首个可聚焦元素、Tab 陷阱 + Esc + 焦点回位 |
| 能力探测弹窗 | 头部「能力探测」 | 本机工作负载小样本（checkbox 每项带 `aria-label`，约 40–90 秒），结果写本机能力卡；可关闭继续后台跑、重新探测；完成后在内联能力卡编辑区确认标签/角色后保存 | `role="dialog" aria-modal="true" aria-labelledby="dsb-wl-title"`；焦点陷阱/Esc/回位 |
| 稳定性压测弹窗 | 头部「压测」 | 快速 3 分钟/标准 10 分钟/深度 60 分钟单选项（`aria-label`），提示老硬件风险，可「取消压测」；结果显示温度/漂移/原因/是否写入能力卡 | `role="dialog" aria-modal="true" aria-labelledby="dsb-stress-title"`；焦点陷阱/Esc/回位 |
| 手机扫码配对弹窗 | 头部 `📱` | 角色选择（operator 读全板+建单 / viewer 只读全板，`aria-label="配对角色"`）；多 LAN IP 下拉（`aria-label="局域网地址"`）；180×180 二维码（`alt="配对二维码"`）；板子地址、配对码、**纯文本说明「一次性设备令牌仅在手机扫码兑换成功后下发，此处不展示或保存明文凭据。」**（旧版固定星号只读密码框已移除，U-03）、倒计时；`pairErr`（`role="alert" aria-live="assertive"`）、`pairNotice`（`role="status" aria-live="polite"`）；过期/失败给提示；「换一张」/关闭 | `role="dialog" aria-modal="true" aria-labelledby="dsb-pair-title"`；焦点陷阱/Esc/回位；solo/无 admin/无 LAN 时 `📱` 禁用给 title；提示框对剩余 >3 秒且角色/IP 未变的码复用，避免连点耗尽 5 个活跃码 |

> 所有模态弹窗的 `role="dialog"` 都挂在内部 `.dsb-card` 而非遮罩 `.dsb-modal`（TA-45 断言，共 6 处：派工、清理、机器详情、能力探测、压测、扫码配对）；升级指引是页内非模态 `role="region"`，不计入对话框。

## 2. 关键任务流程与反馈

### 2.1 发现并执行升级（核心修复）

1. **发现**：`doctor.updateAvailable && latestVersion && version` 时，头部版本徽标显示 `↑ vX`，下方出现提示横幅；徽标 `title` / `aria-label` 同时说明当前版本、最新版本与「点击查看升级指引」，徽标带 `aria-expanded` 与 `aria-controls="dsb-update-guide-panel"`。
2. **展开**：鼠标点击或聚焦后 `Enter`/`Space` 触发按钮原生点击 → `openUpdateGuide(triggerEl)` 记录触发元素、展开内联面板并把焦点移入面板首个可聚焦控件；横幅按钮「查看升级指引」同样展开。
3. **阅读与操作**：面板显示运行版本 vs 最新版本（有 `verSkew` 时追加磁盘版本与「重启 DSH 后生效」）；三条路径（DSH 原生 / CLI 通用 profile 占位命令 / GitHub Releases 外链）；「复制升级命令」使用 `navigator.clipboard.writeText`，成功/失败（含浏览器不支持）都以 `role="status" aria-live="polite"` 文本反馈；「重新检查更新」只 `setTick` 触发 GET 自检并提示「已重新触发版本自检」，不发送 POST、不安装任何东西；外链 `target="_blank" rel="noopener noreferrer"`。
4. **关闭与恢复**：`Esc`、`关闭` 按钮或触发逻辑收起面板，焦点回到触发按钮（`updateTriggerRef` / 展开前的 `document.activeElement`）。
5. **边界**：无更新时点击徽标仅重取自检；自检离线时徽标显示「（自检离线）」、点击仍重取；更新检查失败不新增打扰式错误（Host 缓存失败 60 秒）。
6. **非模态语义（U-03 修复）**：升级指引是页内 region，不是模态对话框；当前 `onKeyDown` 只处理 `Escape` 关闭，**不再复用 `makeDialogKeyHandler` 做 Tab 陷阱**，Tab 可正常离开面板。自动断言覆盖了展开/关闭/焦点回位与样式；真实浏览器中的键盘路径与读屏播报仍待人工验收（§8）。

### 2.2 派工

- 打开弹窗时清空旧选择并按最新快照计算机器卡；离线机器不可选（`setNetErr('… 当前离线，不能派工')`）；切换机器时清掉不兼容模型，**已选模型在目标机不可用时保留值并显式告警，重新可用后告警消失**（U-03）。
- `maint` 写动词前端先检查票据非空；「预览改动」调 `/api/board/ui/config-diff`（只反映 Host 本机配置，提示远程实际写目标副机）；派发前用同步 ref 锁 + 最新快照复核目标机仍在线，防连点重复建单；派发失败/网络异常把板子返回的 reason/状态码或异常转成可读提示，展示在弹窗内 `#dsb-ask-err`（`role="alert"`）并用 `aria-describedby` 关联确认按钮；派发中禁止 Esc/遮罩关闭，锁在 `finally` 释放可重试（U-02）。
- 派发成功后任务出现于列表（`dispatch:'auto'`），由目标机 `workerMode:'on'` 的内置 worker 认领。

### 2.3 任务操作

- 行标题 `Enter`/`Space` 切换展开；快捷按钮按状态显示；「完成」需确认（无产物）；「打回」需 `window.confirm` 并在备注为空时 `window.prompt` 要求原因；**任务动作失败/成功原因显示在页面 `actErr`/`notice`（带提示），空原因打回在前端拦下且不发请求**（U-02）；失败/阻塞/被取代任务出现「重派」；`agentApprovalRequired(task)` 仅认结构化 `task.reason === 'agent-approval-required'`（不靠 note 子串），显示「批准并执行」（带 `approvalBusy` + `approvalLock` 防重入，失败回执 `kind` 为 pending/failure 时给出提示）。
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

- 状态 pill / tag：待办（q，黄）、进行中/已认领（run，蓝）、完成（ok，绿）、卡住/失败（bad，红）、被取代/已取消（off，灰）；浅色主题对 pill（`.dsb-q/.dsb-r/.dsb-d/.dsb-b`）、tag（`.st-ok/.st-run/.st-q/.st-bad`）与桌宠变量有专门浅色覆盖；不允许只用颜色传达状态（都带文字标签与 ✓/✗ 等字符）。
- 主题初始化：读 `localStorage['dsh-board-theme']`；无保存值时若 `prefers-color-scheme: light` 则 `light`，否则 `dark`；切换时写 localStorage 并派发 `dsh-board-theme-change` 事件供桌宠同步。
- 字号：`字号+` 在 16/18/20px 循环，写 `dsh-board-fs`，根容器以 `--dsb-fs` 驱动 `calc(var(--dsb-fs) - npx)` 派生字号。
- 对比度控制（U-03）：浅色主题中 `.dsb-note`、`.dsb-lrow .s`、`.dsb-empty`、`.dsb-kv`、`.dsb-id` 等文本 `opacity:1`，其余信息性文本 `opacity:1` 或 ≥0.78；离线机器卡不再整卡 `opacity:.5`，改用虚线边框 + 状态标签 + `opacity:1`；R3 与 U-03 自动测试断言浅色桌宠气泡正文/次要文字/状态条与危险按钮对比度达 WCAG AA（≥4.5:1）、信息文字 opacity ≥0.78、`prefers-reduced-motion` 规则存在。**已知缺口**：未做全站 axe/WCAG 对比度审计；触摸目标尺寸见 §4.2。

### 3.2 动效与装饰

- **已实现 `prefers-reduced-motion` 降级**（U-03）：`@media (prefers-reduced-motion:reduce){.dsb-root *,.dsbp,.dsbp *{animation:none!important;transition:none!important;scroll-behavior:auto!important}}`；开启系统“减少动态效果”时进度条、桌宠淡入淡出等瞬切。
- 压测/探测等长任务用文字状态（“压测中…”“探测中…”）与禁用态表达，不依赖 spinner。

## 4. 键盘、焦点与无障碍

### 4.1 已实现

- **全局焦点环**：`.dsb-root :focus-visible{outline:2px solid var(--dsb-accent); outline-offset:2px}`；输入类 `.dsb-input` 聚焦态有边框/阴影（去掉浏览器默认 outline 但提供可见替代）。
- **模态弹窗通用辅助** `makeDialogKeyHandler(ref, onClose)`：`Esc` 关闭（阻止冒泡）、`Tab`/`Shift+Tab` 在 `.dsb-card` 内可用控件（button/select/input/textarea/a[href]/tabindex≥0）之间循环；打开时聚焦首个可聚焦元素（无则聚焦卡片 `tabIndex:-1`）；卸载/关闭时恢复打开前焦点。用于派工、清理、机器详情、能力探测、压测、扫码配对 6 个 `role="dialog"`。升级指引是页内 `role="region"`：只处理 `Escape` 关闭，不拦截 Tab；`openUpdateGuide` + `useEffect` 负责进入时聚焦与关闭后焦点回位。
- **键盘可达**：任务标题 `role="button" tabIndex=0 aria-expanded` + `Enter`/`Space`；派工弹窗机器卡 `role`/`tabIndex=0` + `Enter`/`Space` + `aria-pressed`（U-03 自动测试覆盖）；桌宠 `tabIndex=0` + `Enter`/`Space`/`Esc` + `aria-label`（“大肥鱼桌宠：回车或空格切换状态气泡，Esc 收起”）；版本徽标为原生 `<button type="button">`，`Enter`/`Space` 触发原生 click。
- **状态通知**：`error` / `actErr` / `pairErr` / 派工弹窗 `#dsb-ask-err` 使用 `role="alert" aria-live="assertive"`；`notice` / `pairNotice` / 更新复制结果 / 模型不可用告警区使用 `role="status" aria-live="polite"`；按钮切换态用 `aria-pressed` / `aria-expanded`；空态用 `data-state` 区分 loading/empty/offline。
- **名称与角色**：根 `role="region" aria-label="多机调度台"`；主标题 `h1.dsb-title`；6 处 `role="dialog" aria-modal="true"` 带 `aria-labelledby` 或 `aria-label`；9 处表单控件带 `aria-label`（含派工模型下拉、打回原因、票据等）；配对二维码 `alt="配对二维码"`；图标按钮（主题、桌宠、手机扫码）有 `aria-label`。
- **折叠记忆**：doctor 折叠（`dsh-doctor-collapsed-v1`）、机器卡折叠（`dsh-board-machines-collapsed`）、桌宠隐藏/折叠/位置/尺寸均有本地记忆；localStorage 不可用时优雅降级（`try/catch`）。

### 4.2 已知缺口 / 待验证

| 项 | 现状 | 要求 |
| --- | --- | --- |
| 升级指引 Tab 焦点循环 | **已修（U-03）**：非模态 region 只处理 Escape，Tab 可正常离开；展开聚焦首个控件/关闭回位已实现并有自动断言 | 真实浏览器键盘路径与读屏播报仍需人工验收并记录 |
| 主面板机器卡键盘可达性 | 机器卡 `div.dsb-mach` 仅绑定 `onClick`，无 `role`/`tabIndex`/`onKeyDown`；只有派工弹窗内的机器卡做了 Enter/Space/`aria-pressed` | 建议补键盘触发与读屏名称；真实 GUI 验收时记录 |
| 任务行可展开标题 | 用 `span/div role="button" tabIndex=0` 而非原生 `<button>` | 用读屏验证角色、展开状态、可操作名称；嵌套按钮/可点击区域语义需复查 |
| 配对弹窗「凭据掩码」 | **已修（U-03）**：不再渲染只读密码框，改为纯文本说明「一次性设备令牌仅在手机扫码兑换成功后下发，此处不展示或保存明文凭据。」 | 读屏时确认该说明不被误读为输入框 |
| 触摸目标尺寸 | `.dsb-btn` 与 `.dsb-btn-sm` `min-height: 28px`（部分小按钮更小）；旧设计文档声称 ≥44px 与当前 CSS 不符 | 按 WCAG 2.5.8（至少 24×24 CSS px）/移动端最佳实践 44px 评估并补测；勿沿用旧文档数字 |
| 离线/低对比文本 | **已改善（U-03）**：离线机器卡 `opacity:1` + 虚线边框 + 状态标签；浅色信息文本 `opacity:1`；自动测试断言浅色桌宠气泡/状态条/危险按钮对比度达 AA | 未做全站 axe/WCAG 对比度审计与 200% 缩放实测 |
| 减弱动效 | **已实现（U-03）**：`prefers-reduced-motion: reduce` 下禁用动画/过渡/平滑滚动 | 真实系统设置下的视觉确认仍待验收 |
| 读屏整体可用性 | 未做真实 NVDA/讲述人/VoiceOver 走查 | 按 §8 清单逐项记录；自动 DOM 断言不能替代 |
| 真实视口/触屏 | U-01 自动断言只覆盖 CSS 规则与 JSDOM/无头结构；CU-04 仅 1366×768 一种无头视口 | 按 §8 A 清单覆盖桌面/窄屏/200% 缩放/浅深主题并记录 |

## 5. 加载、空态、离线与错误反馈

| 场景 | 表现 | 恢复路径 |
| --- | --- | --- |
| 首次加载（无数据且无错） | 任务列表显示 `加载中…`，容器 `data-state="loading"`（`opacity:1`、`--dsb-fg2`）；机器区不渲染 0 台提示（`data === null` 判断） | 自动 8 秒刷新或「刷新」 |
| 板子连不上 / 摘要失败 | `error` alert（`role="alert" aria-live="assertive"`）+「重试」按钮；列表空态显示「板子连不上」且 `data-state="offline"`（`--dsb-bad`、`opacity:1`）、`aria-busy="false"`，不显示过期提示（U-02）；节点状态行显示 `netErr` | 点「重试」或 `setTick` 立即重取 |
| 板子不可达但旧数据仍在 | 顶部 `updatedAgeSec` 显示「更新 …前」，时钟/更新时间 pill 保留最近状态；网络错误条独立显示；**重连后不静默清空未提交草稿**（U-02） | 恢复后自动刷新 |
| 空数据 | `data !== null && machines.length === 0` 时给出「机器 · 0 台 —— 尚未检测到副机在线…」提示；空态容器 `data-state="empty"` | 按提示配置 worker 或 token |
| 无匹配搜索/各视图空 | 对应空态文案（见 §1） | 清空搜索/切换视图 |
| 动作失败（claim/交付/打回/派发等） | `actErr` alert +「知道了」；派发失败/网络异常在弹窗内 `#dsb-ask-err`（`role="alert"`）显示并关联确认按钮，锁释放可重试；派工错误按 reason 映射为可操作中文（票据过期/重放/绑定不符、缺工作根目录、板子包缺失、DSH 启动失败等） | 修正后重试；网络抖动可点重试 |
| 自检异常 | 有 warn/error 时 doctor 横幅显示明细（错误/警告计数 + 诊断文案）；可达但含错误可收起；真正不可用（接口失败/未加载）强制展开显示「自检不可用：…」并无收起按钮 | 按 hint 修复后自动/手动重取 |
| 畸形 `/summary` 回包 | `normalizeSummaryPayload` 把非数组 `tasks/machines`、`null` 项、`nodeModels` 非法项归一为空/合法结构；U-03 断言降级提示不误判离线、合法条目照常渲染、不整页崩溃 | 自动恢复；不显示半坏数据 |
| 面板渲染异常 | `PanelSafe`（真实 React 类 `ErrorBoundary`）捕获并渲染 `.dsb-panel-err`（`role="alert" aria-live="assertive"`）占位、附「诊断摘要：window.__dsbCrash」而非整槽白屏 | 刷新/修复数据后恢复；`window.__dsbCrash` 记录错误信息 |
| 复制成功/失败 | `notice` 或 `role="status"` 文案提示「已复制…」「复制失败：…（浏览器拒绝/当前环境不支持…）」 | 可手动全选文本复制（如公钥 textarea、升级命令 code） |
| 更新检查失败/离线 | Host 静默缓存错误 60 秒，不弹错误；面板保持上次已知版本或仅显示「自检离线」；点击徽标只重试 GET 自检 | 网络恢复后 10 分钟/点徽标重试 |
| 长任务/进行中 | 按钮显示「派发中…」「清理中…」「保存中…」「批准中…」「预览中…」「取公钥…」「探测中…」「压测中…」等并禁用防重入；结果 notice/弹窗内结果区展示 | 完成后自动解除；失败保留错误提示 |

## 6. 文案与诊断映射

- 状态标签固定映射：`queued 待办`、`claimed 已认领`、`running 进行中`、`stale 超时`、`done 完成`、`blocked 卡住`、`failed 失败`、`superseded 被取代`、`cancelled 已取消`（最后一项主要用于历史兼容展示）。
- 失败诊断 `failureHint(note)` 优先从 note 的最后一个 `error=` 之后取详情，按常见原因给可操作中文（如 `maint-ticket-expired` → 票据过期重新签发；`maint-ticket-replayed` → 票据已用过；`cwd-root-unset` → 配 `execCwdRoot`；`agent-not-allowlisted` → 检查目标机 allowlist 等）。结构化程序分支以 `task.reason` 为准，不靠 note 子串猜状态（审批按钮只认证 `task.reason`）。
- 面板不显示 token/密钥/ticket 原文；维护票据输入框 `type` 为普通文本但 `aria-label="维护写票据（maint_ticket）"`，提示“写动词必填；只读动词可空”；公钥可复制但不显示私钥路径；配对弹窗只显示板子地址/一次性配对码/倒计时，不展示或回显设备令牌。
- 颜色、emoji（☀/☾/📱/🔴 等）均有文字或 `aria-label` 兜底，不单独承载唯一语义。

## 7. 响应式、窄屏与桌宠

### 7.1 断点（`lib/client.js` 内联 CSS，按源码实际值）

| 断点 | 规则 |
| --- | --- |
| `max-width: 1240px`（media） | 头部缩小间隙与按钮/pill 内边距 |
| `max-width: 980px`（media 与 `@container`） | 隐藏副标题 `.dsb-sub`；`.dsb-acts` 整行靠右换行 |
| `max-width: 1100px`（media 与 `@container`） | 布局由 flex 固定高度改为整页滚动：`.dsb-root{display:block;height:100%;overflow-y:auto;overflow-x:hidden}`；头部/筛选条 `flex:none`；主区 `flex:none;min-height:0;overflow:visible`（保留保底高度与桌宠安全区，U-01）；机器卡单列纵向堆叠、去掉固定 `max-height` 裁切、宽度 100%；任务列表不再被压缩为 0 高（历史 1024/800/375 宽 bug 已修） |
| `max-width: 900px`（media 与 `@container`） | 隐藏任务短 id 列 `.dsb-col-id`；行内边距/间距缩小；标题允许省略号收缩；**隐藏桌宠 `.dsbp{display:none!important}` 并收回底部安全区、头部回归文档流**（U-01） |
| `max-width: 640px`（media 与 `@container`） | 弹窗顶部对齐、`padding:8px`，`.dsb-card` 宽 100%、`max-height: calc(100vh - 16px)`、内部 `overflow:auto`；任务行 padding 缩小、动作区换行 |

- 根容器设置 `container-type: inline-size`，面板嵌入 DSH 侧栏/窄容器时 `@container` 规则生效（与视口 media 规则成对维护，TA-44 UI-3 断言）。
- 推荐验收视口（至少覆盖，不代表已通过）：桌面 1366×768、1280×720、1024×768；窄屏 768×1024、390×844（或 375×667）；字体缩放 200% / 浏览器缩放 200%；浅色与深色分别检查。

### 7.2 桌宠

- **元素**：`#dsb-pet-root` / `.dsbp`；三档尺寸 `[[96,128],[134,180],[176,236]]`（localStorage `dsh-board-pet-size`）；位置 `left/top` 记忆 `dsh-board-pet-pos`；隐藏标记 `dsh-board-pet-hidden-v2`；折叠标记 `dsh-board-pet-collapsed`。
- **鼠标/触摸**：左键指针按下拖动（`pointerdown`/`pointermove`/`pointerup` + pointer capture，位置夹在视口内；**指针位移 ≥6px 才视为拖动并保存位置，否则抬手按轻点处理**——收起态轻点展开、展开态轻点切换气泡；非左键忽略；收起态拖动不展开，U-04）；双击循环三档尺寸；右键折叠/展开；头部 `🐟` 按钮显示/隐藏。
- **键盘**：根元素 `tabIndex=0`，`Enter`/`Space` 收起态展开、展开态切换气泡；`Esc` 隐藏气泡；`aria-label` 写明操作；收起后的悬浮条仍可点击/键盘展开。
- **主题**：`resolvePetTheme()` 优先读 `dsh-board-theme`，否则按 `prefers-color-scheme: light`，默认 `dark`；监听 `dsh-board-theme-change` 自定义事件切换 `data-theme`。`.dsbp` 的 CSS 变量覆盖气泡、状态芯片与收起悬浮条；`.dsbp[data-theme="light"]` 下三者**全部跟随浅色主题**（U-03/U-04 自动断言对比度达 AA；旧版“收起条保持深色”的限制已解除）。
- **内容**：气泡头部状态来自 `petState`（连不上/全部离线/忙碌/空闲等）、离线/忙碌机器摘要、计数芯片（待办/进行/风险/失败等）；仅文本渲染，不解析 HTML。
- **生命周期**：卸载时移除事件监听与定时器（`disposePet`），`window.__dsbCrash` / merge entry 定时器清理；气泡/拖拽事件与面板 `省行`/桌宠显示按钮联动；≤900px 面板内桌宠隐藏。

## 8. 验收清单（真实 GUI / 多视口 / 读屏 / 键盘）

> 使用说明：下表 **状态列在当前分支一律为「待验收」或「未验证」**（本工作树只改文档，未操作真实 DSH GUI）。验收时由产品/设计负责人或指定 tester 在真实 DSH Web GUI（非静态 HTML、非仅 JSDOM/无头单视口）逐项执行，保留截图/DOM 可访问性树/录屏/命令日志并写明视口、主题、缩放、浏览器版本与结论。

### A. 真实 DSH GUI 与多视口 / 主题

- [ ] 在真实 DSH Web GUI 打开「多机调度台」，确认插件已加载、面板非占位/非崩溃；记录 DSH 版本、浏览器、OS。状态：待验收。
- [ ] 1366×768、1280×720、1024×768、768×1024、390×844（或 375×667）分别检查：无横向滚动条、无关键信息被裁（机器卡内存/磁盘、任务行状态/机器/时间/操作、弹窗按钮在视口内）；1100px 以下整页滚动且任务列表可见、机器卡单列；≤900px 桌宠隐藏且头部不被固定定位遮挡。状态：待验收（U-01 仅自动断言 CSS 规则与结构）。
- [ ] 浅色与深色主题分别检查全部区块（头部、doctor/更新横幅、机器卡、任务行、详情、六个弹窗、桌宠气泡/悬浮条）；检查文字/按钮/错误/禁用态对比度（可用 axe 或人工色值计算）；自动断言仅覆盖浅色桌宠/危险按钮/部分文本与离线卡 `opacity:1`（U-03），全站对比度审计仍未做。状态：待验收。
- [ ] 字号三档 16/18/20px 与浏览器/系统 200% 缩放：文本不截断关键操作、不重叠、弹窗仍可滚动到确认/取消按钮。状态：待验收。
- [ ] 系统开启「减弱动态效果」：代码已有 `prefers-reduced-motion: reduce` 全局禁用动画/过渡/平滑滚动（U-03），需在真实系统设置下确认无异常动画与滚动。状态：未验证。

### B. 键盘全流程

- [ ] 只用键盘 Tab/Shift+Tab 遍历头部操作、筛选、任务列表、展开/收起任务、填写产物/原因并交付/打回；焦点环始终可见。状态：待验收。
- [ ] 打开/关闭每个弹窗（派工含 maint 票据/机器卡选择、清理、机器详情、能力探测、压测、扫码配对）：初始焦点在弹窗内、Tab 不逃逸、Esc 关闭且焦点回到触发按钮。状态：待验收。
- [ ] 更新指引：`Enter`/`Space` 点开、焦点进入面板首个可聚焦控件、**Tab 可正常离开面板（不困住键盘用户）**、`Esc`/关闭后焦点回触发按钮。状态：待验收（CU-01/02/04 与 U-03 只覆盖无头模拟与 1366×768 布局，需真实浏览器确认）。
- [ ] 桌宠：`Tab` 聚焦、`Enter`/`Space` 切换（收起态先展开再切气泡）、`Esc` 隐藏气泡、右键折叠后仍可键盘展开；左键拖动超过 6px 才移动且不误触气泡。状态：待验收（R1/U-04 为无头行为测试）。

### C. 屏幕阅读器

- [ ] 使用 NVDA（Windows）或系统讲述人/VoiceOver 检查：根 region 名称「多机调度台」、标题层级、按钮可访问名称、`aria-pressed`/`aria-expanded` 状态播报；错误 `role="alert"`/`aria-live="assertive"` 与成功/提示 `role="status"`/`aria-live="polite"` 的播报时机与去重；派工弹窗 `#dsb-ask-err` 与确认按钮的 `aria-describedby` 关联是否被正确播报。状态：待验收。
- [ ] 六个弹窗：读屏播报对话框名称/模态；焦点进入与退出正确；升级指引 `role="region"` + `aria-labelledby` 可理解且不被误报为对话框。状态：待验收。
- [ ] 任务行标题（`role="button"`）与状态/机器/时间组合读法可理解；配对弹窗的明文说明区、维护票据输入框、公钥复制区的读法与隐私不被误读。状态：待验收。

### D. 产品任务验收（由产品/设计负责人签收）

- [ ] 首次打开一眼识别：是否落后版本（徽标 `↑ vX`/横幅文案）、当前运行版本与最新版本的差异、磁盘已安装版本需重启。状态：待验收。
- [ ] 从发现更新 → 打开升级指引 → 复制 CLI 命令成功/剪贴板被拒时的降级提示 → 打开 GitHub Releases（新窗口）→「重新检查更新」只触发自检（网络面板确认无 POST）→ 关闭后焦点回位，全程键盘/鼠标/读屏均可完成且不打断主任务。状态：待验收。
- [ ] 板子断网/恢复、空数据、慢响应、自检离线与有错可折叠、畸形回包：提示可理解、有明确下一步、恢复路径有效，重连不丢未提交草稿。状态：待验收。
- [ ] 任务派工/ maint 票据/批准并执行/清理确认等高风险操作的主次层级、二次确认、错误提示可操作；派工失败原因留在弹窗内且可重试。状态：待验收。

### E. 已知缺口闭环跟踪（不阻塞当前文档任务，但属 UI 债务）

- [ ] **已由本版自动断言关闭**：升级指引 Tab 陷阱（改为仅 Esc 的非模态 region）、配对弹窗假密码掩码（改为纯文本说明）、离线低对比 `opacity:.5`（虚线边框 + 状态标签 + `opacity:1`）、`prefers-reduced-motion` 降级、桌宠浅色收起条（全面变量化）。关闭仅指代码与自动断言层面，真实 GUI 仍需按 A–D 验收。
- [ ] **仍开放**：主面板机器卡键盘可达性（`.dsb-mach` 仅 `onClick`）；触摸目标 `min-height:28px` 与 44px 评估；全站 axe/WCAG 对比度审计；真实读屏/多视口/缩放自动 E2E（如 Playwright/axe）；任务行 `role="button"` 语义的读屏复核。责任与目标版本由产品/Lead 在后续 UI 专项立项时指定；**不得把本清单的“已实现”当作“已验收”。**
- [ ] **实现已落盘、人工验收 PENDING（`TODO-2104-07`，Track B/P2）**：v2.10.6 预备已在 `lib/client.js` 落最小改动——无更新/离线点击版本徽标即时显示「自检中…」并设 `aria-busy="true"`，真实 `/doctor` 成功且带 `checkedAt` 才显示「已自检 · HH:mm」（本地时间），离线/失败/缺检查时间显示可辨的「点击重试」提示且可重试；在途连点合并、旧响应不覆盖新状态；徽标旁常驻 `role="status" aria-live="polite"` 容器；升级指引「方式一」在宿主提供 `ctx.get('pluginNavigation').openBundle` 时条件显示「打开原生插件详情」，旧宿主/无授权时不渲染并保留原文档路径。自动证据仅限 `test/worker/console-update-notice.test.mjs` CU-05～CU-08（假 DOM 行为夹具；CU-04 为无头 1366×768 布局），**真实 DSH GUI 可见反馈、读屏播报、键盘焦点、浅深色主题、窄屏/200% 缩放、减少动效及原生详情导航授权路径的人工验收 = PENDING，未计入 PASS；本条不关闭，仍需人工签收**。

### F. 本分支可执行的自动检查（仅作有限证据）

```powershell
node scripts/client-render-smoke.mjs
node --test test/worker/console-update-notice.test.mjs
node --test test/worker/recheck-p2-fixes.test.mjs
node --test test/worker/panel-error-boundary.test.mjs
node --test test/worker/ui-consolidated-v2103.test.mjs
```

上述命令的通过只代表其断言范围（DOM/静态规则/无头布局/行为），不能替代本清单 A–D 的真实 GUI、多视口、主题、缩放、读屏与产品签收。旧版 2026-12-19 的四个 UI 测试文件实跑 26/26 记录不再作为现行快照，当前结果以独立 tester 最新日志为准；本批文档任务未重跑 `client-render-smoke.mjs` 或上述 UI 测试。
