# Node 运行时兼容矩阵（v2.9.0）

> 目的：回答“engines >=22 是否等于兼容更高版本”。
> 结论：版本声明只是门槛；**兼容性由实测给出**。本矩阵在 22 / 24 / 26 三个 LTS 上实跑门禁。

## 版本事实（2026-12-13 核对）

| 线 | 最新 | 状态 | EOL | 来源 |
|---|---|---|---|---|
| Node 22 “Jod” | v22.24.0 | Maintenance LTS | 2027-04-30 | https://nodejs.org/en/blog/release/v22.20.0 |
| Node 24 “Krypton” | v24.22.2 | Maintenance LTS（2026-10-20 起） | 2028-04-30 | https://github.com/nodejs/release |
| Node 26 “Lithium” | v26.15.0 | Active LTS（2026-10-28 起） | 2029-04-30 | https://github.com/nodejs/release |

Node 22 并未 EOL，仍在安全修复窗口内；“已淘汰”的说法不成立。
GitHub Actions 的目录里 Node 24 已是较旧运行器 —— 那说的是 **CI runner**，不是本插件的运行时。

## 实测矩阵

| Node | `npm run gate`（复合） | `npm run gate:stable` | `npm run smoke` | pack-check |
|---|---|---|---|---|
| 22.24.0 | PASS exit=0，fail 0 / pass 847 / skip 3 | 未跑（见下方取舍） | 未跑 | 203 文件 / 1,812,385 B |
| 24.22.2 | PASS exit=0 30.6s，850 / 847 / 0 / 3 | 3/3（33.4 / 34.7 / 33.0s） | 15/15 | 203 文件 / 1,812,385 B |
| 26.15.0 | PASS exit=0 34.6s，850 / 847 / 0 / 3 | 3/3（30.8 / 36.6 / 39.2s） | 15/15 | 203 文件 / 1,812,385 B |

日志（强制入库）：

- `compat/node22-gate.log`、`compat/node26-gate.log`、`compat/node26-gate-stable.log`、`compat/node26-smoke.log`
- Node 24 的数字见 `coverage/` 与 `summary.md`（本轮发布即在该版本上采集）

取舍说明：

- Node 22 只跑复合 gate（含 850 项单测 + pack-check + plugcheck + client-render-smoke 等），
  没有像 24/26 一样跑 gate:stable 与 smoke —— 22 是“最低支持线”，验证的是“能跑通”，
  不是“主力开发线”；如要让 22 也进矩阵，跑法相同（`npm run gate:stable` + `npm run smoke`）。
- 三档 pack-check 逐字节一致（1,812,385 B），说明打包产物与 Node 版本无关。
- Node 22 的 `UNDICI-EHPA EnvHttpProxyAgent` 警告来自 npm/undici 对环境代理的处理，非本仓库代码，
  不影响门禁结果。

## 兼容性风险面（人工检查）

| 检查项 | 结果 |
|---|---|
| 已废弃 API（`fs.rmdir` / `new Buffer` / `url.parse` / `util.isArray` / `process.binding` / `punycode`） | 0 处 |
| `--experimental-test-coverage` 可用性 | Node 22/24/26 均可用（audit-collect 依赖；22/26 实跑覆盖） |
| 未处理拒绝策略（Node 22 默认 throw） | 仅注释提及，无代码依赖默认行为 |
| 依赖树 | 无 dependencies / devDependencies（零第三方依赖） |

## 决策

1. **engines 保持 `>=22`**：它只声明下限，本来就允许 26；不要写上界 `<27`，因为那会挡住 27+，
   而我们没有在 27 上实测过，写上界是另一种“未经验证的承诺”。
2. 在 README 的“环境要求”与 CHANGELOG 标注 **tested: 22.24 / 24.22 / 26.15**，让“支持”可被核验。
3. 真正的风险不在版本号，而在未测试的假设：**说兼容 ≠ 跑过**。本矩阵补的就是这段证据。
4. 触发时机：DSH 自身运行时或 Electron 升级、用户报告更高版本问题时，按矩阵方法补测，不靠口头推断。

## 复跑方式

```powershell
$env:Path = "<node目录>;C:\Users\17827\AppData\Local\Programs\Python\Python312;" + $env:Path
cd D:\gp_video\dsh-job-board
npm run gate
npm run gate:stable
npm run smoke
```
