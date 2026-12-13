# 2.9.0 UI 走查与负向门禁

## 负向门禁（旧包必须 FAIL / 新版必须 PASS）

对照包：`<共享盘>\_tools\dsh-job-board\ui-2.7.4\case\lib-client-2.7.0-crash.bak`

### 旧包（SMOKE_BUNDLE=crash.bak）— 期望 FAIL，实际 exit=1

```
FAIL  F1-2a 机器卡显示「适配 87 · 约 6 分 12 秒」与无历史「约 ?」  — Minified React error #130: expected a string ... but got: object（client bundle 把对象当成了节点类型）
FAIL  F1-2b 机器卡悬浮 title 列出 reasons  — Minified React error #130 ...
FAIL  F1-2c 派工弹窗推荐机器后缀「（推荐 87）」+「推荐理由：」  — Minified React error #130 ...
FAIL  R-11-R7 首屏 data=null 显示「加载中…」  — "没有任务"
FAIL  UI-01 起点：能找到扫码配对按钮
FAIL  client-render-smoke：33/63 项不通过
EXIT_CRASH=1
```

### 新版（2.9.0 自带 client.js）— 期望 PASS，实际 exit=0

```
ok    UI-01b：请求 A 后到不覆盖先回的 B（始终显示 BBBB22 且未锁死）  — afterB=true afterA_hasB=true afterA_hasA=false
ok    UI-09：关闭弹窗清空 pairData，重开请求完成前不闪旧码  — hasQrOnReopen=false
PASS  client-render-smoke：81/81 项（插件 v2.9.0 常显于面板标题区）
EXIT_NEW=0
```

判定：**负向门禁通过**（对照包稳定 FAIL，新版稳定 PASS，本版 UI 修复项 UI-01/UI-02 有对应用例覆盖）。

## 数据翻转 / 七路径矩阵（面板截图）

- 本版 UI 改动面：手机扫码配对弹窗（UI-01 清码 + seq 防旧响应、UI-02 焦点陷阱/Esc）、机器卡推荐后缀、失败态文案。
- 已由 smoke 覆盖的状态：空态（F1-1a/F1-1b `perf=null`）、有数据态（F1-2a/2b/2c）、失败/无历史态（R-11-R4/R-11-R7）、弹窗关闭重开态（UI-09）、乱序响应态（UI-01b）。
- **未采集（如实记录，见 usability.md）**：真实面板的「初始空 → 数据到达 → 再清空」三态截图、七条路径 × 三态截图、异常降级占位与 `window.__dsbCrash` 可见性。仓库无浏览器自动化依赖，本轮不新增依赖；记为 D 阶段联调补项，未完成前不满足 WI §4 的「必做三件事」。
