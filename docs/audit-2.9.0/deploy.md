# 2.9.0 部署记录（deploy）

记录时间：2026-12-13（审计 P2-2 补齐）。

## 当前状态：未部署（BLOCKED）

- 本机运行版本仍在 2.8.28（审计期间未重启 DSH）；副机 worker-1 / worker-3 均未安装 2.9.0。
- 因此 `plugin=2.9.0` 版本探针、板上真实 exec/agent 派工、配对真机链路都没有 2.9.0 实测证据。
- 与 WI §0 第 D 项一致：没有部署就不满足发布前置条件。

## 未部署原因

1. 部署需要重启本机 DSH（会中断当前会话），需要用户在场并同意时机。
2. 副机升级走维护通道/共享盘脚本，需要用户授权并在副机在线时执行；worker-1 上一次在线状态需重新确认。
3. npm 发布需要用户提供 OTP（`npm publish` 交互式二次验证），发布权按约定不外包。

## 部署前检查（已就绪）

- 包已构建：`wfcj-dsh-job-board-2.9.0.tgz`，1812385 B / 203 文件；shasum `2e9735bfa94a362ba3a3cfb2617a7efa3bfc2d82`，sha256 `7a4c1fd5b9556c6e768f15dea549444c697ef715a13086e86851b7b5c2058802`（与共享盘同名文件逐字节一致）。
- 升级脚本：`\\fileserver\share\_tools\prep-upgrade-2828.ps1` 为 2.8.28 模板；2.9.0 需按同法生成 `prep-upgrade-2900.cmd/ps1`（基名整体替换 + `$Expect='2.9.0'` 自检）后再下发。
- 回滚：保留 2.8.28 tgz 与 profile 副本；升级失败按维护通道 `goal=version` 核对 `plugin=`，不要以「窗口跑过」为准。

## 部署后必须补的记录

- `plugin=2.9.0` 探针（host + 两台副机）；
- 板上真实派工（worker-1 exec/agent、worker-3）；
- App 与面板真机联调截图（补 `usability.md`）；
- `npm publish` 后核对 `npm view wfcj-dsh-job-board@2.9.0 dist.shasum` 与本地 `npm pack --dry-run` 的 shasum 一致。