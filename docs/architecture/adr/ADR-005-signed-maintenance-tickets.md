# ADR-005：维护通道签名票据与本地信任锚

- 状态：已采纳（现行实现，v2.10.3 回溯记录）
- 日期：2026-12-19（整理日期）
- 相关：`lib/worker/maintenance.js`、`lib/worker/maint-verbs.js`、`lib/worker/maint-ticket.js`、`lib/worker/maint-key-store.js`、`scripts/maint-ticket.mjs`、`scripts/enable-maint-write.ps1`、`lib/index.js`（maint-key / node-op / config-diff）、`tools/board_server.py`（maint_ticket 字段与归属裁剪）

## 背景

副机开启 worker 后，exec 走严格白名单与审批，运维排障（看版本/状态/配置/日志）与远程升级/重启/改配置仍需要一条受控通道。若把维护做成通用命令通道，会与 exec 的 fail-closed 目标冲突；若仅靠板子 token 下发命令，拿到板子权限或任务字段的人即可远程写主机。因此需要把「读」与「写」拆开，并让写动作的授权锚点留在目标副机本地。

## 决策

1. **只读 / 写动词分层**：
   - 只读动词冻结为 `version`、`status`、`config`、`logs`（`MAINTENANCE_VERBS`）；`maintenanceEnabled` 默认 `true` 时可用、免票据；不 spawn 子进程、不读任意路径、不接命令；`logs` 行数只接受 1..200 纯整数（缺省 40）；`config` 只输出经 `redactConfig` 重建的配置（token 类键不出现，URL userinfo 与 query/fragment 敏感参数打码）。
   - 写动词冻结为 `upgrade`、`config-set`、`restart`、`approve`（`WRITE_VERBS` / `MAINT_WRITE_VERBS`）；默认关闭，需副机本地 `maintenanceWriteEnabled: true` 与已安装主控公钥。
2. **本地信任锚**：主控生成 Ed25519 密钥对（`scripts/maint-ticket.mjs keygen` 或 Host `ensureMaintKeyPair`，默认 `~/.dsh/maint/maint-key.json`）；副机本地运行 `scripts/enable-maint-write.ps1 -PublicKey '<主控 publicKey>'` 写入 `worker` 子块的写开关与 `maintAuthPublicKeys`（写前备份、写后复核、失败回滚、幂等），并重启 DSH 生效。私钥不出主控；面板「复制主控公钥」只显示公钥与指纹。
3. **签名一次性票据（Ed25519，v1）**：
   - 签名覆盖字段：`v`、`taskId`、`machine`、`verb`、`payloadHash`、`notBefore`、`notAfter`、`nonce`；规范化 JSON 签名。
   - 约束：票据文本 ≤2048 字符、时间窗 `notAfter - notBefore ≤ 60 分钟`、`notBefore ≤ now ≤ notAfter`、`nonce` 16–128 位 `[A-Za-z0-9_-]+`、`payloadHash` 为 payload 的 SHA-256、`taskId`/`machine`/`verb` 必须与当前任务与上下文逐字匹配（`--task-id` 对 `maint-ticket.mjs sign` 必填）；验签失败/过期/机器或动词或 payload 不匹配/任务不匹配均有独立 reason。
   - 一次性：验签通过且执行前将 nonce 记入 `<stateDir>/maint-used-nonces.json`（原子写、上限 1000 条 FIFO 淘汰），再次出现同 nonce 返回 `maint-ticket-replayed`。
