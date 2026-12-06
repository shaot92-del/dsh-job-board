# 负向门禁（旧版必须 FAIL）

- bundle: `C:\Users\17827\AppData\Local\Temp\client-2.8.24.js`
- 命令: `$env:SMOKE_BUNDLE='C:\Users\17827\AppData\Local\Temp\client-2.8.24.js'; node scripts/client-render-smoke.mjs`
- 实际 exitCode: 1（期望非 0）
- 判定: PASS（旧版确实失败）
- 日志: `coverage\smoke-client-crash-bundle.log`
