# ADR-004：控制台更新提示边界

- 状态：已采纳（v2.10.3 交互修复；现行实现）
- 日期：2026-12-19
- 相关：`lib/index.js`（`latestReleaseVersion`、`/api/board/ui/update-check`、`/api/board/ui/doctor`）、`lib/client.js`（版本徽标、`#dsb-update-guide-panel`）、`test/worker/console-update-notice.test.mjs`、`test/worker/ui-consolidated-v2103.test.mjs`、`README.md`

## 背景

面板顶部常显版本徽标（`插件 vX`），有新版本时追加 `↑ vY`。此前点击徽标只静默重跑自检、无可见反馈；同时 DSH 生态中存在 npm/插件市场在线安装与 `file:`/本地 `.tgz` 离线安装两类形态，控制台不应也不可能安全地代替 DSH 宿主自动覆盖安装。需要在发现性、可操作性与安全边界之间取得平衡。

## 决策

1. **只读更新检查**：Host 通过 `latestReleaseVersion()` 读取 GitHub Tags API（`https://api.github.com/repos/shaot92-del/dsh-job-board/tags?per_page=100`，`AbortSignal.timeout(3000)`、`redirect:'error'`），按语义化版本取最大值；成功缓存 10 分钟、失败缓存 60 秒且不打扰用户。不查询 npm registry，不下载包，不执行本机命令。
2. **可操作升级指引（非模态内联面板）**：有新版本时，版本徽标（原生 `<button type="button" class="dsb-pill dsb-v">`，支持 `Enter`/`Space`、`aria-expanded`/`aria-controls`）与更新横幅的「查看升级指引」按钮打开 `#dsb-update-guide-panel`（`role="region"`，`flex: 0 0 auto; maxHeight: none; overflow: visible`，避免桌面视口被 flex 压扁或内部滚动裁切）。面板展示当前运行版本、最新版本、磁盘已安装版本（如不一致提示重启生效），给出三条官方路径：
   - 方式一：DSH 原生「插件管理 → 插件详情 / 插件市场」在线升级（推荐，适用于 npm 在线安装；明确说明 `file:`/本地 `.tgz` 离线副本在原生详情页不显示在线更新区）；
   - 方式二：CLI 命令模板 `dsh plugin --profile <你的profile> add @wfcj/dsh-job-board@<latest>`（桌面端通常 `desktop`、Web 端为 `web`，不硬编码 `--profile web`），提供一键复制与复制结果 `aria-live` 反馈；
   - 方式三：GitHub Releases 离线包链接（`target="_blank" rel="noopener noreferrer"`，版本号经 `encodeURIComponent`）。
   - 「重新检查更新」只触发前端 `tick` 重新拉取只读自检（GET），不发送任何 POST；`Esc`/「关闭」收起并把焦点还给触发按钮；「复制升级命令」失败时提示手工复制或浏览器拒绝原因。
3. **不自动更新**：控制台不提供一键自更新、不调用 DSH 插件管理安装接口、不在浏览器执行本机命令；实际安装/重启由用户经 DSH 原生插件管理或手工执行命令完成。
4. **文案与版本来源**：面板标题旁版本徽标常显，自检未返回时用 `CLIENT_VERSION` 兜底；`doctor` 返回 `version`（运行中）与 `installedVersion`（磁盘），不一致时显示 `→ 磁盘 vX` 并提示重启 DSH；自检离线时显示「自检离线」并在无最新版本信息时点击仅触发自检重取。CLI 命令中的版本由 `doctor.latestVersion` 动态拼接，不写死。
5. **边界声明**：控制台只对 `npm`/插件市场在线安装副本给出一致的官方升级路径说明；不承诺离线安装可从面板在线更新。

## 后果

- 用户从「看到有更新但点了没反应」变为「点击即可看到版本对比、官方路径、可复制命令与外链」；错误恢复明确。
- 回归保障：`test/worker/console-update-notice.test.mjs` 的 CU-01～CU-04 覆盖键盘/点击展开、可见性、无 POST 重新检查、焦点回位、离线/无更新/磁盘偏差文案，以及真实无头浏览器 1366×768 布局（不压扁、无内部滚动、标题与按钮位于可视区）。
- 已知残余与待验收（不声称已解决）：**U-03 已移除升级指引面板的 Tab 焦点陷阱**——该面板是页内非模态 `role="region"`，`onKeyDown` 只处理 `Escape` 关闭，Tab 可正常离开；展开时聚焦面板首个可聚焦控件、关闭/Esc 后焦点回到触发按钮，U-03 自动断言覆盖该语义。真实 DSH GUI、多视口（含窄屏/移动）、深/浅色、200% 缩放下的键盘与读屏路径仍待人工验收并记录（见 `docs/ui-guidelines.md`）。自动测试通过不等于产品验收通过。

## 证据

- `lib/client.js`：`verRunning`/`verLatest`/`verSkew`/`doctorOffline`、版本徽标按钮、更新横幅、`openUpdateGuide`/`closeUpdateGuide`、`#dsb-update-guide-panel`、`upgradeCmd`。
- `lib/index.js`：`latestReleaseVersion`（缓存与错误处理）、`versionNewer`、`/api/board/ui/update-check`、`doctor` 返回的 `version/installedVersion/latestVersion/updateAvailable`。
- `test/worker/console-update-notice.test.mjs`（CU-01～CU-04）；`test/worker/ui-consolidated-v2103.test.mjs`（U-03：非模态 region 仅 Esc、不拦截 Tab）。
- `README.md`「最近更新（v2.10.3）」与 `CHANGELOG.md` v2.10.3。
