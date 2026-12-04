# dsh-job-board 外审响应（review-response）

> 本文件是发布包内随附的「审查响应」记录，pack-check 与 `package.json` 的 `files` 均引用它。
> 最新一轮：**v2.8.24（2026-12-03）发布终审收口**。

## v2.8.24 — P1 收口

| 编号 | 等级 | 位置 | 结论 |
|---|---|---|---|
| REL-2823-01 | P1 | `lib/index.js` UI 路由包装器 | **已修**：sync 抛错与 async rejection 统一由 `replyHandlerError` 收口为 500 + trace；返回已处理的 Promise 链，杜绝 unhandledRejection 打崩宿主 |
| REL-2823-02 | P1 | `lib/emergency-commands.js` | **已修**：`machineName` 剥离控制符与 `\u2028/\u2029/\u0085` 并限长，防换行把注入内容顶出注释；清除陈旧「未合入」标记 |

验证：见 `CHANGELOG.md` v2.8.24 与 `docs/review/findings.json`（version 2.8.24）。

## 未纳入本轮（登记为 P2 待办，不进 v2.8.24 代码改动）

- `lib/shell.js` `sh_read` fd 未包 `try/finally`（泄漏面）。
- `lib/shell.js` `runOnce` spawn error 分支未清 timeout 定时器。
- `lib/client.js` node-op 轮询在组件卸载后最长空跑 9 分钟。
- 打包清单：`test/` 等开发物进包，建议精简 `files`（`docs/review-response.md` 已于本轮补齐，解除 pack-check 缺文件）。

以上 P2 均为独立小修，按「一次一类、逐条验证」推进，避免拆东墙补西墙式回归。
