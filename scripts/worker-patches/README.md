# 副机运维辅助脚本（worker-patches）

> v2.9.5 起旧 `dsh-remote-agent` 相关补丁脚本（`patch-followup-role.ps1`、`patch-transport-retry.ps1`）已随 remote-agent 集成一并移除；本目录仅保留仍用于副机运维的通用脚本。

| 脚本 | 解决什么 | 改哪个文件 | 幂等 |
| --- | --- | --- | --- |
| `fix-agent-model.ps1` | 副机没有默认模型 → agent 会话落到 `deepseek-official` 路由，要求 `DEEPSEEK_API_KEY`，首个 turn 本地被拒 | `<profile>\cordis.patch.yml` 追加 `agent-default-model` 段 | 是 |
| `restart-dsh.ps1` | 安全重启：交给计划任务执行（能活过被杀的进程），冷启动要等 4~6 分钟 | 不改代码 | 是 |
| `start-dsh-now.cmd` | 手动恢复：机器被搞成离线、远程通道全断时，到机器前双击 | 不改代码 | 是 |

## 注意

- **不要在 exec 任务里“杀掉宿主再原地拉起”**：宿主一死执行器跟着死，任务记录变孤儿、机器直接失联。用 `restart-dsh.ps1`（计划任务）或到机器前双击 `start-dsh-now.cmd`。
- Electron 冷启动要 4~6 分钟，中途别按“失败”再杀一次。
