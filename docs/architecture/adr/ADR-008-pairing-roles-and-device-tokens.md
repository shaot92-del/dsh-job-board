# ADR-008：手机扫码配对的角色边界与每设备令牌

- 状态：已采纳（现行实现；协议 v2，v2.8.28 起，后续多次安全收紧）
- 日期：2026-12-19（整理日期）
- 相关：`tools/board_server.py`（`_init_token_auth`、`_role_allows`、`do_pair_code`、`_handle_pair`、`_auth_subject`、`do_revoke`）、`lib/board-pairing.js`、`lib/board-net.js`、`lib/index.js`（`/api/board/ui/pair`、`board pair` CLI）、`docs/pairing-protocol-v2.md`、`docs/api-contract.md`

## 背景

局域网内的 HarmonyOS App 需要接入板子，但不能把主机 admin token 交给手机（否则手机丢失/被攻破即全板控制）。同时旧方案使用由 admin token HMAC 派生的静态 `operator`/`viewer` 令牌，一旦泄露无法单独吊销，也无法过期。需要一种一次性扫码换取受限、可过期、可单设备吊销的凭据方案，并确保未配 admin token 或 solo 本机板时安全拒绝。

## 决策

1. **配对码只换受限角色**：`POST /api/pair/code`（admin-only）生成 6 位 Crockford Base32（`[0-A-HJKMNP-TV-Z]{6}`）一次性码，`role` 只允许 `operator` 或 `viewer`；默认 TTL `GP_BOARD_PAIR_TTL_SEC=120` 秒、最多 5 个活跃码、按来源 IP 5 次/分钟限速；未配 admin token 时 `403 role-disabled`；未消费/已用配对码持久化于 `state.pair_codes`（TTL 内重启仍可兑换，兑换/写盘失败回滚内存）。
2. **每设备随机令牌**：`POST /api/pair`（免 token、公开路由、按 IP 5 次/分钟限速）校验并消费配对码，返回 `{ok:true, token, role, board, version:4, expires_in, device_id}`；`token` 是 256 位随机数的 base64url 无填充，仅本次响应返回明文，板子只保存其 SHA-256；`device_id` 形如 `dev-<16 位小写 hex>`。`client:{platform,ver}` 仅截断到 24 字符写入事件用于排障，不参与鉴权。
3. **角色能力最小化**（`_role_allows` + `_POST_ROUTE_CLASSES`）：
   - `viewer`：只能 `GET /api/health`、`GET /api/board`；不能写。
   - `operator`：可读全板；POST 仅 `/api/create` 与 `/api/say`。`/api/create` 仅允许 `task_id` 为 32 位 hex、`mode` 为空或 `agent`（禁止 `exec`/`maint`/携带 `maint_ticket`，否则 403 `mode-forbidden`），`goal` ≤300、`title` ≤120，`machine` 名需符合 `[A-Za-z0-9._:@-]{1,64}`；按设备令牌指纹限速 6 次/分钟、30 次/小时、未终结任务 ≤20（超限 429）；服务端写入 `created_by_role=operator` 与指纹，worker 侧 `executor` 再以 `operator-mode-forbidden` 纵深拦截非 agent 路径；`/api/say` 只能对 `created_by_role=operator` 的任务发言（同一板子的 operator 设备视为同一操作员，按角色而非设备指纹归属，便于换机/重配对后仍可继续；非 operator 创建的任务返回 403 `task-forbidden`，并须带 `task_id`，按设备令牌指纹限速 20 次/分钟、120 次/小时）。
   - 配对码永远不能签发 `admin`；admin token 不下发给 App。
4. **可过期、可吊销、随 admin 轮换失效**：设备记录含 `expires_at`（默认 `GP_BOARD_DEVICE_TTL_SEC=604800` 秒即 7 天，可配置）与 `admin_fp`（以设备令牌为键对当前 admin 指纹做 HMAC-SHA256 取前 16 hex）；`_auth_subject` 校验 token 哈希、角色合法、未过期、`admin_fp` 严格匹配（缺失或不匹配即拒绝）、`x-board-device-id`（若带）一致；`admin` 令牌被移除/轮换后旧设备令牌 fail-closed 失效。`POST /api/revoke`（admin-only）单设备吊销。`last_seen` 每 300 秒最多更新一次，避免 App 轮询触发整份 state 重写。
5. **旧静态派生令牌默认关闭**：`GP_BOARD_LEGACY_APP_TOKENS=1` 才启用由 admin token HMAC 派生的静态 `app-viewer`/`app-operator` 令牌（`/api/health.legacyAppTokensActive` 回显告警）；新部署不启用。
6. **仅真实主机板支持**：solo 本机板（`127.0.0.1`）不支持配对；`/api/board/ui/pair` 仅接受回环 Host 与回环 peer，需配置 admin token、检测到可用局域网 IPv4；`lib/board-net.js` 过滤虚拟网卡并按私网段/物理网卡排序，`lib/board-pairing.js` 对候选 LAN 地址探活（全不可达直接失败且不消耗配对码），探活不带 admin token、拒绝 HTTP 重定向（`redirect:'error'`）且响应体上限 8 MiB。
7. **二维码与 API 契约**：二维码 payload 使用协议 v2、内嵌短期配对码而非长期 token；`docs/pairing-protocol-v2.md` 与随包 `docs/api-contract.md` 固化字段口径（`token` 而非 `device_token`、`version:4` 是配对协议版本、`counts` 8 桶无语义 `cancelled` 等，并记录历史勘误）。

## 后果

- 手机丢失时可单设备 `revoke`；怀疑全面泄露时轮换 admin 并重启板子即可让全部设备令牌立即失效（用户需重新扫码）。
- `/api/pair` 是唯一公开 POST 路由，受 Origin 检查、格式校验与按 IP 限速；XFF 信任仅在 `GP_BOARD_TRUSTED_PROXIES` 配置且反代覆写时生效。
- 残余风险：局域网明文 HTTP 下配对码/设备令牌可被嗅探；配对码 6 位（约 30 bit）但受 5 次/分钟/IP 与 120 秒 TTL、最多 5 活跃码约束；设备令牌明文保存在 App 端；旧静态派生令牌开关若开启会削弱单设备吊销/过期能力；`GP_BOARD_ORIGINS` 不配置时跨站浏览器写被拒但非浏览器客户端（无 Origin）不受影响（仍须带 token）。详见 [../threat-model.md](../threat-model.md) §3.2。

## 证据

- `tools/board_server.py`：`_init_token_auth`、`_derive_app_token`、`_device_admin_fp`、`_role_allows`、`do_pair_code`、`_handle_pair`、`_auth_subject`、`do_revoke`、`_origin_allowed`、`_resolve_client_ip`。
- `lib/board-pairing.js`、`lib/board-net.js`、`lib/index.js` 的 `/api/board/ui/pair` 与 `board pair` CLI。
- `docs/pairing-protocol-v2.md`、`docs/api-contract.md` §0–§3、§7；`test/worker/board-pairing.test.mjs`、`board-server-security.test.mjs`、`board-route-classification.test.mjs`、`packet-pair-payload` 等相关回归。
