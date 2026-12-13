# 2.9.0 真机可用性记录（usability）

记录时间：2026-12-13（审计 P2-2 补齐；本文件只记事实，不代替真机结论）。

## 已做

- 代码内 UI 契约检查：`npm run smoke-client` 81/81 通过（DOM/交互契约，mock 板）。
- 负向门禁：旧 bundle 33/63 FAIL、当前 bundle 81/81 PASS（见 `negative-gate.txt`）。
- 三弹窗可访问性：role=dialog / aria-modal / Tab 焦点陷阱 / Esc 关闭 / 焦点归还，`ui-dialog-a11y.test.mjs`（源码契约级）。
- 扫码弹窗：清码、序号防旧响应、错误空态文案（`lib/client.js`，R 系列用例）。

## 未做（如实记录）

- 真实手机 + 真实面板三态（默认 / 过期 / 成功）截图：**未采集**。仓库无浏览器自动化依赖，本机也没有 Playwright/Puppeteer；为发版不乱加依赖，本轮未补。UI 判定以 mock 契约 + 负向门禁为准，真机截图留待 D 阶段联调时补。
- HarmonyOS App 七条路径真机联调（配对码有效/过期/已用、撤销后、TTL 过期、viewer 只读、换机重扫发言）：**未执行**。需 App 构建与真机；清单见 `docs/pairing-protocol-v2.md` 与 `release-checklist.md` §D。
- 手机扫码后的操作手感、错误提示可读性：未做人工可用性评估。

## 结论

可用性证据不足以支撑「已发布级」结论；与审计 P2-2 一致，按 BLOCKED 处理，D 阶段真机联调后补此文件。