4. **票据随任务下发而不塞进 `goal`**：`goal` 上限 300 字符，装不下 430–450 字符的 base64url 票据；票据走板子独立字段 `maint_ticket`（`/api/create`、`board_dispatch` 的 `ticket` 参数），`task_id` 可取票据内绑定的 `taskId`。`/api/board` 快照按归属裁剪：仅目标机器（`?machine=<自己>` 或机器绑定 token）能看到 `maint_ticket` 与 maint `goal`，其他读法剥离/置空；板子写路径与 `redact_obj` 对 maint 的 `goal`/`maint_ticket` 保留原文以验签。任务完成时 worker 回传原票据供板子做常量时间比对并写 `maint_receipt_verified`。
5. **动作级硬约束**：
   - `config-set`：仅允许 5 个冻结键（`shellTimeoutMs`、`maxOutputBytes`、`maintenanceEnabled`、`agentBudgetMaxPerDay`、`agentTimeoutMs`），值类型校验；默认 `dryRun=true`（严格布尔，非布尔拒绝），仅显式 `dryRun:false` 写盘；写前备份、写后回读复核、失败从备份回滚；allowlist、workerMode、agent*、trustedPackages 等不可远程改。**H-03 加固（`40df077`）**：写盘串行化加锁；拒绝相对 `profileDir`；`cordis.patch.yml` 为符号链接时拒绝写入（防借道改任意目标文件）。
   - `upgrade`：包必须位于 `maintenancePkgDir` 选定路径，拒绝 >128 MiB 或非普通文件（不再整文件读入内存后再判断大小）；**`trustedPackages` 白名单/哈希校验先于解包执行**（H-03）；校验 payload `sha256` 为 64 位 hex 且与包内容一致；默认核对本地 `trustedPackages`（未配置 fail-closed `pkg-trust-unset`；仅显式 `allowUntrustedPackages:true` 绕过），校验通过后解包并受 5000 条目/256 MiB 限制；随后安排重启助手切换目录/回滚并复核。
   - `restart`：只接受受控模板（可从 `payload.delayMs` 夹取 3–60 秒），**重启脚本语法经真实 PowerShell 解析器验证**（H-03）；重启脚本与 `install-manifest.json` 的 sha256 必须一致，缺少清单哈希则拒绝使用；`pwsh` 调用带超时。
   - `approve`：只接受 `{"verb":"approve","taskId":"..."}`；校验任务存在、`mode=agent`、机器归属本机（拒绝空归属/跨机）、状态为 `queued` 或 `blocked` 且 reason 为 `agent-approval-required`；以当前 prompt/model/provider/extras 计算指纹并写本机审批记录，失败则 `approve-write-failed`。
   - **其他 H-03 加固**：`logs` 读取按 UTF-8 BOM 去除首行误判、保留行数上限语义；tar 解包拒绝越界/链接类条目并受条目数与总量限制；`maint-verbs` 结果按先脱敏后截断输出。上述细节以最终 `lib/worker/maint-verbs.js`、`maintenance.js`、`tar.js` 与 `test/worker/v2103-allfix-regressions.test.mjs` 的 ALLFIX-H03-1～H03-4 为准。
6. **票据 TTL 与面板**：CLI `sign` 默认 TTL 600 秒（范围 30–3600），面板自动签发默认 900 秒（15 分钟）；每张票一次性。`board_retry` 对写动词维护任务直接拒绝（票据不可复制），只读动词可重派。`board_dispatch` 与面板会在建单前用同一 `parseMaintenanceGoal` 校验，避免坏 goal 白跑。
7. **宿主自证**：`/api/board/ui/node-upgrade`/`node-restart` 通过 `node-ops` 状态机以「实例号是否变化」判定是否真生效（`verified` / `pending-restart` / `failed`，状态机默认 8 分钟上限、op 保留 10 分钟、最多 200 个 op）；面板每 4 秒轮询 `/node-op` 最多 9 分钟。

## 后果

- 写能力不再随板子 token 扩散：拿到板子 admin 或 App operator 权限不能直接让副机执行写动作，必须再持有主控私钥签出的、绑定任务/机器/动词/payload/时间的票，且副机本地已信任该公钥并打开写开关。
- 运维需要管理密钥生命周期与公钥轮换（playbook §3.5：新钥 → 逐台 merge 公钥 → Host 切换 `maintAuthKeyFile` → 验证后手工删旧公钥/旧钥）。
- 残余风险：私钥文件/副机本地配置权限被攻破可绕过；nonce 表上限 1000 条 FIFO，在票据有效窗内极端高频签票理论上存在旧 nonce 被淘汰后的重放窗口；`state.json` 中 maint 票据明文保存至任务清理；`allowUntrustedPackages: true` 放弃本地白名单。均登记于 [../threat-model.md](../threat-model.md)。

## 证据

- `lib/worker/maintenance.js`（`MAINTENANCE_VERBS`、`MAINT_WRITE_VERBS`、`checkTicket`/`recordNonce` 调用、redact/sanitizeUrl）。
- `lib/worker/maint-ticket.js`（`SIGNED_FIELDS`、`MAX_TICKET_WINDOW_MS=60*60*1000`、`USED_NONCES_FILE`、`MAX_USED_NONCES=1000`、`checkTicket`）。
- `lib/worker/maint-verbs.js`（`WRITE_VERBS`、`MAX_UPGRADE_TGZ_BYTES=128*1024*1024`、`CONFIG_KEY_LOC`、`runApprove`、H-03 加固的 buildRestartScript/upgrade 顺序/config-set 路径校验）。
- `tools/board_server.py`（`_validate_maint_ticket`、`board_snapshot` 归属裁剪、`maint_receipt_verified`）。
- `scripts/maint-ticket.mjs`、`scripts/enable-maint-write.ps1`、`lib/node-ops.js`、`test/worker/v2103-allfix-regressions.test.mjs`（ALLFIX-H03-1～H03-4）、`README.md` 维护通道章节。
