#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
作业板（board）· 四台 DSH 的共享现场

跑在主机上，四台机器通过 HTTP 读写同一份状态：
  GET  /                 浏览器仪表盘（5 秒自动刷新）
  GET  /api/board        当前全场状态 JSON
  POST /api/claim        认领一道工序（原子，撞车返回 409）
  POST /api/beat         心跳/续租（每 10 分钟一次）
  POST /api/release      交活：done / blocked / failed / queued
  POST /api/say          广播一句话（"我在传大文件，别抢带宽"）
  POST /api/seed         从工序清单导入 task_id（只补缺失的，不动已有的）

启动：
  python board_server.py --port 8965
"""

from __future__ import annotations

import argparse
import base64
import copy
import functools
import hashlib
import hmac
import html
import ipaddress
import json
import math
import os
import re
import secrets
import socket
import sys
import threading
import time
import traceback
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

SERVER_START_TIME = time.monotonic()
STATE_LOCK = threading.RLock()
STATE = {
    "updated": 0,
    "tasks": {},
    "machines": {},
    "events": [],
    "devices": {},
    # v2.9.2（R8）：未消费/已用配对码随 state 持久化，板子重启后仍可兑换。
    "pair_codes": {},
}
STATE_PATH = ""
RECONCILE_ERROR = ""  # 最近一次 reconcile 扫描失败的原因（health 里回显）


def _build_id() -> str:
    """进程实际在跑的这份代码的指纹（health 回显，部署后用来确认不是旧进程）。"""
    try:
        with open(__file__, "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()[:12]
    except Exception:
        return ""


BUILD = _build_id()
# v2.10.3（#3）：作业板稳定身份。格式固定，不取自主机名/IP/时间等可预测来源，
# 只在 state 缺键、值非法或 state 损坏被重建时生成；合法值永不轮换。
_BOARD_ID_RE = re.compile(r"^board-[0-9a-f]{32}$")


def _new_board_id() -> str:
    return "board-" + secrets.token_hex(16)


# 随发版与 package.json 同步更新（由 MR-01 机械门禁强校验），
# 确保单文件扁平部署（如共享盘 _tools/board_server.py，无相邻 package.json）时仍返回真实版本号。
SERVER_VERSION = "2.10.7"


def _read_package_version() -> str:
    """裸 Python 启动：优先按 __file__ 定位相邻仓库/包根读取 package.json 的 version；
    单文件扁平部署无 package.json 时回退到随发版同步的内置常量 SERVER_VERSION。启动期调用一次并缓存。"""
    try:
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(root, "package.json"), "r", encoding="utf-8") as f:
            pkg = json.load(f)
        version = pkg.get("version") if isinstance(pkg, dict) else None
        if isinstance(version, str) and version.strip():
            return version.strip()
    except Exception:
        pass
    if isinstance(SERVER_VERSION, str) and SERVER_VERSION.strip():
        return SERVER_VERSION.strip()
    return "unknown"


SERVER_META = {"version": _read_package_version(), "build": str(BUILD)}
DEFAULT_MINUTES = 30
STALE_GRACE = 120  # 租期过期后宽限秒数
ONLINE_WINDOW = 1200  # 20 分钟内有动静就算在线。心跳来自 dsh-team 插件（remoteSyncMs=6s 上报），不是计划任务 gp_presence —— 那个任务从来没装过（复核 F10）；20 分钟 = 连漏很多次才判离线
MAX_BODY_BYTES = 1024 * 1024  # 请求体上限：超过直接拒绝，避免半开连接/超大 body 打满线程
MAX_CAPS_BYTES = 8 * 1024     # v1.3.11（L2）：caps 对象上限
MAX_METRICS_BYTES = 4 * 1024  # v1.3.11（L2）：metrics live 对象上限
MAX_SEED_ITEMS = 200          # v1.3.11（L2）：一次最多导入多少条
MAX_TASKS = int(os.environ.get("GP_BOARD_MAX_TASKS") or 5000)  # v1.3.11（L2）：总数上限；环境变量供测试覆盖
TERMINAL_STATUS = {"done", "failed", "blocked", "superseded"}
TERMINAL_TTL_SEC = 30 * 24 * 3600  # v2.0.7：终态任务保留 30 天，超期才清（审计需要往回看）
MINUTES_MIN, MINUTES_MAX = 1, 1440  # 租约分钟数收敛到 1–1440，负数会让任务立刻过期

# Issue #10-1/#10-2：单调 fencing token（lease_epoch）与异构 Worker 协议。
# - 新 Worker 在 claim 时上报 protocol>=2，板端把本次 attempt 标为 lease_protocol=2（fenced），
#   递增 lease_epoch；之后 beat/mark/release 必须带同一 lease_epoch，过期 token 一律 409 且不改状态。
# - 旧 Worker 不上报 protocol（按 0 处理），claim 仍放行（allowLegacyWorkers 默认 true），
#   该 attempt 记为 lease_protocol=0：只能走 holder-scoped 兼容校验，不具备 fencing 保护。
#   一旦任务被新 Worker/attach/take 接管，lease_protocol 变为 2，旧 Worker 的延迟写入被拒。
WORKER_PROTOCOL_FENCED = 2


# 复审 P3-3：协议门环境变量显式写了非法值时不再静默回落旧协议放行——
# 记录告警（health 的 configWarnings + stderr），按 fail-closed 处理（旧 Worker 被拒）。
BOARD_CONFIG_WARNINGS: list[str] = []


def _strict_env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or not str(raw).strip():
        return default
    v = str(raw).strip().lower()
    if v in ("0", "false", "off", "no"):
        return False
    if v in ("1", "true", "on", "yes"):
        return True
    BOARD_CONFIG_WARNINGS.append(f"{name} 取值非法，已按严格模式处理（false）：请使用 0/1/true/false")
    return False


def _strict_env_min_proto(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or not str(raw).strip():
        return default
    s = str(raw).strip()
    # Tester P3-2：minWorkerProtocol 为最多 9 位 ASCII 十进制数字，前导零也占位数，越界按 fail-closed 回退 2 并告警（同时避免超长纯数字触发 Python int() 转换上限抛 ValueError）。
    if 1 <= len(s) <= 9 and all("0" <= c <= "9" for c in s):
        return int(s)
    BOARD_CONFIG_WARNINGS.append(f"{name} 取值非法，已按严格模式处理（2）：请使用 0..999999999 的非负整数")
    return WORKER_PROTOCOL_FENCED


ALLOW_LEGACY_WORKERS = _strict_env_bool("GP_BOARD_ALLOW_LEGACY_WORKERS", True)
MIN_WORKER_PROTOCOL = _strict_env_min_proto("GP_BOARD_MIN_WORKER_PROTOCOL", 0)
if BOARD_CONFIG_WARNINGS:
    print("[board_server] 协议门配置告警：" + "；".join(BOARD_CONFIG_WARNINGS), file=sys.stderr)
# 兼容旧 Worker 时，仅当显式配置 minWorkerProtocol 才会高于 0；关闭 allowLegacyWorkers
# 等价于把最低协议抬到 fenced（2），旧 Worker 的 claim 返回 409 legacy-worker-disabled。
EFFECTIVE_MIN_WORKER_PROTOCOL = max(
    MIN_WORKER_PROTOCOL, 0 if ALLOW_LEGACY_WORKERS else WORKER_PROTOCOL_FENCED
)


def _load_trusted_proxies(raw: str | None = None) -> list[ipaddress.IPv4Network | ipaddress.IPv6Network]:
    """R-09：解析 GP_BOARD_TRUSTED_PROXIES（逗号分隔 IP 或 CIDR）；非法项打 warn 并跳过。"""
    src = os.environ.get("GP_BOARD_TRUSTED_PROXIES", "") if raw is None else raw
    nets: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for part in (src or "").split(","):
        item = part.strip()
        if not item:
            continue
        try:
            nets.append(ipaddress.ip_network(item, strict=False))
        except ValueError:
            print(f"[board_server] warn: 忽略非法 GP_BOARD_TRUSTED_PROXIES 项: {item!r}", file=sys.stderr)
    return nets


TRUSTED_PROXIES = _load_trusted_proxies()


def _is_trusted_proxy(ip_str: str) -> bool:
    if not ip_str or not TRUSTED_PROXIES:
        return False
    try:
        addr = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    candidates = [addr]
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        candidates.append(addr.ipv4_mapped)
    return any(a.version == net.version and a in net for a in candidates for net in TRUSTED_PROXIES)


def _resolve_client_ip(peer_ip: str, xff: str | None) -> str:
    """R-09：仅当 socket peer 命中受信代理名单时解析 X-Forwarded-For；
    从右向左跳过受信代理跳点，取最右一个非受信 IP，防止远端伪造最左 127.0.0.1 绕过 is_local。
    v2.10.0（外审 P0-03）：候选必须是合法 IP（否则忽略，不把畸形串当 IP 传给 is_local 判断），
    且所有候选都不可用时退回 socket peer。"""
    peer = (peer_ip or "").strip()
    if not _is_trusted_proxy(peer):
        return peer
    parts = [p.strip() for p in (xff or "").split(",") if p.strip()]
    for cand in reversed(parts):
        try:
            ipaddress.ip_address(cand)
        except ValueError:
            continue
        if not _is_trusted_proxy(cand):
            return cand
    return peer


def prune_terminal_tasks(evict_for_capacity: bool = False, max_age_sec: float | None = None, keep_terminal: int | None = None, free_slots: int | None = None) -> int:
    """终态任务清理：
    1) 默认清理超过 TERMINAL_TTL_SEC（30 天）的终态任务；
    2) 当 evict_for_capacity=True 且总任务数仍 >= MAX_TASKS 时，按 updated_at 从旧到新
       淘汰最早的终态任务直到留出空位（绝不触碰 queued/claimed/running/stale 等活跃任务）；
    3) 管理接口 /api/prune 可指定 max_age_sec 或 keep_terminal 主动清理。"""
    ttl = TERMINAL_TTL_SEC if max_age_sec is None else max(0.0, float(max_age_sec))
    cut = time.time() - ttl
    removed = 0
    terminal_items: list[tuple[float, str]] = []
    for tid in list(STATE["tasks"].keys()):
        t = STATE["tasks"].get(tid) or {}
        if (t.get("status") or "") not in TERMINAL_STATUS:
            continue
        try:
            ts = float(t.get("updated_at") or t.get("created_at") or 0)
        except (TypeError, ValueError):
            ts = 0.0
        if ts and ts < cut:
            STATE["tasks"].pop(tid, None)
            removed += 1
        else:
            terminal_items.append((ts, tid))
    if keep_terminal is not None and len(terminal_items) > keep_terminal:
        terminal_items.sort(key=lambda x: x[0])
        to_drop = len(terminal_items) - max(0, int(keep_terminal))
        for _, tid in terminal_items[:to_drop]:
            if STATE["tasks"].pop(tid, None) is not None:
                removed += 1
        terminal_items = terminal_items[to_drop:]
    if evict_for_capacity and terminal_items:
        # v2.9.9（P3-2）：容量淘汰按「本次要插入多少条」腾位。free_slots 缺省 1（do_create
        # 单条插入的旧语义：腾到 MAX_TASKS-1，插入后正好 MAX_TASKS）。do_seed 批量插入时传
        # len(new_tids)，一次腾出足够空位，避免「只腾 1 个 → 仍超 → 413 但已删终态」的内存/
        # 磁盘分叉。
        slots = 1 if free_slots is None else max(0, int(free_slots))
        target_len = MAX_TASKS - slots
        excess = len(STATE["tasks"]) - target_len
        if excess > 0:
            terminal_items.sort(key=lambda x: x[0])
            for _, tid in terminal_items[:excess]:
                if STATE["tasks"].pop(tid, None) is not None:
                    removed += 1
    return removed

# ---------------------------------------------------------------- 秘密脱敏
# v3.2（安全审计 C1）：远端日志是不可信输入，板子把它拼进 note、再经 /api/board 广播，
# 于是任何一次把令牌打进 stdout 的运维动作都会在 15 秒内变成"公开发布"。
# 入站（写 note）与出口（序列化）各过一遍同样的过滤器。
_COOKIE_REDACT_RE = re.compile(r"(?i)\b((?:set-)?cookie\s*[:=]\s*)[^\r\n]+")
_SECRET_RULES = [
    # v2.10.3（SEC-03 同步 + TR-04 收紧）：Authorization 任意 scheme 或裸值最前整体替换，与 log.js / solo-board.mjs 同源
    re.compile(r"(?i)(\bauthorization[\"']?[ \t]*[:=][ \t]*[\"']?)(?:(?:[A-Za-z][A-Za-z0-9._-]{0,31}[ \t]+(?!(?:set-cookie|cookie|x-board-token|x-board-ui-session|authorization)\b))?(?:(?:[A-Za-z0-9._-]+(?:[ \t]+=[ \t]*(?:\"(?:\\.|[^\"\\\r\n])*\"|'(?:\\.|[^'\\\r\n])*'|[^\s'\",;}]+)|=[ \t]*(?:\"(?:\\.|[^\"\\\r\n])*\"|'(?:\\.|[^'\\\r\n])*')|=[^\s'\",;}]+))|(?:[A-Za-z0-9._-]+:[ \t]*(?:\"(?:\\.|[^\"\\\r\n])*\"|'(?:\\.|[^'\\\r\n])*'|[^\s'\",;}]+))|(?:\"(?:\\.|[^\"\\\r\n])*\"|'(?:\\.|[^'\\\r\n])*'|[^\s'\",;}]+))(?:(?:[ \t]*,?[ \t]*)(?!(?:set-cookie|cookie|x-board-token|x-board-ui-session|authorization)\b)[A-Za-z0-9._-]+(?:[ \t]+=[ \t]*(?:\"(?:\\.|[^\"\\\r\n])*\"|'(?:\\.|[^'\\\r\n])*'|[^\s'\",;}]+)|=[ \t]*(?:\"(?:\\.|[^\"\\\r\n])*\"|'(?:\\.|[^'\\\r\n])*')|=[^\s'\",;}]+))*)"),
    re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=\-]{8,}"),
    re.compile(r"eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]*"),
    re.compile(r"nt_[0-9a-fA-F]{32}"),
    re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}"),
    re.compile(r"github_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"sk-[A-Za-z0-9_\-]{20,}"),
    re.compile(r"AQ\.[A-Za-z0-9_\-]{30,}"),
    re.compile(r"MC4CAQAwBQYDK2Vw[A-Za-z0-9+/=]{40,}"),
    re.compile(r"(?i)(?:--token|-token)\s+['\"]?[^\s'\",;}]+"),
    re.compile(r"(?i)(\b(?:private[_-]?key(?:b64)?|x-board-token|x-board-ui-session|session[_-]?token|session[_-]?id|nodetoken|node_token|access_token|api[_-]?key|token|secret|password|boardToken|workerToken|agentToken)\b\s*['\"]?\s*[:=]\s*['\"]?)[^\s'\",;}]+"),
    re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    re.compile(r"(?i)(\baws_secret_access_key\b[\"']?[ \t]*[:=][ \t]*[\"']?)[^\s'\",;}]+"),
    re.compile(r"xox[baprs]-[A-Za-z0-9\-]{10,}"),
    re.compile(r"glpat-[A-Za-z0-9_\-]{20,}"),
    re.compile(r"npm_[A-Za-z0-9]{36}"),
    re.compile(r"\b(?:sk|rk)_live_[A-Za-z0-9]{16,}"),
    re.compile(r"://[^/\s:@]+:[^/\s@]+@"),
    re.compile(r"(?i)((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[\"']?[ \t]*[:=][ \t]*[\"']?)[^\s,'\";}]{6,}"),
    re.compile(r"(\bpwd[\"']?[ \t]*[:=][ \t]*[\"']?)[^\s,'\";}]{6,}"),
    # v2.8.15（P3 裸 PEM）：多行私钥以前整段漏出（单行规则只认 BEGIN 行）。
    # 与 lib/solo-board.mjs 的 REDACT_RULES 同步（JS 侧用 [\s\S]）。
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----", re.S),
]
# 40–128 位十六进制按凭证处理；只有紧跟 sha256/digest 标签的规范摘要才豁免。
# 40 位 git SHA 在 note/日志里仍会被误伤（可接受），但任务 goal 走 redact(hex=False)
# 保留原指令，避免把操作员写的提交号改写后再交给模型。
_HEX_REDACT_RE = re.compile(r"(?<![0-9a-zA-Z])[0-9a-fA-F]{40,128}(?![0-9a-zA-Z])")
_HEX_LABEL_RE = re.compile(r"(?:sha256|digest)\s*[:=]\s*$", re.I)
_SHA256_RE = re.compile(r"[0-9a-fA-F]{64}")


def _redact_hex(text: str) -> str:
    def repl(match: re.Match) -> str:
        val = match.group(0)
        # v2.9.9（P3/安全）：标签豁免收紧 —— 只有「sha256/digest 标签 + 恰好 64 位」
        # 的规范摘要才保留原文；其它长度（40 位 git SHA、128 位长 hex、长 base64 段）
        # 一律脱敏，避免在 note 里写 `sha256:<任意长 hex>` 就绕过过滤。
        if _SHA256_RE.fullmatch(val):
            prefix = text[max(0, match.start() - 24):match.start()]
            if _HEX_LABEL_RE.search(prefix):
                return val
        return "<redacted>"
    return _HEX_REDACT_RE.sub(repl, text)


def _redact_active_tokens(text: str) -> str:
    if not isinstance(text, str) or not text:
        return text
    out = text
    for secret in globals().get("BOARD_TOKENS", ()):
        if secret:
            out = out.replace(secret, "<redacted>")
    for secret in (globals().get("_APP_TOKENS") or {}).values():
        if secret:
            out = out.replace(secret, "<redacted>")
    for secret in list(globals().get("_RECENT_DEVICE_TOKENS") or ()):
        if secret:
            out = out.replace(secret, "<redacted>")
    return out


def redact(text, hex_values: bool = True):
    if not isinstance(text, str) or not text:
        return text
    def _rule_repl(match: re.Match) -> str:
        prefix = match.group(1) if match.groups() else ""
        return f"{prefix}<redacted>"
    out = _COOKIE_REDACT_RE.sub(r"\1<redacted>", text)
    for pat in _SECRET_RULES:
        out = pat.sub(_rule_repl, out)
    if hex_values:
        out = _redact_hex(out)
    # 当前生效 token 可能不是某个已知 token 格式；也按字面值保护。
    return _redact_active_tokens(out)


def redact_obj(obj, *, allow_maint_task: bool = False):
    if isinstance(obj, str):
        return redact(obj)
    if isinstance(obj, list):
        return [redact_obj(x) for x in obj]
    if isinstance(obj, dict):
        # 仅顶层任务字典在调用方显式 allow_maint_task=True 时放行 maint 的 goal/maint_ticket；
        # 嵌套 caps/live/子字典绝不豁免，且即使放行也仍擦除活跃 auth token 字面值。
        is_maint = allow_maint_task and str(obj.get("mode") or "").strip().startswith("maint")
        if is_maint:
            return {
                k: (
                    _redact_active_tokens(v)
                    if k in ("goal", "maint_ticket") and isinstance(v, str)
                    else redact_obj(v)
                )
                for k, v in obj.items()
            }
        return {
            k: (
                redact(v, hex_values=False)
                if allow_maint_task and k == "goal" and isinstance(v, str)
                else redact_obj(v)
            )
            for k, v in obj.items()
        }
    return obj


# ---------------------------------------------------------------- 状态持久化
def now() -> int:
    return int(time.time())

def _txt(value, limit: int = 0, hex_values: bool = True) -> str:
    """写入边界脱敏：落盘前就把令牌类内容换成 <redacted>，不要等到出口。

    v3.2（安全审计 C1）：只做出口红act 会把明文留在 state.json / 远端日志里，
    这些文件还会被镜像同步出去。
    """
    out = redact(str(value or ""), hex_values=hex_values)
    return out[:limit] if limit else out


# 不可见控制字符：NUL/退格/ESC 等会破坏日志与终端；goal 保留换行/制表符，
# model 作为单行标识符则全部剥掉。
_HIDDEN_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")
_MODEL_CTRL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]")


def _clean_goal(value) -> str:
    return _HIDDEN_CTRL_RE.sub("", str(value or ""))


def _clean_model(value) -> str:
    return _MODEL_CTRL_RE.sub("", str(value or ""))




def _safe_int(value, default: int = 0) -> int:
    """把 state.json 里的任意值安全转 int（坏记录不炸整个请求）。"""
    try:
        return int(value or default)
    except (TypeError, ValueError):
        return default


def _devices_dict() -> dict:
    """设备表统一入口：state.json 被改成 list/None 时自愈为 dict（配对/吊销/鉴权共用）。"""
    devices = STATE.get("devices")
    if not isinstance(devices, dict):
        devices = {}
        STATE["devices"] = devices
    return devices


def _minutes(body: dict, default: int) -> int:
    """租约分钟数收敛：非数字/负数/超大值一律夹到 [1, 1440]。

    v3.2（安全审计 M3）：以前负数会让任务立刻过期、超大值等于永久占用、非数字直接把
    异常回显成 500。
    """
    try:
        n = int(body.get("minutes") or default)
    except Exception:
        n = default
    return max(MINUTES_MIN, min(MINUTES_MAX, n))


def migrate_operator_tasks() -> bool:
    """SEC-2828-01：迁移/阻断旧 state 中 operator 来源的未终结异常任务（空 mode 归一 agent，非 agent 强制 blocked）。"""
    changed = False
    for tid, t in (STATE.get("tasks") or {}).items():
        if not isinstance(t, dict):
            continue
        if str(t.get("created_by_role") or "").strip().lower() != "operator":
            continue
        if (t.get("status") or "") in TERMINAL_STATUS:
            continue
        raw_mode = t.get("mode")
        if raw_mode is not None and not isinstance(raw_mode, str):
            t["status"] = "blocked"
            t["reason"] = "operator-mode-forbidden"
            t.pop("dispatch", None)
            t["updated_at"] = now()
            add_event("blocked", t.get("machine") or "host", tid, "sec-2828-01 operator non-string mode blocked")
            changed = True
            continue
        mode_val = (raw_mode or "").strip()
        if mode_val == "":
            t["mode"] = "agent"
            if (t.get("status") or "") == "queued":
                t["note"] = ""
            t["updated_at"] = now()
            add_event("migrate", t.get("machine") or "host", tid, "sec-2828-01 operator empty mode -> agent")
            changed = True
        elif mode_val != "agent":
            t["status"] = "blocked"
            t["reason"] = "operator-mode-forbidden"
            t.pop("dispatch", None)
            t["updated_at"] = now()
            add_event("blocked", t.get("machine") or "host", tid, "sec-2828-01 operator non-agent mode blocked")
            changed = True
    return changed


def _rotate_corrupt_backups(prefix: str, keep: int = 5) -> None:
    """v2.9.9（P3）：state.json 损坏备份只保留最近 keep 份，避免反复损坏时无限堆积。"""
    try:
        directory = os.path.dirname(prefix) or "."
        base = os.path.basename(prefix)
        found = []
        for name in os.listdir(directory):
            if not name.startswith(base + ".corrupt."):
                continue
            path = os.path.join(directory, name)
            try:
                found.append((os.path.getmtime(path), path))
            except OSError:
                continue
        found.sort(reverse=True)
        for _, path in found[keep:]:
            try:
                os.unlink(path)
            except OSError:
                pass
    except OSError:
        pass


def _check_str_fields(body: dict, fields) -> tuple[int, dict] | None:
    for _f in fields:
        if body.get(_f) is not None and not isinstance(body.get(_f), str):
            return 400, {"error": "invalid-field", "field": _f, "hint": f"{_f} 必须是字符串"}
    return None


def load_state() -> None:
    global STATE
    global _PAIR_CODES
    if STATE_PATH and os.path.exists(STATE_PATH):
        try:
            with open(STATE_PATH, "r", encoding="utf-8") as f:
                loaded = json.load(f)
            if not isinstance(loaded, dict):
                raise ValueError(f"state.json root must be object, got {type(loaded).__name__}")
            STATE = loaded
        except Exception as exc:
            backup = STATE_PATH + ".corrupt." + str(int(time.time()))
            try:
                os.replace(STATE_PATH, backup)
                _rotate_corrupt_backups(STATE_PATH, 5)
                sys.stderr.write("state.json 损坏，已备份到 %s：%s\n" % (backup, exc))
            except Exception as bexc:
                sys.stderr.write("state.json 损坏且备份失败：%s / %s\n" % (exc, bexc))
            STATE = {
                "updated": 0,
                "tasks": {},
                "machines": {},
                "events": [],
                "devices": {},
                "pair_codes": {},
            }
    if not isinstance(STATE.get("tasks"), dict):
        STATE["tasks"] = {}
    if not isinstance(STATE.get("machines"), dict):
        STATE["machines"] = {}
    if not isinstance(STATE.get("events"), list):
        STATE["events"] = []
    if not isinstance(STATE.get("devices"), dict):
        STATE["devices"] = {}
    # v2.9.2（R8）：把配对码表接到 state 上（同一对象），issue/consume 后照常 save_state。
    # 旧 state 没有该键就补一个空表；损坏成非 dict 时重建，避免整板起不来。
    pair_codes = STATE.get("pair_codes")
    if not isinstance(pair_codes, dict):
        pair_codes = {}
        STATE["pair_codes"] = pair_codes
    _PAIR_CODES = pair_codes
    # v2.10.3（#3）：boardId 与 tasks/machines 等同级落在 state.json 顶层。
    # 缺失/空串/非法（或 state 损坏后重建出的全新 STATE）才生成；合法值永不重写。
    board_id = STATE.get("boardId")
    board_id_needs_write = not isinstance(board_id, str) or not _BOARD_ID_RE.fullmatch(board_id)
    if board_id_needs_write:
        STATE["boardId"] = _new_board_id()
    # LOG-03：恢复时仅对 running 任务（running→running 心跳可能延迟落盘）用
    # updated_at + 保守余量兜底 lease_until；跳过 claimed 及显式极小租约（如测试造 stale）。
    tasks_map = STATE.get("tasks")
    if isinstance(tasks_map, dict) and _RECOVERY_LEASE_GRACE_SEC > 0:
        for t in tasks_map.values():
            if not isinstance(t, dict):
                continue
            if t.get("status") != "running":
                continue
            try:
                upd = int(t.get("updated_at") or 0)
                cur_lease = int(t.get("lease_until") or 0)
            except (TypeError, ValueError):
                continue
            if upd > 0 and cur_lease > 1_000_000_000 and (upd - cur_lease) <= 3600:
                floor_lease = upd + _RECOVERY_LEASE_GRACE_SEC
                if cur_lease < floor_lease:
                    t["lease_until"] = floor_lease
    # Issue #10-1：旧状态文件没有 lease_epoch / lease_protocol。缺字段或非法值迁移为 0
    # （下一次 claim/take/attach/untake 时递增为 1），不触碰其它字段、不丢任务。
    epoch_migrated = False
    for t in STATE["tasks"].values():
        if not isinstance(t, dict):
            continue
        raw_epoch = t.get("lease_epoch")
        ok_epoch = isinstance(raw_epoch, int) and not isinstance(raw_epoch, bool) and raw_epoch >= 0
        if not ok_epoch:
            t["lease_epoch"] = 0
            epoch_migrated = True
        raw_proto = t.get("lease_protocol")
        ok_proto = isinstance(raw_proto, int) and not isinstance(raw_proto, bool) and raw_proto in (0, WORKER_PROTOCOL_FENCED)
        if not ok_proto:
            t["lease_protocol"] = 0
            epoch_migrated = True
    changed_machines = migrate_machines()
    changed_operator = migrate_operator_tasks()
    if changed_machines or changed_operator or board_id_needs_write or epoch_migrated:
        try:
            save_state()
        except OSError as exc:
            # 写盘失败不崩、不改任务数据：boardId 本次用内存值，后续写盘会带上它；
            # 若进程在写盘恢复前退出，下次启动按「键缺失」再生成一个。
            sys.stderr.write(
                "boardId/状态初始化写盘失败（boardId 暂仅保留在内存，重启后会重新生成）：%s\n" % exc
            )
            sys.stderr.flush()


_STATE_DIRTY = False
_STATE_FLUSH_SEC = 30.0
_BEAT_FLUSH_ADVANCE_SEC = max(1, int(os.environ.get("GP_BOARD_BEAT_FLUSH_SEC") or 5))
_RECOVERY_LEASE_GRACE_SEC = max(0, int(os.environ.get("GP_BOARD_RECOVERY_LEASE_GRACE_SEC") or 30))
_LAST_SAVED_LEASE: dict[str, int] = {}


def _state_snapshot() -> str:
    """在锁内单次序列化 STATE，避免双重编码与并发修改。"""
    with STATE_LOCK:
        STATE["updated"] = now()
        return json.dumps(STATE, ensure_ascii=False, indent=1)


def _write_snapshot(text: str) -> None:
    # R-06（测试钩子）：GP_BOARD_TEST_SAVE_FAIL=1 时强制写盘失败，用于验证
    # 「失败回滚内存 + 客户端 500 state-write-failed」。仅测试用，切勿在生产设置。
    if os.environ.get("GP_BOARD_TEST_SAVE_FAIL") == "1":
        raise OSError("simulated save failure (GP_BOARD_TEST_SAVE_FAIL)")
    # v2.8.7（外审 F-05）：固定 .tmp 名在并发写时会撞 WinError 32。
    # 唯一临时名 + 有限次重试；失败时保留 dirty 交给下一轮。
    tmp = "%s.tmp-%d-%s" % (STATE_PATH, os.getpid(), os.urandom(4).hex())
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)
        f.flush()
        try:
            os.fsync(f.fileno())
        except OSError:
            pass
    last = None
    for i in range(5):
        try:
            os.replace(tmp, STATE_PATH)
            return
        except (PermissionError, OSError) as exc:
            last = exc
            time.sleep(0.05 * (i + 1))
    try:
        os.unlink(tmp)
    except OSError:
        pass
    raise last


def save_state(immediate: bool = True) -> None:
    """默认同步落盘；immediate=False 只标脏，由后台每 30s 合并写一次。

    与 flush_state_if_dirty 共享 STATE_LOCK（RLock），防止合并写用旧快照覆盖同步写。
    """
    global _STATE_DIRTY
    if not STATE_PATH:
        return
    with STATE_LOCK:
        if not immediate:
            _STATE_DIRTY = True
            return
        _write_snapshot(_state_snapshot())
        _STATE_DIRTY = False
        _LAST_SAVED_LEASE.clear()


def flush_state_if_dirty() -> None:
    global _STATE_DIRTY
    if not STATE_PATH:
        return
    with STATE_LOCK:
        if not _STATE_DIRTY:
            return
        try:
            _write_snapshot(_state_snapshot())
            _STATE_DIRTY = False
            _LAST_SAVED_LEASE.clear()
        except Exception as exc:
            sys.stderr.write("state 合并写失败：%s\n" % exc)


def _state_flusher() -> None:
    while True:
        time.sleep(_STATE_FLUSH_SEC)
        flush_state_if_dirty()


def add_event(kind: str, machine: str = "", task: str = "", text: str = "") -> None:
    STATE["events"].append({
        "t": now(),
        "kind": kind,
        "machine": redact(str(machine or "")),
        "task": str(task or ""),
        "text": redact(str(text or "")),
    })
    STATE["events"] = STATE["events"][-200:]


# ---------------------------------------------------------------- 机器名归一
# 老脚本（board-presence.ps1 不带 -Machine 时）直接拿 $env:COMPUTERNAME 上报，
# 这里按环境变量里的映射把 hostname 折回规范名，历史数据在启动时迁移一次。
# 未配置时映射为空；换机器/换机房时用 DSH_MACHINE_HOSTNAMES 注入 JSON 对象。
DEFAULT_MACHINE_ALIASES = {}


def _norm_machine(name) -> str:
    return re.sub(r"[^a-z0-9]", "", str(name or "").lower())


def _load_machine_aliases() -> dict:
    # DSH_MACHINE_HOSTNAMES is authoritative when non-empty. The legacy variable is
    # consulted only when it is unset/empty; malformed DSH JSON fails closed to {}.
    raw = (os.environ.get("DSH_MACHINE_HOSTNAMES") or "").strip()
    if not raw:
        raw = (os.environ.get("GP_BOARD_ALIASES_JSON") or "").strip()
    if not raw:
        return dict(DEFAULT_MACHINE_ALIASES)
    try:
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError("expected JSON object")
        aliases = {}
        for host, machine_raw in data.items():
            host_text = str(host).strip()
            machine = machine_raw.strip().lower() if isinstance(machine_raw, str) else ""
            host_key = _norm_machine(host_text)
            if (not re.fullmatch(r"[A-Za-z0-9._-]{1,255}", host_text)
                    or not host_key
                    or not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}", machine)):
                sys.stderr.write("DSH_MACHINE_HOSTNAMES 映射项无效；已跳过该项\n")
                continue
            if host_key in aliases:
                sys.stderr.write("DSH_MACHINE_HOSTNAMES 归一化键冲突；已跳过后续重复项\n")
                continue
            aliases[host_key] = machine
        return aliases
    except Exception:
        sys.stderr.write("DSH_MACHINE_HOSTNAMES 映射 JSON 无效；本次使用空映射\n")
        return dict(DEFAULT_MACHINE_ALIASES)


MACHINE_ALIASES = _load_machine_aliases()


def migrate_machines() -> bool:
    """把别名机器合并进规范名；返回是否有改动。"""
    changed = False
    old = STATE.get("machines") or {}
    merged: dict = {}
    for name, rec in old.items():
        canon = MACHINE_ALIASES.get(_norm_machine(name), name)
        if canon != name:
            changed = True
        rec = dict(rec or {})
        if canon in merged:
            prev = merged[canon]
            keep, other = (rec, prev) if _safe_int(rec.get("last_seen", 0)) >= _safe_int(prev.get("last_seen", 0)) else (prev, rec)
            combo = dict(other)
            combo.update({k: v for k, v in keep.items() if v not in (None, "", {}, [])})
            merged[canon] = combo
            changed = True
        else:
            merged[canon] = rec
    if changed:
        STATE["machines"] = merged
    for t in (STATE.get("tasks") or {}).values():
        m = t.get("machine")
        if m:
            canon = MACHINE_ALIASES.get(_norm_machine(m))
            if canon and canon != m:
                t["machine"] = canon
                changed = True
    return changed


def _canon_machine(name: str) -> str:
    """大小写不同视为同一台机器，复用已存在的写法（防止 worker-1/WORKER-1 分裂）。
    SEC-24-01 / decisions.md D4：显示名 caps.alias 只用于展示，绝不参与身份折叠与授权判定，
    防止任意机器通过自报 alias 冒充未注册机器读写/抢占其任务。"""
    if not name:
        return name
    alias = MACHINE_ALIASES.get(_norm_machine(name))
    if alias:
        return alias
    low = name.lower()
    with STATE_LOCK:
        for k in STATE["machines"]:
            if k.lower() == low:
                return k
    return name


def _resolve_display_machine(name: str) -> str:
    """仅用于非鉴权路径（如 admin attach）的显示名查找；鉴权与归属判定严禁调用。"""
    canon = _canon_machine(name)
    if not canon or canon in STATE["machines"]:
        return canon
    low = canon.strip().lower()
    for k, m in STATE["machines"].items():
        caps = m.get("caps") if isinstance(m, dict) else None
        al = caps.get("alias") if isinstance(caps, dict) else None
        if isinstance(al, str) and al.strip() and al.strip().lower() == low:
            return k
    return canon


_ALIAS_STRIP = re.compile(r"[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")


def _alias_key(v: str) -> str:
    """显示名归一：去控制/零宽/bidi，只留字母数字，用于唯一性比较。"""
    s = _ALIAS_STRIP.sub("", str(v or ""))
    # v2.6.9：保留 CJK 与空白，避免「主机 甲」与「主机甲」被折叠成同一个 key。
    s = re.sub(r"[^0-9a-z\u4e00-\u9fff\s]", "", s.casefold())
    return re.sub(r"\s+", " ", s).strip()


def touch_machine(machine: str, current: str = "", note: str = "") -> None:
    machine = _canon_machine(machine)
    m = STATE["machines"].get(machine) or {}
    if current:
        m["current"] = current
    if note:
        m["note"] = note
    m["last_seen"] = now()
    STATE["machines"][machine] = m


def is_online(m: dict) -> bool:
    # v2.9.9（P3）：last_seen 可能是被写坏的字符串/None —— 用 _safe_int 容错，
    # 避免单条坏数据把整个全板快照读崩。
    return bool(m) and (now() - _safe_int(m.get("last_seen", 0)) <= ONLINE_WINDOW)


def effective_task(t: dict) -> dict:
    """把租期过期的 claimed 标成 stale（只在读的时候算，不改盘）"""
    t = dict(t)
    if t.get("status") in ("claimed", "running"):
        # v2.9.9（P3）：lease_until 坏值按 0 处理，坏记录不拖垮全板读。
        if now() > _safe_int(t.get("lease_until", 0)) + STALE_GRACE:
            t["status"] = "stale"
    return t


def board_snapshot(ticket_for_machine: str = "", events_for_machine: str = "") -> dict:
    """全量快照。

    v2.7.25（安全审计 B-1）：`maint_ticket` 是 bearer 凭据，以前整份快照原样带出去 ——
    任何拿到 board token 的人（面板「复制 JSON」、board_list 工具、HTML 页）都能读到一张
    仍在有效期内的写授权。现在只有「请求者声明自己就是该任务的目标机器」（?machine=<自己>）
    时才返回该任务的票：副机 worker 取快照时带自己的 machine，其余读法一律看不到票。
    """
    who = _canon_machine(str(ticket_for_machine or "").strip()).lower()
    with STATE_LOCK:
        tasks = {}
        for k, v in STATE["tasks"].items():
            if not isinstance(v, dict):
                continue
            t = effective_task(v)
            t.pop("created_by_fp", None)
            is_owner = bool(who) and _canon_machine(str(t.get("machine") or "").strip()).lower() == who
            if not is_owner:
                t.pop("maint_ticket", None)
                # v2.9.9（P3-5b）：maint 的 goal 是签名写 payload（内含命令/参数/摘要），
                # 与非 owner 看不到 maint_ticket 同理按归属裁剪 —— 只有目标机器本人
                # （?machine=<自己>，即 owner）能看到；面板/HTML/其它读法一律置空，减少
                # maint goal 暴露面。mode 用前缀判定以兼容被截断的 "maintenanc"。
                if str(t.get("mode") or "").strip().startswith("maint"):
                    t["goal"] = ""
            tasks[k] = redact_obj(t, allow_maint_task=True)
        machines = {}
        for name, m in STATE["machines"].items():
            if not isinstance(m, dict):
                continue
            machines[name] = {
                "online": is_online(m),
                "current": m.get("current", ""),
                "note": redact(m.get("note", "")),
                "last_seen": m.get("last_seen", 0),
                "caps": redact_obj(m.get("caps")),
                "caps_at": m.get("caps_at", 0),
                "live": redact_obj(m.get("live")),
                "live_at": m.get("live_at", 0),
            }
        return {
            "now": now(),
            "updated": STATE.get("updated", 0),
            # v2.10.3（#3）：板子稳定身份 + 服务端版本/构建指纹（启动期缓存，不随请求重读）。
            "boardId": STATE.get("boardId", ""),
            "server": {"version": SERVER_META["version"], "build": SERVER_META["build"]},
            "machines": machines,
            "tasks": tasks,
            "events": [
                redact_obj(e) for e in STATE["events"]
                if isinstance(e, dict) and (
                    not str(events_for_machine or "").strip()
                    or _canon_machine(str(e.get("machine") or "")).lower()
                    == _canon_machine(str(events_for_machine).strip()).lower()
                )
            ][-30:],
            "counts": {
                s: sum(1 for t in tasks.values() if t.get("status") == s)
                for s in ("queued", "claimed", "running", "done", "blocked", "failed", "stale", "superseded")
            },
        }


# ---------------------------------------------------------------- 动作
class StateWriteError(Exception):
    """R-06（FIX-09）：save_state 写盘失败已回滚内存，向上抛给 HTTP 层回 500 state-write-failed。"""


def _rebind_state_aliases() -> None:
    """回滚/整体替换 STATE 后，把模块级 STATE 子对象别名重新绑定到恢复后的对象。

    `_PAIR_CODES` 是指向 `STATE["pair_codes"]` 的全局别名（load_state 时建立）。回滚走
    `STATE.clear(); STATE.update(snap)` 时，`STATE["pair_codes"]` 会被换成 deepcopy 出的
    新 dict，而 `_PAIR_CODES` 仍指向被 `STATE.clear()` 孤立出来的旧 dict —— 之后签发/消费
    配对码都写到孤儿对象，save_state 落盘的却是 STATE 里的新表，导致配对码读不到/不持久化。
    这里在回滚后把别名重新指向 `STATE["pair_codes"]`；若后续新增其它指向 STATE 子结构的
    模块级别名（如未来缓存 tasks/machines 子表），也应在此处补绑。
    """
    g = globals()
    pair_codes = STATE.get("pair_codes")
    if isinstance(pair_codes, dict):
        g["_PAIR_CODES"] = pair_codes


# v2.9.9（P3-4，性能权衡说明）：do_beat/do_metrics/do_caps 等高频处理器每请求会
# deepcopy 整盘 STATE，任务量大时开销明显。评估过「仅快照被改动的单任务/子结构」的方案，
# 但各处理器改动的子结构不同（tasks[id] / machines[key] / events / updated / devices /
# pair_codes），通用装饰器无从得知；按处理器逐个裁剪快照又会带来「漏快照→回滚不完整」的
# 风险，而回滚正确性是 R-06 的硬要求。权衡后**保留整盘快照，接受该性能权衡**，优先保证
# 任何一次写盘失败都能把内存完整回滚到写前状态。
def _atomic_mutation(fn):
    """R-06：全程持 STATE_LOCK（RLock 可重入）做快照→修改→异常回滚，
    防止并发写操作在回滚窗口内交错并被旧快照覆盖。"""
    @functools.wraps(fn)
    def wrapper(body):
        with STATE_LOCK:
            snap = copy.deepcopy(STATE)
            try:
                return fn(body)
            except (OSError, PermissionError) as exc:
                STATE.clear()
                STATE.update(snap)
                # v2.9.9（P3-1）：回滚把 STATE 整体换回快照后，模块级别名（_PAIR_CODES 等）
                # 还指向被孤立的旧对象，必须重绑，否则配对码内存/磁盘失步。
                _rebind_state_aliases()
                raise StateWriteError(str(exc))
    return wrapper


def _lease_epoch_of(t: dict) -> int:
    try:
        v = t.get("lease_epoch")
        if isinstance(v, bool):
            return 0
        return max(0, int(v or 0))
    except (TypeError, ValueError):
        return 0


def _lease_fenced(t: dict) -> bool:
    try:
        v = t.get("lease_protocol")
        if isinstance(v, bool):
            return False
        return int(v or 0) >= WORKER_PROTOCOL_FENCED
    except (TypeError, ValueError):
        return False


def _bump_lease_epoch(t: dict) -> int:
    """单调递增 fencing token；每次新 attempt（claim/take/attach/reclaim/回队列）都换新号。"""
    ep = _lease_epoch_of(t) + 1
    t["lease_epoch"] = ep
    return ep


def _parse_lease_epoch(body: dict):
    """返回 (present, value, error)。未见字段视作旧协议调用；非法值 400。"""
    if "lease_epoch" not in body or body.get("lease_epoch") is None or body.get("lease_epoch") == "":
        return False, None, None
    raw = body.get("lease_epoch")
    err = (400, {"error": "invalid-lease-epoch", "code": "invalid-lease-epoch",
                 "hint": "lease_epoch 必须是非负整数"})
    if isinstance(raw, bool):
        return False, None, err
    try:
        if isinstance(raw, float):
            if not raw.is_integer():
                return False, None, err
            val = int(raw)
        elif isinstance(raw, str):
            s = raw.strip()
            if not re.fullmatch(r"[0-9]{1,18}", s):
                return False, None, err
            val = int(s)
        else:
            val = int(raw)
        if val < 0:
            return False, None, err
    except (TypeError, ValueError):
        return False, None, err
    return True, val, None


def _parse_worker_protocol(body: dict):
    raw = body.get("protocol")
    if raw is None or raw == "":
        return 0, None
    err = (400, {"error": "invalid-protocol", "code": "invalid-protocol",
                 "hint": "protocol 必须是非负整数"})
    if isinstance(raw, bool):
        return 0, err
    try:
        if isinstance(raw, float):
            if not raw.is_integer():
                return 0, err
            val = int(raw)
        elif isinstance(raw, str):
            s = raw.strip()
            if not re.fullmatch(r"[0-9]{1,9}", s):
                return 0, err
            val = int(s)
        else:
            val = int(raw)
        if val < 0:
            return 0, err
    except (TypeError, ValueError):
        return 0, err
    return val, None


def _fence_reject(t: dict, task_id: str, epoch_present: bool, epoch_value, target_status: str = ""):
    """统一 fencing 校验；返回 (status, body) 或 None（放行）。

    规则（与 lib/solo-board.mjs 保持一致）：
    - 归档 superseded 不改变租约归属，不做 epoch 校验（旧管理员接口仍可归档终态任务）。
    - 携带 lease_epoch：必须等于当前值，否则 409 lease-epoch-stale（延迟写/旧 attempt）。
    - 未携带 lease_epoch：任务当前 attempt 为 fenced（lease_protocol>=2）时 409 lease-epoch-required；
      未 fenced（旧协议 claim）则回落到原有 holder-scoped 校验。
    """
    if target_status == "superseded":
        return None
    cur = _lease_epoch_of(t)
    if epoch_present:
        if epoch_value != cur:
            return 409, {
                "error": "lease-epoch-stale",
                "code": "lease-epoch-stale",
                "task_id": task_id,
                "lease_epoch": cur,
                "holder": t.get("holder") or "",
                "hint": "租约已被新 attempt 接管（fencing token 已过期），本次写入被拒绝且未改状态",
            }
        return None
    if _lease_fenced(t):
        return 409, {
            "error": "lease-epoch-required",
            "code": "lease-epoch-required",
            "task_id": task_id,
            "lease_epoch": cur,
            "holder": t.get("holder") or "",
            "hint": "该任务由支持 fencing 的 Worker 持有，写入必须携带当前 lease_epoch",
        }
    return None


def _claim_lease_view(t: dict) -> dict:
    return {
        "lease_epoch": _lease_epoch_of(t),
        "lease_protocol": WORKER_PROTOCOL_FENCED if _lease_fenced(t) else 0,
        "fenced": _lease_fenced(t),
        "holder": t.get("holder") or "",
    }


@_atomic_mutation
def do_claim(body: dict) -> tuple[int, dict]:
    err = _check_str_fields(body, ("task_id", "machine", "agent", "holder", "note", "model"))
    if err:
        return err
    task_id = (body.get("task_id") or "").strip()
    machine = (body.get("machine") or "").strip()
    agent = (body.get("agent") or "").strip()
    instance_holder = (body.get("holder") or "").strip()[:120]
    note = _txt((body.get("note") or "").strip(), 300)
    minutes = _minutes(body, DEFAULT_MINUTES)
    try:
        receipt_protocol = int(body.get("maint_receipt_version") or 0) == 1
    except (TypeError, ValueError):
        receipt_protocol = False
    worker_protocol, proto_err = _parse_worker_protocol(body)
    if proto_err:
        return proto_err
    fenced_claim = worker_protocol >= WORKER_PROTOCOL_FENCED
    if not task_id or not machine:
        return 400, {"error": "task_id 和 machine 必填"}

    with STATE_LOCK:
        # v2.10.6：写入 task.machine/owner、机器表与事件前先按已有规范键/别名归一，
        # 防止大小写变体把同一台机器拆成多条记录；未登记的机器保留原名。
        # STATE_LOCK 是 RLock（_canon_machine 内部会再次取锁），可在临界区内直接调用。
        machine = _canon_machine(machine)
        # R-12：claim 只能认领已存在的任务；未知 task_id 返回 404，不自动建幽灵任务。
        t = STATE["tasks"].get(task_id)
        if t is None:
            return 404, {"error": "task-not-found", "task_id": task_id}
        if worker_protocol < EFFECTIVE_MIN_WORKER_PROTOCOL:
            # 严格模式：旧协议 Worker（未上报 protocol 或 protocol<最低要求）不得认领/续认领。
            return 409, {
                "error": "legacy-worker-disabled",
                "code": "legacy-worker-disabled",
                "task_id": task_id,
                "protocol": worker_protocol,
                "min_worker_protocol": EFFECTIVE_MIN_WORKER_PROTOCOL,
                "hint": "板端已要求支持 lease_epoch fencing 的 Worker 协议；请先升级该副机 Worker",
            }
        eff = effective_task(t)
        cur_holder = (t.get("holder") or "").strip()
        if eff["status"] in ("claimed", "running"):
            # v2.6.9：有 holder 必须同一 holder；无 holder 的旧占位一律 409（不再机器级回退）。
            if cur_holder:
                if instance_holder != cur_holder:
                    return 409, {
                        "error": "已被另一个实例占住（claim 需带同一 holder）",
                        "task_id": task_id,
                        "holder": cur_holder,
                        "lease_until": t.get("lease_until", 0),
                    }
            else:
                # v2.6.9：旧实例（升级前）不登记 holder，无法确认是否为同一执行者。
                # 同机再 claim 一律 409，等租约过期转 stale 后再接管 —— 否则旧+新会双跑。
                return 409, {
                    "error": "旧占位没有登记 holder，无法确认归属；等租约过期后再接管",
                    "task_id": task_id,
                    "lease_until": t.get("lease_until", 0),
                    "note": t.get("note", ""),
                }
        # v2.9.9（P3）：同一 holder 对仍是 running 的任务再次 claim，只续租、保持
        # running，不要无条件降级回 claimed（否则会把正在执行的任务状态打回去）。
        if eff["status"] == "running" and cur_holder and instance_holder == cur_holder:
            t["lease_until"] = now() + minutes * 60
            t["updated_at"] = now()
            if note:
                t["note"] = note
            touch_machine(machine, current=task_id)
            save_state()
            return 200, {"ok": True, "task_id": task_id,
                         "lease_until": t["lease_until"], "status": "running", "renewed": True,
                         **_claim_lease_view(t)}
        if eff["status"] in ("done", "superseded"):
            return 409, {"error": "已完成" if eff["status"] == "done" else "已作废", "task_id": task_id}
        if eff["status"] in ("failed", "blocked"):
            # v2.8.23（全量审查 SEC-2822-01）：failed/blocked 也是终态，以前会漏进
            # 状态机被翻回 claimed（worker 自己只认 queued，但直接打 API 可以）。
            return 409, {
                "error": "task-terminal",
                "hint": "已失败（需重新派单）" if eff["status"] == "failed" else "已阻塞（需人工处理）",
                "status": eff["status"],
                "task_id": task_id,
            }

        took_over = eff["status"] == "stale"
        # 2026-10-31：改成**原地合并**。旧实现整条 dict 覆盖，认领会把
        # goal/title/mode/remote_id/dispatch 全抹掉，Host 侧统一派工没法用
        # claim 占位（复核报告 #6 的前置条件）。
        if receipt_protocol and t.get("maint_ticket"):
            t["maint_receipt_protocol"] = 1
        t["status"] = "claimed"
        t["machine"] = machine
        t["owner"] = machine
        if agent:
            t["agent"] = agent
        if note:
            t["note"] = note
        # v2.1.0：模型属于建单决策，认领方不能改写（除任务本来没有 model 的旧任务）。
        if "model" not in t and str(body.get("model") or "").strip():
            t["model"] = str(body.get("model") or "").strip()[:160]
        if instance_holder:
            t["holder"] = instance_holder
        else:
            t.pop("holder", None)
        t.setdefault("created_at", now())
        t["claimed_at"] = now()
        t["lease_until"] = now() + minutes * 60
        t["updated_at"] = now()
        t.setdefault("progress", "")
        t.setdefault("artifact", "")
        t.pop("taker", None)
        # 新 attempt：单调换号，防止上一任 holder 的延迟写入覆盖本次结果。
        t["lease_protocol"] = WORKER_PROTOCOL_FENCED if fenced_claim else 0
        _bump_lease_epoch(t)
        if took_over:
            # FIX-07（2.8.24，P2）：接管 stale 任务时清掉上一轮残留，避免旧结果/旧远端号
            # 被当成新结果回写；保留 goal/machine/dispatch 等派工决策字段。
            t["progress"] = ""
            t["artifact"] = ""
            for _k in ("remote_id", "result", "reason", "started_at"):
                t.pop(_k, None)
        touch_machine(machine, current=task_id)
        add_event("claim", machine, task_id, ("接管过期任务；" if took_over else "") + note)
        save_state()
        return 200, {"ok": True, "task_id": task_id, "lease_until": t["lease_until"],
                     "status": "claimed", "renewed": False, "took_over": took_over, **_claim_lease_view(t)}



def _validate_maint_ticket(raw_ticket, task_mode: str) -> tuple[str, tuple[int, dict] | None]:
    maint_ticket = str(raw_ticket or "").strip()
    if not maint_ticket:
        return "", None
    if task_mode != "maint":
        return "", (400, {"error": "maint_ticket 只允许用于 mode=maint 的任务"})
    if not re.fullmatch(r"[A-Za-z0-9_\-]{16,900}", maint_ticket):
        return "", (400, {"error": "maint_ticket 必须是 base64url 串（16~900 字符）"})
    return maint_ticket, None


@_atomic_mutation
def do_create(body: dict) -> tuple[int, dict]:
    """建一条板子任务（主控对话自动派工时用）。"""
    raw_tid = body.get("task_id")
    if raw_tid is not None and not isinstance(raw_tid, str):
        return 400, {"error": "invalid-task-id", "hint": "task_id 必须是字符串"}
    task_id = (raw_tid or "").strip()
    # v2.6.28（安全审计 S-18）：do_create 对 goal 走 _txt redact ⇒ 写 payload 含 token
    # 类子串被改坏、hash 不符。maint 的 payload 用不 redact 的独立字段存储/校验。
    # goal 在 mode=maint 时是写 payload（JSON），与 maint_ticket 同处理——不走 redact。
    raw_mode = body.get("mode")
    if raw_mode is not None and not isinstance(raw_mode, str):
        return 400, {"error": "invalid-mode", "hint": "mode 必须是字符串"}
    # v2.9.9（P3-3）：与 do_seed 一致，对已知字符串字段做前置类型校验。admin/主控若传
    # 数字/对象（如 goal 传 dict、machine 传数字），旧代码会在后续 .strip()/.切片处抛
    # AttributeError → 500；这里统一提前返回 400，避免把类型错误当服务端故障。
    for _f in ("machine", "title", "note", "workspace", "model", "goal", "dispatch"):
        if body.get(_f) is not None and not isinstance(body.get(_f), str):
            return 400, {"error": "invalid-field", "field": _f, "hint": f"{_f} 必须是字符串"}
    task_mode = (raw_mode or "").strip()[:10]
    if str(body.get("__created_by_role") or "").strip() == "operator":
        task_mode = "agent"
    if task_mode == "maint":
        # 维护 payload 的签名依赖逐字节原文，不能做脱敏/控制字符改写。
        goal = (body.get("goal") or "").strip()[:300]
    else:
        # G-04/G-05：agent goal 保留换行与 git SHA，剥掉不可见控制字符；
        # 提交者 note 不参与 mode=agent 任务（按钮只认执行侧结构化 reason）。
        goal = _txt(_clean_goal(body.get("goal")).strip(), 300, hex_values=False)
    machine = (body.get("machine") or "").strip()
    title = _txt((body.get("title") or "").strip(), 120)
    note = "" if task_mode == "agent" else _txt((body.get("note") or "").strip(), 500)
    dispatch = (body.get("dispatch") or "").strip()[:20]
    workspace = _txt((body.get("workspace") or "").strip(), 300)
    model = _clean_model(body.get("model")).strip()[:160]
    # v2.6.20：维护写票据走**独立字段**。goal 有 300 字硬上限，而一张 JSON 票据
    # base64url 后 430~450 字，塞进 goal 必然被截断（截断后的票据是坏的，签名对不上）。
    # 这里刻意**不走 `_txt()`**：它的 redact 规则把长 base64 串当秘密，一旦票据里
    # 恰好出现 "sk-" 之类子串就会被换成 <redacted>，签名直接废掉。票据本身是
    # 签名自校验的一次性凭据（不是长期令牌），不需要在写入边界脱敏。
    maint_ticket, ticket_err = _validate_maint_ticket(body.get("maint_ticket"), task_mode)
    if ticket_err:
        return ticket_err
    if not task_id:
        return 400, {"error": "task_id 必填"}
    if not goal:
        return 400, {"error": "goal 必填"}
    with STATE_LOCK:
        # v2.10.6：写 task.machine/owner 与事件前按已有规范键/别名归一（只复用已存在的写法，
        # 未登记机器保留原名，不改 task_id/响应契约）；STATE_LOCK 为 RLock，可重入。
        machine = _canon_machine(machine)
        if task_id in STATE["tasks"]:
            return 409, {"error": "task_id 已存在", "task_id": task_id}
        # 复核（v2.0.6，P2-15）：容量检查以前只在 seed，create/claim 都能绕过。
        # 容量满时按 updated_at 淘汰最早的终态任务，绝不触碰活跃任务。
        prune_terminal_tasks(evict_for_capacity=True)
        if len(STATE["tasks"]) >= MAX_TASKS:
            return 413, {"error": "板子任务数到上限", "limit": MAX_TASKS, "hint": "可用 admin token 调用 POST /api/prune 清理终态任务"}
        created_by_role = str(body.get("__created_by_role") or "").strip()
        created_by_fp = str(body.get("__created_by_fp") or "").strip()
        if created_by_role == "operator" and created_by_fp:
            # CR-2828-04：与插入同一个 STATE_LOCK 临界区复核未终结任务上限，
            # 消除“先查后插”的 TOCTOU（并发建单不再能短暂突破软上限）。
            active_cnt = sum(
                1 for t in STATE["tasks"].values()
                if isinstance(t, dict)
                and t.get("created_by_fp") == created_by_fp
                and effective_task(t).get("status") not in TERMINAL_STATUS
            )
            if active_cnt >= OPERATOR_MAX_ACTIVE:
                return 429, {"error": "operator-task-limit",
                             "hint": f"未终结任务已达上限（{OPERATOR_MAX_ACTIVE}），请等待已有任务完成"}
        task_rec = {
            "status": "queued",
            "machine": machine,
            "owner": machine,
            "agent": "board_dispatch",
            "title": title or ("maint" if task_mode == "maint" else goal[:60]),
            "goal": goal,
            "note": note,
            "dispatch": dispatch,
            "mode": task_mode,
            "workspace": workspace,
            "model": model,
            "maint_ticket": maint_ticket,
            "created_at": now(),
            "claimed_at": 0,
            "lease_until": 0,
            "updated_at": now(),
            "progress": "",
            "artifact": "",
            "remote_id": "",
        }
        if created_by_role == "operator" and created_by_fp:
            task_rec["created_by_role"] = created_by_role
            task_rec["created_by_fp"] = created_by_fp
        STATE["tasks"][task_id] = task_rec
        if created_by_role == "operator":
            add_event("app-create", machine or "host", task_id, "role=operator machine=" + (machine or "host"))
        else:
            add_event("create", machine or "host", task_id, "maint" if task_mode == "maint" else (title or goal)[:120])
        save_state()
    return 200, {"ok": True, "task_id": task_id, "status": "queued"}


@_atomic_mutation
def do_attach(body: dict) -> tuple[int, dict]:
    """把远程任务号挂到板子任务上，状态转 running。"""
    err = _check_str_fields(body, ("task_id", "remote_id", "machine"))
    if err:
        return err
    task_id = (body.get("task_id") or "").strip()
    remote_id = (body.get("remote_id") or "").strip()[:120]
    machine = (body.get("machine") or "").strip()
    minutes = _minutes(body, 240)
    if not task_id:
        return 400, {"error": "task_id 必填"}
    with STATE_LOCK:
        t = STATE["tasks"].get(task_id)
        if not t:
            return 404, {"error": "没有这道任务", "task_id": task_id}
        if (t.get("status") or "") in TERMINAL_STATUS:
            return 409, {"error": "终态任务不能再 attach", "status": t.get("status")}
        if machine:
            # B1：别名只作非鉴权查找键；落库前折回身份（鉴权已在 do_POST 用 _canon_machine 完成）。
            # 若仍不是已知身份、且看起来像显示名（空格/中文等），明确拒绝 —— 免得 touch_machine 造出 ghost。
            machine = _resolve_display_machine(machine)
            if machine not in STATE["machines"] and not re.fullmatch(r"[A-Za-z0-9._:@-]{1,64}", machine):
                return 400, {"error": "unknown-machine", "machine": machine,
                             "hint": "attach 只认身份名；显示名会自动折回，未上报过的机器请先上报 caps"}
            t["machine"] = machine
            t["owner"] = machine
        if remote_id:
            t["remote_id"] = remote_id
        if t.get("dispatch"):
            t.pop("dispatch", None)  # 已接手，别再重复派
        t.pop("taker", None)
        t.pop("holder", None)  # v1.3.3：占位结束，实例身份随之清掉
        # Issue #10-2：attach 轮换 epoch 并升级为 fenced attempt，旧持有者（旧 epoch）一律失效。
        t["lease_protocol"] = WORKER_PROTOCOL_FENCED
        _bump_lease_epoch(t)
        t["status"] = "running"
        t["claimed_at"] = now()
        t["lease_until"] = now() + minutes * 60
        t["updated_at"] = now()
        touch_machine(machine or t.get("machine") or "host", current=task_id)
        add_event("attach", machine or t.get("machine") or "host", task_id, remote_id)
        save_state()
    return 200, {"ok": True, "task_id": task_id, "remote_id": remote_id, "status": "running",
                 **_claim_lease_view(t)}


@_atomic_mutation
def do_take(body: dict) -> tuple[int, dict]:
    """Host 调度器原子占位：只接受 dispatch=auto 的排队任务。

    这是"派发权"的守门人 —— 多台主控同时抢同一道任务，只有一个能拿到。
    拿到后任务进入 claimed + taker=<调度器机器>，机器的 machine 字段仍指向
    真正的执行机（不被调度器覆盖）。派出成功后再 attach 绑定 remote_id。
    """
    err = _check_str_fields(body, ("task_id", "machine", "holder"))
    if err:
        return err
    task_id = (body.get("task_id") or "").strip()
    machine = (body.get("machine") or "").strip()
    minutes = _minutes(body, 5)
    # v1.3.3：实例身份。同一台机器上可能同时跑两个 DSH 进程（两个 profile / 热重载残留），
    # 它们的 machine 名完全一样，只看 machine 会把"别人的占位"当成自己的重入。
    # 旧版插件不带 holder，此时保持原行为（兼容升级期）。
    holder = (body.get("holder") or "").strip()[:120]
    if not task_id or not machine:
        return 400, {"error": "task_id 和 machine 必填"}
    with STATE_LOCK:
        t = STATE["tasks"].get(task_id)
        if not t:
            return 404, {"error": "没有这道任务", "task_id": task_id}
        st = effective_task(t).get("status", "")
        disp = (t.get("dispatch") or "").strip()
        taker = (t.get("taker") or "").strip()
        if st in ("done", "superseded", "failed", "blocked"):
            return 409, {"error": "任务已结束", "status": st}
        if disp != "auto":
            return 409, {"error": "不是自动派发任务", "dispatch": disp}
        if st == "claimed":
            if taker == machine:
                # v1.3.3：同机第二个实例不能把别人的占位当"自己重入"—— 否则两边都会
                # 往下 /dispatch，同一条板上任务在副机上被派两遍。
                cur_holder = (t.get("holder") or "").strip()
                if cur_holder and holder != cur_holder:
                    return 409, {"error": "已被同机的另一个实例占住",
                                 "taker": taker, "holder": cur_holder}
                if holder:
                    t["holder"] = holder
                t["lease_until"] = now() + minutes * 60
                t["updated_at"] = now()
                save_state()
                safe_task = redact_obj(dict(t), allow_maint_task=True)
                safe_task.pop("maint_ticket", None)
                return 200, {"ok": True, "task_id": task_id, "taken": True,
                             "reentrant": True, "lease_epoch": _lease_epoch_of(t),
                             "lease_protocol": int(t.get("lease_protocol") or 0), "task": safe_task}
            if taker:
                return 409, {"error": "已被别的调度器占住", "taker": taker}
            if (t.get("remote_id") or "").strip():
                return 409, {"error": "已派出，避免重复派"}
            if now() <= int(t.get("lease_until", 0)) + STALE_GRACE:
                return 409, {"error": "占位未过期", "machine": t.get("machine", "")}
        elif st not in ("queued", "stale"):
            return 409, {"error": "状态不可派发", "status": st}
        t["status"] = "claimed"
        t["taker"] = machine
        if holder:
            t["holder"] = holder
        else:
            # Issue #10-1：无显式 holder 的新占位也要轮换 holder（旧协议 Worker 的延迟写入按
            # holder-scoped 校验会被拒）；taker=<machine> 的占位本身不启用强 epoch 校验，
            # 以保持控制台/旧调度器「take→release/untake（不带 epoch）」的既有兼容行为。
            prev_holder = (t.get("holder") or "").strip()
            if prev_holder or st == "stale":
                t["holder"] = "taker:" + machine
        t["claimed_at"] = now()
        t["lease_until"] = now() + minutes * 60
        t["updated_at"] = now()
        # 新占位 = 新 attempt：始终换号（单调递增并持久化）。调度器占位不是 Worker 认领：
        # lease_protocol 保持 0（holder/epoch 观测口径），直到 attach/新协议 claim 才进入强
        # fencing；旧 Worker 持有者已因 holder 轮换而无法延迟写入。
        t["lease_protocol"] = 0
        _bump_lease_epoch(t)
        if st == "stale":
            # v2.9.9（P2）：接管过期占位时清掉上一轮残留，镜像 do_claim FIX-07 ——
            # 否则旧 remote_id/result/reason 会被当成新一轮结果回写。
            t["progress"] = ""
            t["artifact"] = ""
            for _k in ("remote_id", "result", "reason", "started_at"):
                t.pop(_k, None)
        add_event("take", machine, task_id, "调度器占位")
        save_state()
        safe_task = redact_obj(dict(t), allow_maint_task=True)
        safe_task.pop("maint_ticket", None)
        return 200, {"ok": True, "task_id": task_id, "taken": True,
                     "lease_epoch": _lease_epoch_of(t), "lease_protocol": 0, "task": safe_task}


@_atomic_mutation
def do_untake(body: dict) -> tuple[int, dict]:
    """派发失败时把占位还回队列（machine 指向的执行机保持不动）。"""
    err = _check_str_fields(body, ("task_id", "machine", "note", "holder"))
    if err:
        return err
    task_id = (body.get("task_id") or "").strip()
    machine = (body.get("machine") or "").strip()
    note = _txt((body.get("note") or "").strip(), 200)
    holder = (body.get("holder") or "").strip()[:120]
    if not task_id or not machine:
        return 400, {"error": "task_id 和 machine 必填"}
    with STATE_LOCK:
        t = STATE["tasks"].get(task_id)
        if not t:
            return 404, {"error": "没有这道任务", "task_id": task_id}
        if (t.get("taker") or "") != machine:
            return 409, {"error": "不是你占的", "taker": t.get("taker", "")}
        # v3.1（安全复审 F5）：同机第二个实例不能把别人有效占位放回队列（会导致双跑）。
        cur_holder = (t.get("holder") or "").strip()
        legacy_taker_placeholder = (not holder) and cur_holder.startswith("taker:")
        if cur_holder and holder != cur_holder and not legacy_taker_placeholder:
            return 409, {"error": "untake 的 holder 与占位不一致", "holder": cur_holder}
        # FIX-02（2.8.24，P1）：终态任务不能被 untake 翻回 queued；
        # failed/blocked 允许退回队列但必须写 note 说明原因。
        st_u = effective_task(t).get("status", "")
        if st_u in ("done", "superseded"):
            return 409, {"error": "task-terminal",
                         "hint": "已完成或已被取代，不能退回队列",
                         "status": st_u, "task_id": task_id}
        if st_u in ("failed", "blocked") and not (body.get("note") or "").strip():
            return 400, {"error": "note-required",
                         "hint": "退回 failed/blocked 任务必须写 note 说明原因"}
        t.pop("taker", None)
        t.pop("holder", None)
        # v1.3.3（复核 F8）：退回队列却留着 remote_id 的话，所有 Host 的队列过滤
        # （`!t.remote`）都会跳过它 —— 任务永远派不出去，而板上看起来只是 queued。
        dropped_remote = (t.pop("remote_id", None) or "").strip()
        t.pop("result", None)
        t["status"] = "queued"
        t["dispatch"] = "auto"
        t["claimed_at"] = 0
        t["lease_until"] = 0
        t["updated_at"] = now()
        t["lease_protocol"] = 0
        _bump_lease_epoch(t)
        add_event("untake", machine, task_id, note or "派发失败，退回队列")
        save_state()
        return 200, {"ok": True, "task_id": task_id, "status": "queued", "lease_epoch": _lease_epoch_of(t)}


def _clean_result(v):
    """v2.5.8 结果契约：只收 {ok, expected, actual, reasons}，其余字段丢弃。"""
    if not isinstance(v, dict):
        return None
    ok = v.get("ok")
    if not isinstance(ok, bool):
        return None
    out = {"ok": ok}
    for k in ("expected", "actual"):
        n = v.get(k)
        if isinstance(n, (int, float)) and not isinstance(n, bool):
            try:
                f = float(n)
            except Exception:
                continue
            if 0 <= f <= 1e12:
                out[k] = int(f) if f.is_integer() else round(f, 3)
    rs = v.get("reasons")
    if isinstance(rs, list):
        cleaned = []
        for r in rs[:5]:
            t = (_txt(str(r), 120) if r is not None else "").strip()
            if t:
                cleaned.append(t)
        if cleaned:
            out["reasons"] = cleaned
    return out



def _maint_receipt_check(t: dict, body: dict, status: str):
    """完成 maint 任务时校验原票据；返回 (code, payload)、'unverified' 或 None。

    默认要求必须带有效 maint_ticket，删除首次无票放行分支。
    仅当环境变量 GP_BOARD_LEGACY_GRACE=1 显式设置时，允许首次无票放行一次。
    """
    if status != "done":
        return None
    if str(t.get("mode") or "") != "maint" or not str(t.get("maint_ticket") or ""):
        return None
    expected = str(t.get("maint_ticket") or "")
    supplied = str(body.get("maint_ticket") or "").strip()
    if supplied:
        if not hmac.compare_digest(supplied, expected):
            return 403, {"error": "maint-ticket-required", "hint": "完成 maint 任务必须带本任务原票据"}
        t["maint_receipt_verified"] = True
        t.pop("maint_receipt_unverified", None)
        return None
    grace_enabled = (os.environ.get("GP_BOARD_LEGACY_GRACE") or "").strip() == "1"
    if grace_enabled:
        if t.get("maint_receipt_protocol") == 1 or t.get("maint_receipt_unverified") is True:
            return 403, {"error": "maint-ticket-required", "hint": "该任务不支持无票完成（旧 worker 兼容已用完）"}
        t["maint_receipt_unverified"] = True
        return "unverified"
    return 403, {"error": "maint-ticket-required", "hint": "完成 maint 任务必须带本任务原票据"}


def _outcome_payload_changed(t: dict, body: dict) -> bool:
    """复审 P3-5：同 epoch 重复终态回执不改写已落库内容，但若本次载荷与已存内容不同则回报诊断。"""
    if "note" in body:
        note_text = _txt((body.get("note") or "").strip(), 500)
        if note_text != str(t.get("note") or ""):
            return True
    if "reason" in body:
        reason = (body.get("reason") or "").strip()
        reason = _txt(reason, 120) if reason else ""
        if reason != str(t.get("reason") or ""):
            return True
    if "remote_id" in body:
        rid = (body.get("remote_id") or "").strip()[:120]
        if rid != str(t.get("remote_id") or ""):
            return True
    if "result" in body:
        raw = body.get("result")
        incoming = None if raw is None else _clean_result(raw)
        existing = t.get("result")
        if json.dumps(incoming, sort_keys=True, ensure_ascii=False, separators=(",", ":")) != json.dumps(existing, sort_keys=True, ensure_ascii=False, separators=(",", ":")):
            return True
    return False


@_atomic_mutation
def do_mark(body: dict) -> tuple[int, dict]:
    """把一条板子任务标成待派（dispatch=pending），或清掉标记。面板会自动接手。"""
    err = _check_str_fields(body, ("task_id", "dispatch", "status", "machine", "holder", "remote_id", "reason", "note", "maint_ticket"))
    if err:
        return err
    task_id = (body.get("task_id") or "").strip()
    dispatch = (body.get("dispatch") or "").strip()[:20]
    status = (body.get("status") or "").strip()
    # v3.1（安全复审 F7）：status 必须白名单，否则任意字符串都能把任务改成不可见状态。
    if status and status not in ("queued", "claimed", "running", "done", "failed",
                                 "blocked", "superseded", "stale"):
        return 400, {"error": "status 不在白名单", "status": status}
    # v3.2（三方复审 F1/F7）：mark 也能改 task 的归属状态（queued 会清 taker/holder），
    # 之前完全不校验 machine/holder —— 同机另一个实例、甚至另一台机器都能把别人的任务
    # 放回队列。只在**双方都提供**时才比较，保持升级期兼容（旧插件不带这两个字段）。
    machine = (body.get("machine") or "").strip()
    holder = (body.get("holder") or "").strip()[:120]
    epoch_present, epoch_value, epoch_err = _parse_lease_epoch(body)
    if epoch_err:
        return epoch_err
    with STATE_LOCK:
        t = STATE["tasks"].get(task_id)
        if not t:
            return 404, {"error": "没有这道任务", "task_id": task_id}
        # Issue #10-2 复审加固：superseded 是作废归档，不是持有者的租约回写。活跃任务
        # （含持有当前 epoch 的 Worker）都不能经 mark 作废，必须先 release（task-active 守卫）。
        if status == "superseded":
            eff_now = effective_task(t).get("status")
            if eff_now in ("claimed", "running"):
                return 409, {
                    "error": "task-active",
                    "code": "task-active",
                    "hint": "任务已被认领/正在执行，不能作废；请等它结束后再归档",
                    "task_id": task_id,
                    "status": eff_now,
                    "holder": t.get("holder") or "",
                }
        # Issue #10-1/#10-2：fencing 校验先于 identity/machine/holder/terminal 兼容分支 ——
        # 旧 epoch 延迟写与 fenced 任务缺 epoch 一律返回可诊断的 409 lease-epoch-*（与 solo 板一致）。
        fenced_rej = _fence_reject(t, task_id, epoch_present, epoch_value, status)
        if fenced_rej:
            return fenced_rej
        # v1.3.11（复核 M1）：任务已有执行机时，必须由知道这台机器的调用方改状态。
        # 以前"双方都提供才比较"意味着省略字段就能绕过 —— 持 token 者可关掉任意任务。
        # Issue #10-2 复审加固：取消回环 is_local 豁免 —— 本机回环同样可能是被利用的代理面，
        # 一律要求 machine 或 holder（与 solo 板 identity-required 一致）。
        if t.get("machine") and not machine and not holder:
            return 400, {"error": "identity-required",
                         "hint": "mark 必须带 machine（执行机）或 holder"}
        # v1.3.10（复核 F3）：两侧都规范化再比，worker-1 / WORKER-1 视为同一台。
        if machine and t.get("machine") and _canon_machine(machine) != _canon_machine(t.get("machine")):
            return 409, {"error": "不是你占的", "holder": t.get("machine")}
        # fenced 租约的归属凭据是 (machine, lease_epoch)：epoch 匹配即视为当前 attempt 的合法回写，
        # holder 仅作观测字段（重启后的补写进程 instanceId 会变，仍须能落定旧 attempt 的结果）。
        fenced_ok = _lease_fenced(t) and epoch_present and epoch_value == _lease_epoch_of(t)
        cur_holder = (t.get("holder") or "").strip()
        if cur_holder and holder and holder != cur_holder and not fenced_ok:
            return 409, {"error": "mark 的 holder 与占位不一致", "holder": cur_holder}
        if cur_holder and not holder and not fenced_ok:
            # 只有终态归档或租约过期的同机回收可以不带 holder；其余 fail-closed。
            try:
                expired = float(t.get("lease_until") or 0) > 0 and float(t.get("lease_until") or 0) <= now()
            except Exception:
                expired = False
            same_machine = bool(machine and t.get("machine") and _canon_machine(machine) == _canon_machine(t.get("machine")))
            terminal = t.get("status") in TERMINAL_STATUS and status in TERMINAL_STATUS
            if not (terminal or (expired and same_machine)):
                return 409, {"error": "mark 必须带同一 holder（终态归档/租约过期回收除外）", "holder": cur_holder}
        if status and t.get("status") in TERMINAL_STATUS and status != t.get("status") \
                and status != "superseded":
            return 409, {"error": "终态任务不能再改状态", "status": t.get("status")}
        # 幂等重复回执：fenced attempt 携带当前 epoch 重复提交同一终态 → 200 成功，不改状态/不重写 note/
        # 不追加事件、不落盘（重试/重启补写可能重复送达）。非 fenced 旧协议保持原有终态归档行为。
        if (_lease_fenced(t) and epoch_present and epoch_value == _lease_epoch_of(t)
                and status and t.get("status") in TERMINAL_STATUS and status == t.get("status")):
            idem = {
                "ok": True, "task_id": task_id, "status": t.get("status"),
                "idempotent": True, "lease_epoch": _lease_epoch_of(t),
                "lease_protocol": int(t.get("lease_protocol") or 0),
                "fenced": _lease_fenced(t),
                "holder": (t.get("holder") or "").strip(),
            }
            if _outcome_payload_changed(t, body):
                idem["ignoredChangedPayload"] = True
                idem["idempotentHint"] = "首次终态为准：同 epoch 重复回执不会覆盖已写入的 note/result/reason/remote_id"
            return 200, idem
        receipt = _maint_receipt_check(t, body, status)
        if isinstance(receipt, tuple):
            return receipt
        if dispatch:
            t["dispatch"] = dispatch
        else:
            t.pop("dispatch", None)
        if status:
            t["status"] = status
            if status in TERMINAL_STATUS:
                t.pop("holder", None)
                t.pop("lease_until", None)
        if "remote_id" in body:
            rid = (body.get("remote_id") or "").strip()[:120]
            if rid:
                t["remote_id"] = rid
            else:
                # v3.1（安全复审 F8）：空串不是 pop —— 会把 running 任务从 reconcile 与
                # syncRemote 的视野里同时摘掉，结果"远端还在跑、板上没人管"。
                t.pop("remote_id", None)
        if "reason" in body:
            reason = _txt((body.get("reason") or "").strip(), 120)
            if reason:
                t["reason"] = reason
            else:
                t.pop("reason", None)
        if "note" in body or receipt == "unverified":
            note_text = _txt((body.get("note") or "").strip(), 500) if "note" in body else str(t.get("note") or "")
            if receipt == "unverified" and "receipt-unverified" not in note_text:
                note_text = (note_text + " receipt-unverified").strip()
            t["note"] = note_text
        if "result" in body:
            # 显式 null 才清；非法值保留旧结论，避免一次脏 payload 抹掉已有结果
            raw_result = body.get("result")
            if raw_result is None:
                t.pop("result", None)
            else:
                rr = _clean_result(raw_result)
                if rr is not None:
                    t["result"] = rr
        if status == "queued":
            # v3.1（安全复审 F7）：回队列要和 untake 一样清干净，否则是
            # "queued 但 remote_id 还在"的僵尸：队列过滤跳过它、同步循环也不看它。
            t.pop("result", None)
            t.pop("reason", None)
            t.pop("taker", None)
            t.pop("holder", None)
            t.pop("remote_id", None)
            t.pop("maint_receipt_verified", None)
            t["dispatch"] = "auto"
            t["claimed_at"] = 0
            t["lease_until"] = 0
            # 回队列 = 旧 attempt 终结：换号并清 fenced 标记（下一次 claim 重新决定协议）。
            t["lease_protocol"] = 0
            _bump_lease_epoch(t)
        t["updated_at"] = now()
        save_state()
    return 200, {"ok": True, "task_id": task_id, "dispatch": dispatch, "status": t.get("status")}


@_atomic_mutation
def do_beat(body: dict) -> tuple[int, dict]:
    err = _check_str_fields(body, ("task_id", "machine", "holder", "progress"))
    if err:
        return err
    task_id = (body.get("task_id") or "").strip()
    machine = (body.get("machine") or "").strip()
    minutes = _minutes(body, DEFAULT_MINUTES)
    epoch_present, epoch_value, epoch_err = _parse_lease_epoch(body)
    if epoch_err:
        return epoch_err
    with STATE_LOCK:
        t = STATE["tasks"].get(task_id)
        if not t:
            return 404, {"error": "没有这道任务", "task_id": task_id}
        # FIX-10（2.8.24，P2）：beat 只对已认领/执行中的任务续租；queued / 终态一律拒绝。
        st_b = t.get("status") or ""
        if st_b in TERMINAL_STATUS:
            return 409, {"error": "task-terminal", "hint": "终态任务不再接受心跳", "status": st_b}
        if st_b == "queued":
            return 409, {"error": "not-claimed", "hint": "任务尚未被认领，不能续租"}
        if _canon_machine(t.get("machine") or "") != _canon_machine(machine):
            return 409, {"error": "不是你占的", "holder": t.get("machine", "")}
        # Issue #10-1/2：fenced attempt 的 beat 必须携带当前 lease_epoch；旧/缺失 epoch 返回可诊断 409。
        fenced_rej = _fence_reject(t, task_id, epoch_present, epoch_value)
        if fenced_rej:
            return fenced_rej
        fenced_ok = _lease_fenced(t) and epoch_present and epoch_value == _lease_epoch_of(t)
        beat_holder = (body.get("holder") or "").strip()[:120]
        cur_holder = (t.get("holder") or "").strip()
        if cur_holder and beat_holder != cur_holder and not fenced_ok:
            return 409, {"error": "心跳 holder 与占位不一致", "holder": cur_holder}
        prev_status = t.get("status")
        try:
            prev_lease = int(t.get("lease_until") or 0)
        except (TypeError, ValueError):
            prev_lease = 0
        if task_id not in _LAST_SAVED_LEASE:
            _LAST_SAVED_LEASE[task_id] = prev_lease
        new_lease = now() + minutes * 60
        t["lease_until"] = new_lease
        t["updated_at"] = now()
        if t.get("status") == "claimed":
            t["status"] = "running"
        if body.get("progress"):
            t["progress"] = _txt(body["progress"], 200)
        if machine:
            touch_machine(machine, current=task_id)
        lease_advance = new_lease - _LAST_SAVED_LEASE.get(task_id, prev_lease)
        # SEC-01b（P3）：时钟回拨时 advance 变负会让租约长时间不落盘，按 0 处理（安全方向）。
        if lease_advance < 0:
            lease_advance = 0
        save_state(immediate=(prev_status != t.get("status") or lease_advance >= _BEAT_FLUSH_ADVANCE_SEC))
        return 200, {"ok": True, "lease_until": t["lease_until"]}


# ---------------- 远程任务回收：把副机跑完的结果写回板子 ----------------
# 起因（2026-10-28）：派工成功后，浏览器侧负责回写；一旦页面没开/没刷新，
# 板子就永远停在 running。这里改成板子自己盯着共享盘上的远程任务记录，
# 不依赖任何浏览器登录态。
RECONCILE_ROOT = os.environ.get("GP_REMOTE_LOGS", "").strip()
RECONCILE_SEC = int(os.environ.get("GP_RECONCILE_SEC", "15"))


def _read_json_quiet(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def reconcile_once() -> int:
    global RECONCILE_ERROR  # v1.3.10（F9）：声明必须在函数内任何读取之前
    root = (RECONCILE_ROOT or "").strip()
    if not root:
        return 0
    with STATE_LOCK:
        pending = [(tid, dict(t)) for tid, t in STATE["tasks"].items()
                   if t.get("status") == "running" and (t.get("remote_id") or "").strip()]
    if not pending:
        return 0
    index = {}
    try:
        for mdir in os.listdir(root):
            tdir = os.path.join(root, mdir, "tasks")
            if not os.path.isdir(tdir):
                continue
            # FIX-08（2.8.24，P2）：索引键改为 (机名小写, remote_id)，两台机同 remote_id 不串台。
            mkey = _canon_machine(mdir).lower()
            for fn in os.listdir(tdir):
                if fn.endswith(".json"):
                    index.setdefault((mkey, fn[:-5]), os.path.join(tdir, fn))
    except Exception as e:  # v1.3.10（复核 F9）：以前这里静默 return 0，远端跑完的任务在板上永远 running
        msg = "%s: %s" % (type(e).__name__, e)
        if msg != RECONCILE_ERROR:
            RECONCILE_ERROR = msg
            try:
                print("[!] reconcile 扫描失败：%s" % msg, file=sys.stderr, flush=True)
            except Exception:
                pass
        return 0
    if RECONCILE_ERROR:
        RECONCILE_ERROR = ""  # 扫描恢复正常，清掉错误位
    changed = 0
    for tid, t in pending:
        rid = (t.get("remote_id") or "").strip()
        tkey = _canon_machine(t.get("machine") or "").lower()
        path = index.get((tkey, rid))
        if not path:
            continue
        rec = _read_json_quiet(path)
        if not isinstance(rec, dict):
            continue
        st = (rec.get("status") or "").strip()
        if st not in ("completed", "failed"):
            continue
        lines = []
        for item in (rec.get("logs") or [])[-4:]:
            line = (item.get("line") if isinstance(item, dict) else str(item)) or ""
            line = line.strip()
            if line:
                lines.append(line)
        note = redact(("远程 " + st) + ("：" + " / ".join(lines) if lines else ""))[:300]
        fin = "done" if st == "completed" else "failed"
        with STATE_LOCK:
            cur = STATE["tasks"].get(tid)
            if not cur:
                continue
            # 复核（v2.0.6，P1-4）：读日志到写回之间任务可能已被重排并绑定新的
            # remote_id（新的执行轮次）。只检查"任务还在"会把上一轮的旧结果写到
            # 新一轮上 —— 必须复核 remote_id 与 running 状态都没变。
            if (cur.get("remote_id") or "").strip() != rid or cur.get("status") != "running":
                continue
            cur["status"] = fin
            cur["note"] = note
            cur["updated_at"] = now()
            cur["lease_until"] = 0
            cur.pop("holder", None)
            add_event(fin, cur.get("machine") or "", tid, note[:200])
            save_state()
        changed += 1
    return changed


def reconcile_loop() -> None:
    while True:
        try:
            n = reconcile_once()
            if n:
                print(f"[reconcile] 回写 {n} 条远程结果", flush=True)
        except Exception as exc:
            print(f"[reconcile] 出错 {exc}", flush=True)
        time.sleep(RECONCILE_SEC)


@_atomic_mutation
def do_metrics(body: dict) -> tuple[int, dict]:
    """节点实时指标（R4+）：内存占用/CPU/磁盘/负载，供看板显示。"""
    err = _check_str_fields(body, ("machine",))
    if err:
        return err
    machine = (body.get("machine") or "").strip()
    live = body.get("live")
    if not machine or not isinstance(live, dict):
        return 400, {"error": "需要 machine 与 live（对象）"}
    if len(json.dumps(live, ensure_ascii=False).encode("utf-8")) > MAX_METRICS_BYTES:
        return 413, {"error": "live 太大", "limit": MAX_METRICS_BYTES}
    key = _canon_machine(machine)
    with STATE_LOCK:
        m = STATE["machines"].setdefault(key, {})
        m["live"] = redact_obj(live)
        m["live_at"] = now()
        m["last_seen"] = now()
        STATE["updated"] = now()
        save_state(immediate=False)
    return 200, {"ok": True, "machine": key}


@_atomic_mutation
def do_caps(body: dict) -> tuple[int, dict]:
    """节点配置清单上报（R4）：每台机器开机/定时把自己的能力清单交上来。"""
    err = _check_str_fields(body, ("machine",))
    if err:
        return err
    machine = (body.get("machine") or "").strip()
    caps = body.get("caps")
    if not machine or not isinstance(caps, dict):
        return 400, {"error": "需要 machine 与 caps（对象）"}
    if len(json.dumps(caps, ensure_ascii=False).encode("utf-8")) > MAX_CAPS_BYTES:
        return 413, {"error": "caps 太大", "limit": MAX_CAPS_BYTES}
    key = _canon_machine(machine)
    with STATE_LOCK:
        al = caps.get("alias")
        al = al.strip() if isinstance(al, str) else ""
        if al:
            mine = _alias_key(al)
            conflict = False
            for k, mm in STATE["machines"].items():
                if k == key:
                    continue
                other = ((mm.get("caps") or {}).get("alias") or "") if isinstance(mm, dict) else ""
                if _alias_key(k) == mine or (isinstance(other, str) and other.strip() and _alias_key(other) == mine):
                    conflict = True
                    break
            if not conflict:
                # SEC-24-01 纵深防御：自报 alias 也不得与已配置 token 表的其他机器名或已有任务的目标机冲突。
                # v2.10.0（外审 P1-02）：原代码引用不存在的 BOARD_TOKEN_MAP，恒为空 → 跨机别名冲突检查失效。
                for tok_meta in _SUBJECT_BY_TOKEN.values():
                    tm = (tok_meta.get("machine") or "") if isinstance(tok_meta, dict) else ""
                    if tm and tm.lower() != key.lower() and _alias_key(tm) == mine:
                        conflict = True
                        break
            if not conflict:
                for cur_t in STATE["tasks"].values():
                    tm = (cur_t.get("machine") or "").strip() if isinstance(cur_t, dict) else ""
                    if tm and tm.lower() != key.lower() and _alias_key(tm) == mine:
                        conflict = True
                        break
            if conflict:
                # 显示名冲突只丢弃 alias，不能让整条 caps 上报失败（否则机器会被判离线）。
                caps = dict(caps)
                caps.pop("alias", None)
        m = STATE["machines"].setdefault(key, {})
        previous_alias = (m.get("caps") or {}).get("alias") if isinstance(m.get("caps"), dict) else None
        merged = dict(m.get("caps") or {})
        merged.update(caps)
        if isinstance(previous_alias, str) and previous_alias.strip():
            # 板子侧显示名是权威：机器自己的 caps 不能把它洗掉。
            merged["alias"] = previous_alias
        elif not (isinstance(merged.get("alias"), str) and merged["alias"].strip()):
            merged.pop("alias", None)
        # 合并后也要有上限：以前不停上报能把 state.json 撑大，读板子越来越慢。
        if len(json.dumps(merged, ensure_ascii=False).encode("utf-8")) > MAX_CAPS_BYTES * 2:
            merged = dict(caps)
        m["caps"] = redact_obj(merged)
        m["caps_at"] = now()
        touch_machine(key)
        save_state(immediate=False)
    return 200, {"ok": True, "machine": key, "caps": redact_obj(merged), "caps_at": now()}


@_atomic_mutation
def do_alias(body: dict) -> tuple[int, dict]:
    """改某台机器的显示名（看板侧）。身份键不动，只改 caps.alias。"""
    err = _check_str_fields(body, ("machine",))
    if err:
        return err
    machine = (body.get("machine") or "").strip()
    alias = body.get("alias")
    if not machine:
        return 400, {"error": "需要 machine（身份名）"}
    if alias is None:
        alias = ""
    if not isinstance(alias, str):
        return 400, {"error": "alias 必须是字符串"}
    alias = _ALIAS_STRIP.sub("", " ".join(alias.split()))[:32]
    key = _canon_machine(machine)
    with STATE_LOCK:
        m = STATE["machines"].get(key)
        if not isinstance(m, dict):
            return 404, {"error": "板子上没有这台机器", "machine": machine,
                         "hint": "先让那台机器上报一次 caps，或确认机器名"}
        if alias:
            mine = _alias_key(alias)
            for k, mm in STATE["machines"].items():
                if k == key or not isinstance(mm, dict):
                    continue
                other = ((mm.get("caps") or {}).get("alias") or "")
                if _alias_key(k) == mine or (isinstance(other, str) and other.strip() and _alias_key(other) == mine):
                    return 409, {"error": "显示名已被使用", "alias": alias, "conflict": k}
        old_alias = (m.get("caps") or {}).get("alias") or ""
        caps = dict(m.get("caps") or {})
        if alias:
            caps["alias"] = alias
        else:
            caps.pop("alias", None)
        m["caps"] = caps
        # 改名不是心跳：只记 caps 时间，避免把离线机器“救活”。
        m["caps_at"] = now()
        add_event("alias", key, "", (str(old_alias) or "(空)") + " -> " + (alias or "(空)"))
        save_state()
    return 200, {"ok": True, "machine": key, "alias": alias}


@_atomic_mutation
def do_forget_machine(body: dict) -> tuple[int, dict]:
    """把不在线的机器从看板移除（不改任务记录）。在线机器需要显式 force。"""
    err = _check_str_fields(body, ("machine",))
    if err:
        return err
    machine = (body.get("machine") or "").strip()
    if not machine:
        return 400, {"error": "需要 machine（身份名）"}
    key = _canon_machine(machine)
    with STATE_LOCK:
        m = STATE["machines"].get(key)
        if not isinstance(m, dict):
            return 404, {"error": "板子上没有这台机器", "machine": machine}
        try:
            last = float(m.get("last_seen") or 0)
        except Exception:
            last = 0.0
        if (now() - last) < ONLINE_WINDOW and body.get("force") is not True:
            return 409, {"error": "这台机器最近还有心跳，先停掉它的 DSH；它再次上报时会重新出现",
                         "machine": key, "last_seen": last}
        n = sum(1 for t in STATE["tasks"].values()
                if isinstance(t, dict) and _canon_machine(t.get("machine") or "") == key)
        STATE["machines"].pop(key, None)
        STATE["updated"] = now()
        add_event("forget", key, "", "force=%s last_seen=%s tasks=%d" % (body.get("force") is True, last, n))
        save_state()
    return 200, {"ok": True, "machine": key, "forgotten": True, "tasks": n}


@_atomic_mutation
def do_prune(body: dict) -> tuple[int, dict]:
    """管理接口：按年龄或保留条数清理终态任务，绝不触碰活跃任务。"""
    max_age_days = body.get("max_age_days")
    keep_terminal = body.get("keep_terminal")
    max_age_sec = None
    if max_age_days is not None:
        try:
            days = float(max_age_days)
            if days < 0:
                return 400, {"error": "max_age_days 不能为负数"}
            max_age_sec = days * 86400.0
        except (TypeError, ValueError):
            return 400, {"error": "max_age_days 必须是数字"}
    keep_n = None
    if keep_terminal is not None:
        try:
            keep_n = int(keep_terminal)
            if keep_n < 0:
                return 400, {"error": "keep_terminal 不能为负数"}
        except (TypeError, ValueError):
            return 400, {"error": "keep_terminal 必须是整数"}
    with STATE_LOCK:
        removed = prune_terminal_tasks(evict_for_capacity=False, max_age_sec=max_age_sec, keep_terminal=keep_n)
        remaining = len(STATE["tasks"])
        if removed:
            add_event("prune", "host", "", "removed=%d remaining=%d" % (removed, remaining))
            save_state()
    return 200, {"ok": True, "removed": removed, "remaining": remaining}


@_atomic_mutation
def do_revoke(body: dict) -> tuple[int, dict]:
    """SEC-01 管理接口（admin-only）：按 device_id 吊销已配对设备令牌。"""
    raw_id = body.get("device_id")
    if not isinstance(raw_id, str):
        return 400, {"error": "invalid-device-id", "hint": "device_id 必须是字符串"}
    device_id = raw_id.strip()
    if not _DEVICE_ID_RE.fullmatch(device_id):
        return 400, {"error": "invalid-device-id", "hint": "device_id 格式非法"}
    with STATE_LOCK:
        healed = not isinstance(STATE.get("devices"), dict)
        devices = _devices_dict()
        rec = devices.pop(device_id, None)
        if rec is None:
            if healed:
                save_state(immediate=False)
            return 404, {"error": "device-not-found", "device_id": device_id}
        role = str(rec.get("role") or "") if isinstance(rec, dict) else ""
        add_event("device-revoked", "", "", f"device_id={device_id} role={role}")
        save_state(immediate=True)
    return 200, {"ok": True, "device_id": device_id, "revoked": True}


@_atomic_mutation
def do_release(body: dict) -> tuple[int, dict]:
    err = _check_str_fields(body, ("task_id", "machine", "status", "holder", "note", "artifact", "maint_ticket"))
    if err:
        return err
    task_id = (body.get("task_id") or "").strip()
    machine = (body.get("machine") or "").strip()
    status = (body.get("status") or "queued").strip()
    holder = (body.get("holder") or "").strip()[:120]
    if status not in ("done", "blocked", "failed", "queued", "superseded"):
        return 400, {"error": "status 只能 done/blocked/failed/queued/superseded"}
    if status == "superseded" and not (body.get("note") or "").strip():
        return 400, {"error": "作废必须写原因（note）"}
    epoch_present, epoch_value, epoch_err = _parse_lease_epoch(body)
    if epoch_err:
        return epoch_err
    with STATE_LOCK:
        t = STATE["tasks"].get(task_id)
        if not t:
            return 404, {"error": "没有这道任务", "task_id": task_id}
        # v2.10.0（外审 P1-01）：清理归档（superseded）只能在 STATE_LOCK 内确认任务
        # 尚未被认领。面板清理是「读快照 → 逐条 release」：快照后、release 前 worker
        # 可能已经 claim/mark（status=claimed/running）；旧实现照样把它改成 superseded，
        # 导致 worker 继续执行而板子已永久作废（幽灵任务）。
        if status == "superseded":
            eff_now = effective_task(t).get("status")
            if eff_now in ("claimed", "running"):
                return 409, {
                    "error": "task-active",
                    "code": "task-active",
                    "hint": "任务已被认领/正在执行，不能作废；请等它结束后再归档",
                    "task_id": task_id,
                    "status": eff_now,
                    "holder": t.get("holder") or "",
                }
        # Issue #10-1/#10-2：与 mark 同一套 fencing 规则（归档 superseded 由 _fence_reject 放行）；
        # 旧 epoch / fenced 任务缺 epoch 的延迟写先于 identity/machine/holder 兼容分支返回可诊断 409。
        fenced_rej = _fence_reject(t, task_id, epoch_present, epoch_value, status)
        if fenced_rej:
            return fenced_rej
        # v1.3.10（复核 F3）：release 同样按规范化后的机器名比。
        # v1.3.11（复核 M1）：以前 machine 省略时整个条件短路成放行，等于任何持 token
        # 的人都能关掉任意任务。现在：带 machine 就必须对得上；不带就必须带 holder，否则拒绝。
        # Issue #10-2 复审加固：取消回环 is_local 豁免（回环同样可能是被利用的代理面）。
        if t.get("machine"):
            if machine:
                if _canon_machine(t.get("machine")) != _canon_machine(machine):
                    return 409, {"error": "不是你占的", "holder": t.get("machine")}
            elif not holder:
                return 400, {"error": "identity-required",
                             "hint": "release 必须带 machine（执行机）或 holder"}
        # v3.1（安全复审 F5）：holder 参与归属校验 —— 同机第二个实例不能把别人的占位放回队列。
        cur_holder = (t.get("holder") or "").strip()
        fenced_ok = _lease_fenced(t) and epoch_present and epoch_value == _lease_epoch_of(t)
        if cur_holder and holder and holder != cur_holder and not fenced_ok:
            return 409, {"error": "release 的 holder 与占位不一致", "holder": cur_holder}
        if (_lease_fenced(t) and epoch_present and epoch_value == _lease_epoch_of(t)
                and t.get("status") in TERMINAL_STATUS and status == t.get("status")):
            # 幂等重复回执：不改状态、不重复 add_event、不落盘。
            return 200, {
                "ok": True, "task_id": task_id, "status": status,
                "idempotent": True, "lease_epoch": _lease_epoch_of(t),
                "lease_protocol": int(t.get("lease_protocol") or 0),
                "fenced": _lease_fenced(t),
                "holder": (t.get("holder") or "").strip(),
            }
        if cur_holder and not holder and not fenced_ok:
            try:
                expired = float(t.get("lease_until") or 0) > 0 and float(t.get("lease_until") or 0) <= now()
            except Exception:
                expired = False
            same_machine = bool(machine and t.get("machine") and _canon_machine(machine) == _canon_machine(t.get("machine")))
            terminal = t.get("status") in TERMINAL_STATUS and status in TERMINAL_STATUS
            if not (terminal or (expired and same_machine)):
                return 409, {"error": "release 必须带同一 holder（终态归档/租约过期回收除外）", "holder": cur_holder}
        if t.get("status") in TERMINAL_STATUS and status != t.get("status") \
                and status != "superseded":
            return 409, {"error": "终态任务不能再改状态", "status": t.get("status")}
        receipt = _maint_receipt_check(t, body, status)
        if isinstance(receipt, tuple):
            return receipt
        t["status"] = status
        if status in TERMINAL_STATUS:
            t.pop("holder", None)
            t.pop("lease_until", None)
        t["updated_at"] = now()
        t["lease_until"] = 0
        if status == "queued":
            # v3.1（安全复审 F6）：回队列必须同时恢复 dispatch=auto 并清掉 machine，
            # 否则任务会变成"queued 但谁都派不出去 / 谁都认领不了"（与 untake 对齐）。
            t.pop("result", None)
            t.pop("reason", None)
            t.pop("remote_id", None)
            t.pop("taker", None)
            t.pop("holder", None)
            t.pop("machine", None)
            t.pop("maint_receipt_verified", None)
            t["dispatch"] = "auto"
            t["claimed_at"] = 0
            t["lease_protocol"] = 0
            _bump_lease_epoch(t)
        # P2-03：没带 note 的 release 不得清空原有回执/说明；只有显式提供才覆盖。
        if "note" in body or receipt == "unverified":
            note_text = _txt((body.get("note") or ""), 500) if "note" in body else str(t.get("note") or "")
            if receipt == "unverified" and "receipt-unverified" not in note_text:
                note_text = (note_text + " receipt-unverified").strip()
            t["note"] = note_text
        if body.get("artifact"):
            t["artifact"] = _txt(body["artifact"], 300)
        if machine:
            touch_machine(machine)
            STATE["machines"].setdefault(_canon_machine(machine), {})["current"] = ""
        add_event(status, machine, task_id, t.get("note") or "")
        save_state()
        return 200, {"ok": True, "task_id": task_id, "status": status}


@_atomic_mutation
def do_seen(body: dict) -> tuple[int, dict]:
    """任何一次 status 都算一次报到，避免空闲机器被误判离线"""
    err = _check_str_fields(body, ("machine",))
    if err:
        return err
    machine = (body.get("machine") or "").strip()
    if not machine:
        return 400, {"error": "machine 必填"}
    with STATE_LOCK:
        touch_machine(machine)
        save_state()
    return 200, {"ok": True}


@_atomic_mutation
def do_say(body: dict) -> tuple[int, dict]:
    err = _check_str_fields(body, ("machine", "task_id", "text"))
    if err:
        return err
    is_op = str(body.get("__created_by_role") or "") == "operator"
    if is_op:
        machine = "app-operator"
    else:
        raw_m = (body.get("machine") or "?").strip()
        machine = _txt(raw_m, 60) or "?"
    task_id = (body.get("task_id") or "").strip() if is_op else ""
    text = _txt((body.get("text") or "").strip(), 300)
    with STATE_LOCK:
        # 空机器名/占位符不建机器：以前缺省会写一个 ? 的幻影机器，
        # 面板上会多出一台永远离线的机器，还会把在线数算错。
        if not is_op and machine and machine != "?":
            touch_machine(machine)
        add_event("say", machine, task_id, text)
        save_state()
    return 200, {"ok": True}


@_atomic_mutation
def do_seed(body: dict) -> tuple[int, dict]:
    items = body.get("tasks") or []
    if not isinstance(items, list):
        return 400, {"error": "tasks 必须是数组"}
    if len(items) > MAX_SEED_ITEMS:
        return 413, {"error": "一次导入太多", "limit": MAX_SEED_ITEMS, "got": len(items)}
    # v2.9.9（P1）：字段类型校验前移到「预校验循环」，任一非法条目在下笔前整批拒绝，
    # 保证「失败=一条都不写」，不再边写边校验造成半批落盘。
    validated = []  # (tid, task_mode, maint_ticket, goal, machine, dispatch, model)
    for it in items:
        if isinstance(it, dict):
            raw_tid = it.get("task_id")
            if raw_tid is not None and not isinstance(raw_tid, str):
                return 400, {"error": "invalid-task-id", "hint": "task_id 必须是字符串"}
            tid = (raw_tid or "").strip()
            raw_mode = it.get("mode")
            if raw_mode is not None and not isinstance(raw_mode, str):
                return 400, {"error": "invalid-mode", "hint": "mode 必须是字符串"}
            for _field in ("machine", "dispatch", "title", "workspace", "note", "goal"):
                if it.get(_field) is not None and not isinstance(it.get(_field), str):
                    return 400, {"error": "invalid-field", "field": _field,
                                 "hint": f"{_field} 必须是字符串"}
            task_mode = (raw_mode or "").strip()[:10]
            maint_ticket, ticket_err = _validate_maint_ticket(it.get("maint_ticket"), task_mode)
            if ticket_err:
                return ticket_err
            # 与 do_create 同口径处理 goal：maint 的 goal 是签名 payload，必须逐字节原文，
            # 绝不能走 _txt 的 hex 脱敏（否则 sha256 被换成 <redacted>，副机 attest 时
            # payloadHash 对不上票据 -> maint-ticket-payload-mismatch）；agent 的 goal
            # 保留换行/git SHA、剥不可见控制字符，同样不走 hex 脱敏。
            if task_mode == "maint":
                it_goal = str(it.get("goal") or "").strip()[:300]
            else:
                it_goal = _txt(_clean_goal(it.get("goal") or "").strip(), 300, hex_values=False)
            machine = (it.get("machine") or "").strip()[:20]
            dispatch = (it.get("dispatch") or "").strip()[:20]
            model = _clean_model(it.get("model")).strip()[:160]
            validated.append((tid, task_mode, maint_ticket, it_goal, machine, dispatch, model))
        else:
            validated.append((str(it).strip(), "", "", "", "", "", ""))
    with STATE_LOCK:
        # v2.9.9（P1）：进入写循环前先做整批容量预判。先算本批待新增（尚不存在）的 tid 数，
        # 若会使总数超出 MAX_TASKS，先尝试淘汰终态任务，仍不够则**在未插入任何任务前** 413。
        # v2.9.9（P3-2）：413 必须零副作用 —— 旧实现先 prune 再判，prune 已删终态任务却未
        # save_state，导致「413 但内存少了任务/磁盘没变」的分叉。现在先统计可淘汰终态条数，
        # 只有终态足够（>=needed）才 prune 并继续；不足则**不 prune、直接 413**。
        new_tids = {v[0] for v in validated if v[0] and v[0] not in STATE["tasks"]}
        projected = len(STATE["tasks"]) + len(new_tids)
        if projected > MAX_TASKS:
            needed = projected - MAX_TASKS
            removable = sum(
                1 for _t in STATE["tasks"].values()
                if isinstance(_t, dict) and (_t.get("status") or "") in TERMINAL_STATUS
            )
            if removable < needed:
                return 413, {"error": "板子任务数到上限", "limit": MAX_TASKS, "hint": "可用 admin token 调用 POST /api/prune 清理终态任务"}
            # 终态足够：一次腾出 len(new_tids) 个空位（批量插入），保证插入后不超上限。
            prune_terminal_tasks(evict_for_capacity=True, free_slots=len(new_tids))
            if len(STATE["tasks"]) + len(new_tids) > MAX_TASKS:
                # 兜底（理论上不会触发）：绝不带着内存改动返回 413 —— 交给原子回滚。
                raise OSError("seed-capacity-prune-insufficient")
        seed_base = now()
        for _v in STATE["tasks"].values():
            try:
                seed_base = max(seed_base, int(_v.get("created_at") or 0) + 1)
            except (TypeError, ValueError):
                pass
        added = 0
        for tid, task_mode, maint_ticket, it_goal, machine, dispatch, model in validated:
            if not tid or tid in STATE["tasks"]:
                continue
            STATE["tasks"][tid] = {
                "status": "queued",
                "machine": machine,
                "owner": machine,
                "agent": "",
                "note": "",
                "mode": task_mode,
                "goal": it_goal,
                "dispatch": dispatch,
                "model": model,
                # v2.6.20：seed 也能带票据（与 do_create 同字段、同语义、同校验）。
                "maint_ticket": maint_ticket,
                "created_at": seed_base + added,
                "claimed_at": 0,
                "lease_until": 0,
                "updated_at": now(),
                "progress": "",
                "artifact": "",
            }
            added += 1
        if added:
            add_event("seed", "", "", "added=%d total=%d" % (added, len(STATE["tasks"])))
        save_state()
    return 200, {"ok": True, "added": added, "total": len(STATE["tasks"])}


# ---------------------------------------------------------------- HTML
def human_age(ts: int) -> str:
    v = _safe_int(ts, 0)
    if not v:
        return "-"
    d = max(0, now() - v)
    if d < 60:
        return f"{d}秒前"
    if d < 3600:
        return f"{d // 60}分钟前"
    return f"{d // 3600}小时前"


def render_html(snap: dict) -> str:
    c = snap["counts"]
    rows = []
    machines_map = snap.get("machines") or {}
    ordered_names = sorted(
        machines_map.keys(),
        key=lambda n: (0 if str(n).lower() == "host" else 1, str(n).lower()),
    )
    for name in ordered_names:
        m = machines_map.get(name) or {}
        on = m.get("online")
        cur = m.get("current") or "空闲"
        rows.append(
            f"<tr><td>{html.escape(str(name))}</td><td class='{'on' if on else 'off'}'>"
            f"{'在线' if on else '离线'}</td><td>{html.escape(str(cur))}</td><td>{human_age(m.get('last_seen', 0))}</td>"
            f"<td>{html.escape(str(m.get('note') or ''))}</td></tr>"
        )
    if not rows:
        rows.append("<tr><td colspan='5'>暂无已上报机器</td></tr>")
    tregs = []
    for tid, t in sorted(snap["tasks"].items()):
        st = t.get("status")
        cls = {"done": "done", "blocked": "bad", "failed": "bad", "stale": "warn"}.get(st, "todo")
        note = html.escape(str(t.get("note") or ""))
        prog = html.escape(str(t.get("progress") or ""))
        who = t.get("machine") or t.get("owner") or "-"
        tregs.append(
            f"<tr class='{cls}'><td>{html.escape(str(tid))}</td><td>{html.escape(str(st))}</td>"
            f"<td>{html.escape(str(who))}</td>"
            f"<td>{prog}</td><td>{note}</td><td>{human_age(t.get('updated_at', 0))}</td></tr>"
        )
    evs = []
    for e in reversed(snap["events"][-18:]):
        ev_t = _safe_int(e.get("t", 0)) if isinstance(e, dict) else 0
        evs.append(
            f"<li><span class='t'>{time.strftime('%H:%M:%S', time.localtime(ev_t))}</span> "
            f"<b>{html.escape(str(e.get('machine') or ''))}</b> {html.escape(str(e.get('kind') or ''))} "
            f"{html.escape(str(e.get('task') or ''))} "
            f"{html.escape(str(e.get('text') or ''))}</li>"
        )
    return f"""<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta http-equiv="refresh" content="5">
<title>GP 作业板</title>
<style>
body{{font-family:"Microsoft YaHei",system-ui,sans-serif;background:#0e1116;color:#e8ecf1;margin:0;padding:18px}}
h1{{font-size:18px;margin:0 0 4px}} .sub{{color:#8b949e;font-size:12px;margin-bottom:14px}}
table{{border-collapse:collapse;width:100%;margin-bottom:18px;font-size:13px}}
th,td{{border-bottom:1px solid #232a33;padding:6px 8px;text-align:left}}
th{{color:#8b949e;font-weight:400;font-size:12px}}
.on{{color:#5dd39e}} .off{{color:#e8756b}} .done td{{color:#5dd39e}}
.bad td{{color:#e8756b}} .warn td{{color:#e8b44b}} .todo td{{color:#c9d1d9}}
li{{font-size:13px;margin:3px 0;color:#c9d1d9}} .t{{color:#6e7681;font-family:Consolas,monospace}}
.pill{{display:inline-block;padding:2px 8px;border-radius:10px;background:#1b222b;margin-right:8px;font-size:12px}}
</style></head><body>
<h1>GP 作业板 · 多机现场</h1>
<div class="sub">{time.strftime('%Y-%m-%d %H:%M:%S')} · 每 5 秒刷新 · 共 {len(snap['tasks'])} 道工序</div>
<div><span class="pill">排队 {c.get('queued',0)}</span><span class="pill">进行中 {c.get('claimed',0)+c.get('running',0)}</span>
<span class="pill">完成 {c.get('done',0)}</span><span class="pill">卡住 {c.get('blocked',0)+c.get('failed',0)}</span>
<span class="pill">过期 {c.get('stale',0)}</span></div>
<h3>机器</h3><table><tr><th>角色</th><th>状态</th><th>正在做</th><th>最后心跳</th><th>备注</th></tr>
{''.join(rows)}</table>
<h3>工序</h3><table><tr><th>task_id</th><th>状态</th><th>谁</th><th>进度</th><th>备注</th><th>更新</th></tr>
{''.join(tregs)}</table>
<h3>最近动静</h3><ul>{''.join(evs)}</ul>
</body></html>"""


# ---------------------------------------------------------------- HTTP
# 鉴权主体与 Token 映射（F-01）：
# 支持 GP_BOARD_TOKEN_MAP={"admin":"<tok>","worker-1":"<tok>"} 以及旧 GP_BOARD_TOKENS/GP_BOARD_TOKEN。
_TOKEN_MAP_INIT_ERROR = ""
_SUBJECT_BY_TOKEN: dict[str, dict] = {}
_ALL_TOKENS_LIST: list[str] = []
_APP_TOKENS: dict[str, str] = {}
_APP_DERIVE_SOURCE = "none"
_PAIRING_ENABLED = False
_LEGACY_APP_TOKENS_ACTIVE = False
_CURRENT_ADMIN_FP = ""
# v2.8.22（审查 SEC-2819-10）：旧的单一 GP_BOARD_TOKEN(S) 仍等价 admin，
# 过渡期保留但在 /api/health 回显，便于 doctor/运维发现"所有人都拿到 admin"的部署。
_LEGACY_ADMIN_ACTIVE = False

_CROCKFORD_B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_CROCKFORD_RE = re.compile(r"^[0-9A-HJKMNP-TV-Z]{6}$")
_HEX32_RE = re.compile(r"^[0-9a-fA-F]{32}$")
_DEVICE_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
PAIR_CODE_TTL_SEC = max(1, int(os.environ.get("GP_BOARD_PAIR_TTL_SEC") or 120))
DEVICE_TOKEN_TTL_SEC = max(1, int(os.environ.get("GP_BOARD_DEVICE_TTL_SEC") or 604800))
PAIR_CODE_MAX_ACTIVE = 5
PAIR_RATE_PER_MIN = 5
OPERATOR_CREATE_PER_MIN = max(1, int(os.environ.get("GP_BOARD_OP_RATE_MIN") or 6))
OPERATOR_CREATE_PER_HOUR = max(1, int(os.environ.get("GP_BOARD_OP_RATE_HOUR") or 30))
OPERATOR_SAY_PER_MIN = max(1, int(os.environ.get("GP_BOARD_OP_SAY_MIN") or 20))
OPERATOR_SAY_PER_HOUR = max(1, int(os.environ.get("GP_BOARD_OP_SAY_HOUR") or 120))
OPERATOR_MAX_ACTIVE = max(1, int(os.environ.get("GP_BOARD_OP_MAX_ACTIVE") or 20))

_PAIR_LOCK = threading.RLock()
_PAIR_CODES: dict[str, dict] = {}
_RECENT_DEVICE_TOKENS: list[str] = []
_RATE_LOCK = threading.Lock()
_RATE_BUCKETS: dict[str, list[float]] = {}


def _derive_app_token(admin_secret: str, purpose: str) -> str:
    digest = hmac.new(admin_secret.encode("utf-8"), purpose.encode("utf-8"), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")


def _init_token_auth() -> str:
    global _SUBJECT_BY_TOKEN, _ALL_TOKENS_LIST, _LEGACY_ADMIN_ACTIVE, _APP_TOKENS, _APP_DERIVE_SOURCE
    global _PAIRING_ENABLED, _LEGACY_APP_TOKENS_ACTIVE, _CURRENT_ADMIN_FP
    subj_map: dict[str, dict] = {}
    token_to_key: dict[str, str] = {}
    tokens_list: list[str] = []
    map_admin_secret = ""

    legacy_raw = []
    for chunk in (os.environ.get("GP_BOARD_TOKENS", ""), os.environ.get("GP_BOARD_TOKEN", "")):
        for tok in chunk.split(","):
            t = tok.strip()
            if t:
                legacy_raw.append(t)
    legacy_admin_tokens = list(dict.fromkeys(legacy_raw))
    _LEGACY_ADMIN_ACTIVE = bool(legacy_admin_tokens)

    map_str = (os.environ.get("GP_BOARD_TOKEN_MAP") or "").strip()
    if map_str:
        try:
            parsed = json.loads(map_str)
            if not isinstance(parsed, dict):
                return "GP_BOARD_TOKEN_MAP 必须是 JSON 对象"
        except Exception as exc:
            return f"GP_BOARD_TOKEN_MAP JSON 解析失败: {exc}"

        for k, v in parsed.items():
            if not isinstance(k, str) or not isinstance(v, str):
                return "GP_BOARD_TOKEN_MAP 键和值必须都是字符串"
            tok = v.strip()
            key_name = k.strip().lower()
            if key_name != "admin" and not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}", key_name):
                return f"GP_BOARD_TOKEN_MAP 键名非法: {k}"
            if len(tok) < 16:
                return f"GP_BOARD_TOKEN_MAP 内部 token 过短（长度需 >= 16）: {k}"
            if tok in token_to_key:
                return f"GP_BOARD_TOKEN_MAP 内部不同键使用了同一个 token: {key_name} 与 {token_to_key[tok]}"
            token_to_key[tok] = key_name

            if key_name == "admin":
                subj_map[tok] = {"name": "admin", "role": "admin", "machine": ""}
                if not map_admin_secret:
                    map_admin_secret = tok
            else:
                subj_map[tok] = {"name": key_name, "role": "machine", "machine": key_name}
            tokens_list.append(tok)

    for leg_tok in legacy_admin_tokens:
        if len(leg_tok) < 16:
            return "GP_BOARD_TOKEN(S) 内部 token 过短（长度需 >= 16）"
        if leg_tok in token_to_key:
            mapped_key = token_to_key[leg_tok]
            if mapped_key != "admin":
                return f"GP_BOARD_TOKEN_MAP 机器键 {mapped_key} 的 token 与旧 GP_BOARD_TOKEN 冲突"
        else:
            token_to_key[leg_tok] = "admin"
            subj_map[leg_tok] = {"name": "admin", "role": "admin", "machine": ""}
            tokens_list.append(leg_tok)

    admin_candidates = [tok for tok, kname in token_to_key.items() if kname == "admin"]
    app_tokens: dict[str, str] = {}
    if map_admin_secret:
        admin_secret = map_admin_secret
        derive_source = "GP_BOARD_TOKEN_MAP[admin]"
        if len(admin_candidates) > 1:
            derive_source += f" (共 {len(admin_candidates)} 个 admin token，按规则取第一个)"
    elif legacy_admin_tokens:
        admin_secret = legacy_admin_tokens[0]
        derive_source = "GP_BOARD_TOKENS/GP_BOARD_TOKEN[0]"
        if len(admin_candidates) > 1:
            derive_source += f" (共 {len(admin_candidates)} 个 admin token，按规则取第一个)"
    else:
        admin_secret = ""
        derive_source = "none (未配置 admin token)"

    _PAIRING_ENABLED = bool(admin_secret)
    _CURRENT_ADMIN_FP = hashlib.sha256(admin_secret.encode("utf-8")).hexdigest()[:16] if admin_secret else ""

    legacy_app_enabled = (os.environ.get("GP_BOARD_LEGACY_APP_TOKENS") or "").strip() == "1"
    _LEGACY_APP_TOKENS_ACTIVE = bool(admin_secret and legacy_app_enabled)
    # SEC-01：静态派生应用令牌默认关闭；仅显式设 GP_BOARD_LEGACY_APP_TOKENS=1 时放行并标 deprecated。
    if _LEGACY_APP_TOKENS_ACTIVE:
        viewer_tok = _derive_app_token(admin_secret, "app-viewer-v1")
        operator_tok = _derive_app_token(admin_secret, "app-operator-v1")
        app_tokens = {"viewer": viewer_tok, "operator": operator_tok}
        subj_map[viewer_tok] = {"name": "app-viewer", "role": "viewer", "machine": ""}
        subj_map[operator_tok] = {"name": "app-operator", "role": "operator", "machine": ""}

    _APP_TOKENS = app_tokens
    _APP_DERIVE_SOURCE = derive_source
    _SUBJECT_BY_TOKEN = subj_map
    _ALL_TOKENS_LIST = tokens_list
    return ""


_TOKEN_MAP_INIT_ERROR = _init_token_auth()
BOARD_TOKENS = tuple(_ALL_TOKENS_LIST)
BOARD_TOKEN = BOARD_TOKENS[0] if BOARD_TOKENS else ""


def _device_admin_fp(token: str) -> str:
    """设备记录里的 admin 指纹：以设备令牌为键的 HMAC(admin_secret)。

    只存 16 hex 短指纹用于判断「admin 是否被轮换/移除」；它是 HMAC 而不是
    admin_secret 的哈希，拿到 state.json 的攻击者没有设备令牌就算不出候选值，
    因此不能当作离线字典校验器用（SEC-01b，安全审查 P2）。
    """
    if not _CURRENT_ADMIN_FP:
        return ""
    return hmac.new(token.encode("utf-8"), _CURRENT_ADMIN_FP.encode("utf-8"), hashlib.sha256).hexdigest()[:16]


def _cleanup_pair_codes(now_ts: float) -> None:
    stale = [
        c for c, rec in _PAIR_CODES.items()
        # v2.9.2 红线复审：state.json 里的 pair_codes 被改坏成非 dict 时清掉，不让配对接口 500。
        if (not isinstance(rec, dict)) or ((now_ts - float(rec.get("expires_at") or 0.0)) > 600.0)
    ]
    for c in stale:
        _PAIR_CODES.pop(c, None)


def _check_rate_windows(checks: list[tuple[str, int, float]]) -> tuple[bool, int]:
    now_ts = time.time()
    with _RATE_LOCK:
        if len(_RATE_BUCKETS) > 1024:
            for k in list(_RATE_BUCKETS.keys()):
                if not _RATE_BUCKETS[k] or (now_ts - _RATE_BUCKETS[k][-1]) > 3600.0:
                    _RATE_BUCKETS.pop(k, None)
        for key, limit, win in checks:
            hits = [t for t in _RATE_BUCKETS.get(key, ()) if (now_ts - t) < win]
            _RATE_BUCKETS[key] = hits
            if len(hits) >= limit:
                retry = max(1, int(math.ceil(hits[0] + win - now_ts)))
                return False, retry
        for key, _, _ in checks:
            _RATE_BUCKETS.setdefault(key, []).append(now_ts)
    return True, 0


def _role_allows(subj: dict | None, path: str, method: str) -> bool:
    if not subj:
        return False
    role = subj.get("role") or ("machine" if subj.get("machine") else "admin")
    if role == "admin":
        return True
    if role == "viewer":
        return method == "GET" and path in ("/api/health", "/api/board")
    if role == "operator":
        if method == "GET":
            return path in ("/api/health", "/api/board")
        if method == "POST":
            return path in ("/api/create", "/api/say")
        return False
    if role == "machine":
        return True
    return False


# POST 路由分类清单（审计不变量 I11）：每条 POST 路由必须且只能属于一类。
# - public：免 token 入口（仅 /api/pair，凭配对码换设备令牌）
# - admin：调度/管理面，机器绑定 token 一律 403
# - task：执行面，必须通过任务归属校验
# - member：机器自述/事件面，机器绑定 token 可调用
public_routes = {"/api/pair"}
admin_routes = {"/api/alias", "/api/forget-machine", "/api/seed", "/api/create",
                "/api/take", "/api/untake", "/api/prune", "/api/revoke", "/api/pair/code"}
task_routes = {"/api/claim", "/api/mark", "/api/beat", "/api/release", "/api/attach"}
member_routes = {"/api/caps", "/api/metrics", "/api/say", "/api/seen"}
_POST_ROUTE_CLASSES = frozenset(public_routes | admin_routes | task_routes | member_routes)


def _validate_route_classification() -> str:
    """I11 启动自检：分类集合两两互斥；返回错误描述（空串表示通过）。"""
    classes = (("public", public_routes), ("admin", admin_routes),
               ("task", task_routes), ("member", member_routes))
    seen: dict[str, str] = {}
    for name, routes in classes:
        for path in routes:
            if path in seen:
                return "POST 路由 %s 同时登记在 %s 与 %s" % (path, seen[path], name)
            seen[path] = name
    return ""


def _extract_token(headers) -> str:
    """支持 x-board-token 与 Authorization: Bearer <token>（双板对齐 P1-6）。"""
    tok = (headers.get("x-board-token") or "").strip()
    if tok:
        return tok
    auth = (headers.get("Authorization") or "").strip()
    if len(auth) >= 7 and auth[:7].lower() == "bearer ":
        return auth[7:].strip()
    return ""


def _auth_subject(headers) -> dict | None:
    if not BOARD_TOKENS:
        return None
    got = _extract_token(headers)
    if not got:
        return None
    try:
        got_b = got.encode("utf-8")
    except Exception:
        return None
    matched_subj = None
    for want_tok, subj in _SUBJECT_BY_TOKEN.items():
        try:
            if hmac.compare_digest(got_b, want_tok.encode("utf-8")):
                matched_subj = subj
        except Exception:
            continue
    if matched_subj is not None:
        return matched_subj

    # SEC-01：每设备随机令牌校验（sha256 hash 匹配 + 未过期 + 角色合法 + admin 未轮换 + device_id 未伪造）
    got_hash_b = hashlib.sha256(got_b).hexdigest().encode("ascii")
    claimed_dev_id = (headers.get("x-board-device-id") or "").strip()
    now_ts = now()
    with STATE_LOCK:
        devices = _devices_dict()
        if not devices:
            return None
        matched_dev: tuple[str, dict] | None = None
        for dev_id, rec in devices.items():
            if not isinstance(rec, dict):
                continue
            stored_hash = str(rec.get("token_hash") or "").strip().lower()
            if not stored_hash:
                continue
            try:
                if hmac.compare_digest(got_hash_b, stored_hash.encode("ascii")):
                    matched_dev = (str(dev_id), rec)
            except Exception:
                continue
        if matched_dev is None:
            return None
        dev_id, rec = matched_dev
        dev_role = str(rec.get("role") or "").strip()
        if dev_role not in ("operator", "viewer"):
            return None
        try:
            exp = int(rec.get("expires_at") or 0)
        except (TypeError, ValueError):
            exp = 0
        if exp <= now_ts:
            return None
        rec_admin_fp = str(rec.get("admin_fp") or "").strip()
        # SEC-01b（P2）：admin 指纹严格 fail-closed——admin 令牌被移除/轮换后，旧设备令牌一律失效。
        want_admin_fp = _device_admin_fp(got)
        if not rec_admin_fp or not want_admin_fp or not hmac.compare_digest(rec_admin_fp, want_admin_fp):
            return None
        # SEC-01b（P3）：两侧先编码，避免非 ASCII 头值让 compare_digest 抛 TypeError（请求无响应）。
        if claimed_dev_id and not hmac.compare_digest(claimed_dev_id.encode("utf-8"), dev_id.encode("utf-8")):
            return None
        # SEC-01b（P2）：last_seen 只做 300s 粗更新，避免 App 轮询读请求每 30s 触发 state.json 全量重写。
        try:
            prev_seen = int(rec.get("last_seen") or 0)
        except (TypeError, ValueError):
            prev_seen = 0
        if now_ts - prev_seen >= 300:
            rec["last_seen"] = now_ts
            save_state(immediate=False)
        return {
            "name": f"device:{dev_id}",
            "role": dev_role,
            "machine": "",
            "device_id": dev_id,
        }


def _token_ok(headers) -> bool:
    return _auth_subject(headers) is not None


def _origin_allowed(handler) -> bool:
    """防浏览器 CSRF：带 Origin 的跨站请求一律拒绝（含 /api/create 这类建单入口）。"""
    origin = (handler.headers.get("Origin") or "").strip()
    if not origin:
        return True  # 非浏览器客户端（curl / PowerShell / 插件）
    allow = {o.strip() for o in (os.environ.get("GP_BOARD_ORIGINS") or "").split(",") if o.strip()}
    return origin in allow


@_atomic_mutation
def do_pair_code(body: dict) -> tuple:
    """签发设备配对码（v2.10.0：并入 admin_routes + _atomic_mutation）。

    返回 (code, obj) 或 (code, obj, extra_headers) —— 由 do_POST 统一分发与回包。
    """
    client_ip = str(body.get("__client") or "unknown").strip() or "unknown"
    allowed, retry = _check_rate_windows([(f"pair_code:{client_ip}", PAIR_RATE_PER_MIN, 60.0)])
    if not allowed:
        return 429, {"error": "rate-limited", "hint": "生成配对码过于频繁，请稍后重试"}, {"Retry-After": str(retry)}
    role = str(body.get("role") or "operator").strip()
    if role not in ("operator", "viewer"):
        return 400, {"error": "invalid-role", "hint": "role 仅支持 operator 或 viewer"}
    if not _PAIRING_ENABLED:
        return 403, {"error": "role-disabled", "hint": "当前板子未配置 admin token，无法签发设备凭据"}
    with _PAIR_LOCK, STATE_LOCK:
        now_ts = time.time()
        _cleanup_pair_codes(now_ts)
        active = [v for v in _PAIR_CODES.values() if not v.get("used") and float(v.get("expires_at") or 0.0) > now_ts]
        if len(active) >= PAIR_CODE_MAX_ACTIVE:
            earliest = min(float(v["expires_at"]) for v in active)
            wait_s = max(1, int(math.ceil(earliest - now_ts)))
            return 429, {"error": "too-many-active-codes", "hint": "活跃配对码已达上限（5 个），请等待过期或使用现有码"}, {"Retry-After": str(wait_s)}
        code = ""
        for _ in range(16):
            code = "".join(secrets.choice(_CROCKFORD_B32) for _ in range(6))
            if code not in _PAIR_CODES:
                break
        expires_at = int(now_ts + PAIR_CODE_TTL_SEC)
        _PAIR_CODES[code] = {
            "role": role,
            "expires_at": float(expires_at),
            "created_at": now_ts,
            "used": False,
            "ip": client_ip,
        }
        add_event("pair-issued", "", "", f"role={role} code=..{code[-2:]} ip={client_ip}")
        # R8：签发即落盘（immediate=True）—— 未消费码必须在进程被杀/重启后仍可兑换。
        save_state(immediate=True)
    return 200, {"ok": True, "code": code, "expires_at": expires_at, "role": role, "ttl": PAIR_CODE_TTL_SEC}


class Handler(BaseHTTPRequestHandler):
    server_version = "GPBoard/1.0"
    sys_version = ""

    def setup(self):
        super().setup()
        try:
            self.connection.settimeout(15)  # v1.3.11（M2）：半开连接最多占 15 秒
        except Exception:
            pass

    def _send(self, code: int, body: bytes, ctype: str, extra_headers: dict | None = None) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        # v3.1：不再无条件 Access-Control-Allow-Origin: *。只有显式配了 GP_BOARD_ORIGINS
        # 才回单值 ACAO；跨站浏览器请求在 do_GET/do_POST 里已按 Origin 拒绝。
        allow = {o.strip() for o in (os.environ.get("GP_BOARD_ORIGINS") or "").split(",") if o.strip()}
        origin = (self.headers.get("Origin") or "").strip()
        if origin and origin in allow:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        if extra_headers:
            for hk, hv in extra_headers.items():
                self.send_header(str(hk), str(hv))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, code: int, obj: dict, extra_headers: dict | None = None) -> None:
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", extra_headers=extra_headers)

    def _read_json(self) -> dict:
        # R-10（FIX-16）：超过 MAX_BODY_BYTES 时不读超限部分，标记后由 do_POST 回 413 + Connection: close。
        self._body_too_large = False
        self._invalid_json_type = False
        self._invalid_content_length = False
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except (TypeError, ValueError):
            self._invalid_content_length = True
            return {}
        if n <= 0:
            return {}
        if n > MAX_BODY_BYTES:
            self._body_too_large = True
            # 有界 drain 至多 MAX_BODY_BYTES，避免客户端尚未发完 body 就被 RST 打断而读不到 413。
            try:
                self.rfile.read(min(n, MAX_BODY_BYTES))
            except Exception:
                pass
            return {}
        try:
            data = json.loads(self.rfile.read(n).decode("utf-8"))
        except Exception:
            return {}
        if not isinstance(data, dict):
            self._invalid_json_type = True
            return {}
        return data

    def log_message(self, fmt, *args):
        try:
            print(f"[{time.strftime('%H:%M:%S')}] {self.address_string()} {fmt % args}", flush=True)
        except Exception:
            pass

    def do_OPTIONS(self):
        if not _origin_allowed(self):
            self._json(403, {"error": "origin not allowed", "hint": "跨站请求被拒；需要的话用 GP_BOARD_ORIGINS 显式放行"})
            return
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        allow = {o.strip() for o in (os.environ.get("GP_BOARD_ORIGINS") or "").split(",") if o.strip()}
        origin = (self.headers.get("Origin") or "").strip()
        if origin and origin in allow:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, HEAD, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Board-Token, Authorization, X-Board-Device-Id")
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Vary", "Origin")
        self.end_headers()

    def do_GET(self):
        u = urlparse(self.path)
        u = u._replace(path=(u.path.rstrip("/") or "/"))
        if u.path == "/api/health":
            subj_health = _auth_subject(self.headers)
            if not subj_health:
                self._json(200, {"ok": True})
                return
            role_h = subj_health.get("role") or ("machine" if subj_health.get("machine") else "admin")
            # v2.8.21（自查 SEC-2819-06）：绑定 token 的 health 只统计本机任务，
            # 不把全板任务总数当成本机可见面泄露出去。
            health_machine = _canon_machine(subj_health.get("machine", ""))
            if health_machine:
                health_low = health_machine.lower()
                with STATE_LOCK:
                    health_tasks = sum(
                        1 for v in STATE["tasks"].values()
                        if _canon_machine(v.get("machine", "")).lower() == health_low
                    )
            else:
                with STATE_LOCK:
                    health_tasks = len(STATE["tasks"])
            uptime_sec = int(max(0, time.monotonic() - SERVER_START_TIME))
            if health_machine:
                # R-07（FIX-13）：绑定 token 只回本机最小面；部署态势字段（authTokens/
                # legacyAdminActive/build/routes/reconcileError）仅 admin 可见。
                self._json(200, {"ok": True, "uptime": uptime_sec, "machine": health_machine,
                                 "tasks": health_tasks, "version": 4})
            elif role_h in ("viewer", "operator"):
                self._json(200, {"ok": True, "uptime": uptime_sec, "tasks": health_tasks, "version": 4})
            else:
                self._json(200, {"ok": True, "uptime": uptime_sec, "tasks": health_tasks,
                                 "auth": bool(BOARD_TOKENS), "authTokens": len(BOARD_TOKENS),
                                 "legacyAdminActive": _LEGACY_ADMIN_ACTIVE,
                                 "legacyAppTokensActive": _LEGACY_APP_TOKENS_ACTIVE,
                                 "authReads": True, "holder": True, "version": 4,
                                 "hardened": True, "failClosed": True, "singleInstance": True,
                                 "reconcileError": RECONCILE_ERROR,
                                 "build": BUILD,
                                 "allowLegacyWorkers": ALLOW_LEGACY_WORKERS,
                                 "minWorkerProtocol": EFFECTIVE_MIN_WORKER_PROTOCOL,
                                 "configWarnings": list(BOARD_CONFIG_WARNINGS),
                                 "routes": ["take", "untake", "attach", "mark", "release"]})
            return
        if not _origin_allowed(self):
            self._json(403, {"error": "origin not allowed", "hint": "跨站请求被拒；需要的话用 GP_BOARD_ORIGINS 显式放行"})
            return
        subj = _auth_subject(self.headers)
        if not subj:
            accept = (self.headers.get("Accept") or "").lower()
            if u.path in ("/", "/index.html") and "text/html" in accept:
                page = (
                    "<!doctype html><html lang=\"zh\"><head><meta charset=\"utf-8\">"
                    "<title>需要鉴权 · GP 作业板</title></head>"
                    "<body style=\"font-family:system-ui,sans-serif;background:#0e1116;color:#e8ecf1;padding:32px\">"
                    "<h1>401 未授权</h1>"
                    "<p>这个作业板已开启鉴权。浏览器直接访问根路径不携带令牌。</p>"
                    "<p>请在 API 请求中附带 <code>x-board-token</code> 或 <code>Authorization: Bearer &lt;token&gt;</code>，或使用 DSH 插件面板查看。</p>"
                    "</body></html>"
                ).encode("utf-8")
                self._send(401, page, "text/html; charset=utf-8", extra_headers={
                    "X-Content-Type-Options": "nosniff",
                    "X-Frame-Options": "DENY",
                })
                return
            self._json(401, {"error": "unauthorized", "hint": "这个板子开了鉴权，读写请求都必须带 x-board-token 或 Authorization: Bearer 头"})
            return
        if not _role_allows(subj, u.path, "GET"):
            self._json(403, {"error": "admin-only", "hint": "该角色无权访问此资源"})
            return

        if u.path in ("/", "/index.html"):
            if subj.get("machine"):
                self._json(403, {"error": "admin-only", "hint": "该操作需要 admin token"})
                return
            self._send(200, render_html(board_snapshot()).encode("utf-8"), "text/html; charset=utf-8")
        elif u.path == "/api/board":
            q = parse_qs(u.query)
            param_machine = (q.get("machine") or [""])[0]
            canon_bound = _canon_machine(subj.get("machine", ""))
            if canon_bound:
                if param_machine and _canon_machine(param_machine).lower() != canon_bound.lower():
                    self._json(403, {"error": "machine-forbidden", "hint": "token 未绑定该机器"})
                    return
                who = canon_bound
                # v2.8.21（自查 SEC-2819-07）：events 在快照内先按机过滤再取尾 30 条，
                # 否则繁忙板子上本机事件会被别机事件挤出窗口。
                snap = board_snapshot(who, who)
                with STATE_LOCK:
                    # v2.8.20（审查 SEC-2819-02）：机器绑定 token 的键是小写机器名，
                    # 而任务里的 machine 可能是显示写法（worker-1）；在机器尚未上报 caps、
                    # alias 表也映射不到时，_canon_machine 无法折回同一写法。身份比较
                    # 统一按 lower() 比，避免自己的任务在注册前不可见。
                    bound_low = canon_bound.lower()
                    snap["tasks"] = {
                        k: v for k, v in snap["tasks"].items()
                        if _canon_machine(v.get("machine", "")).lower() == bound_low
                    }
                    snap["machines"] = {
                        k: v for k, v in snap["machines"].items()
                        if _canon_machine(k).lower() == bound_low
                    }
                    snap["counts"] = {
                        s: sum(1 for t in snap["tasks"].values() if t.get("status") == s)
                        for s in ("queued", "claimed", "running", "done", "blocked", "failed", "stale", "superseded")
                    }
                self._json(200, snap)
            else:
                who = "" if subj.get("role") in ("viewer", "operator") else param_machine
                self._json(200, board_snapshot(who))
        else:
            self._json(404, {"error": "not found"})

    do_HEAD = do_GET

    def _client_ip(self) -> str:
        try:
            return _resolve_client_ip(
                self.client_address[0],
                ", ".join(self.headers.get_all("X-Forwarded-For") or []),
            )
        except Exception:
            return "unknown"

    def _handle_pair(self, body: dict, client_ip: str | None = None, code: str | None = None) -> None:
        if client_ip is None:
            client_ip = self._client_ip()
            allowed, retry = _check_rate_windows([(f"pair:{client_ip}", PAIR_RATE_PER_MIN, 60.0)])
            if not allowed:
                self._json(429, {"error": "rate-limited", "hint": "配对请求过于频繁，请稍后重试"},
                           extra_headers={"Retry-After": str(retry)})
                return
        if code is None:
            code = str(body.get("code") or "").strip()
            if not _CROCKFORD_RE.fullmatch(code):
                self._json(400, {"error": "invalid-code", "hint": "配对码格式不正确（需 6 位大写 Crockford Base32）"})
                return
        suffix = code[-2:]
        fail_reason = ""
        role = ""
        tok = ""
        resp_code = 200
        resp_obj = None
        client_meta = body.get("client")
        client_tag = ""
        if isinstance(client_meta, dict):
            plat = _txt(str(client_meta.get("platform") or ""), 24)
            ver = _txt(str(client_meta.get("ver") or ""), 24)
            if plat or ver:
                client_tag = f" client={plat}/{ver}"
        device_id = ""
        ttl_sec = DEVICE_TOKEN_TTL_SEC
        try:
            with _PAIR_LOCK, STATE_LOCK:
                now_ts = time.time()
                _cleanup_pair_codes(now_ts)
                rec = _PAIR_CODES.get(code)
                if rec is None:
                    fail_reason = "code-not-found"
                elif rec.get("used"):
                    fail_reason = "code-used"
                elif float(rec.get("expires_at") or 0.0) <= now_ts:
                    fail_reason = "code-expired"
                else:
                    role = str(rec.get("role") or "operator")
                    if not _PAIRING_ENABLED or role not in ("operator", "viewer"):
                        fail_reason = "role-disabled"
                if fail_reason:
                    add_event("pair-failed", "", "", f"reason={fail_reason} code=..{suffix} ip={client_ip}")
                    save_state(immediate=False)
                else:
                    snap = copy.deepcopy(STATE)
                    try:
                        rec["used"] = True
                        # SEC-01：生成 256-bit 随机每设备令牌，明文只返回一次，state 仅落 sha256 hash。
                        tok = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii").rstrip("=")
                        _RECENT_DEVICE_TOKENS.append(tok)
                        if len(_RECENT_DEVICE_TOKENS) > 256:
                            del _RECENT_DEVICE_TOKENS[:-256]
                        device_id = "dev-" + secrets.token_hex(8)
                        tok_hash = hashlib.sha256(tok.encode("utf-8")).hexdigest()
                        issued_at = now()
                        expires_at = issued_at + ttl_sec
                        devices = _devices_dict()
                        if len(devices) >= 256:
                            expired_ids = [
                                did for did, drec in devices.items()
                                if not isinstance(drec, dict) or _safe_int(drec.get("expires_at")) <= issued_at
                            ]
                            for did in expired_ids:
                                devices.pop(did, None)
                        if len(devices) >= 256:
                            ordered = sorted(
                                devices.items(),
                                key=lambda kv: _safe_int(kv[1].get("last_seen")) if isinstance(kv[1], dict) else 0,
                            )
                            for did, _ in ordered[: len(devices) - 240]:
                                devices.pop(did, None)
                        devices[device_id] = {
                            "device_id": device_id,
                            "role": role,
                            "token_hash": tok_hash,
                            "created_at": issued_at,
                            "expires_at": expires_at,
                            "last_seen": issued_at,
                            "admin_fp": _device_admin_fp(tok),
                        }
                        add_event("pair-consumed", "", "", f"role={role} device_id={device_id} code=..{suffix} ip={client_ip}{client_tag}")
                        save_state(immediate=True)
                    except (OSError, PermissionError) as exc:
                        STATE.clear()
                        STATE.update(snap)
                        _rebind_state_aliases()
                        raise StateWriteError(str(exc))
        except StateWriteError:
            self._json(500, {"error": "state-write-failed", "hint": "状态写盘失败，本次修改已回滚，可重试"})
            return
        if fail_reason == "code-not-found":
            resp_code, resp_obj = 404, {"error": "code-not-found", "hint": "配对码不存在，请在插件里重新生成"}
        elif fail_reason == "code-used":
            resp_code, resp_obj = 409, {"error": "code-used", "hint": "配对码已被使用，请在插件里重新生成"}
        elif fail_reason == "code-expired":
            resp_code, resp_obj = 410, {"error": "code-expired", "hint": "二维码已过期，请在插件里重新生成"}
        elif fail_reason:
            resp_code, resp_obj = 403, {"error": "role-disabled", "hint": "该角色当前不可用"}
        else:
            board_name = str(os.environ.get("GP_BOARD_NAME") or socket.gethostname() or "dsh-board").strip()[:32]
            resp_obj = {
                "ok": True,
                "token": tok,
                "role": role,
                "board": board_name,
                "version": 4,
                "expires_in": ttl_sec,
                "device_id": device_id,
            }
        self._json(resp_code, resp_obj)

    def do_POST(self):
        u = urlparse(self.path)
        u = u._replace(path=(u.path.rstrip("/") or "/"))
        if not _origin_allowed(self):
            self._json(403, {"error": "origin not allowed", "hint": "跨站请求被拒；需要的话用 GP_BOARD_ORIGINS 显式放行"})
            return
        # CR-2828-03：非公开路由必须在读取/解析 JSON body 之前完成鉴权，
        # 恢复“先鉴权后读体”（未鉴权请求直接 401，不再先得到 415/400/413）。
        if u.path in public_routes:
            subj = None
        else:
            subj = _auth_subject(self.headers)
            if not subj:
                self._json(401, {"error": "unauthorized", "hint": "这个板子开了鉴权，读写请求都必须带 x-board-token 头"})
                return
        ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if ctype and ctype != "application/json":
            self._json(415, {"error": "unsupported media type", "hint": "写接口只接受 application/json"})
            return
        body = self._read_json()
        if getattr(self, "_body_too_large", False):
            # R-10（FIX-16）：超大 body → 413 + Connection: close，不读超限部分。
            self.send_response(413)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", "0")
            self.send_header("Connection", "close")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.close_connection = True
            return
        if getattr(self, "_invalid_content_length", False):
            self._json(400, {"error": "invalid-content-length", "hint": "Content-Length 必须是非负整数"})
            return
        if getattr(self, "_invalid_json_type", False):
            self._json(400, {"error": "invalid-json-body", "hint": "请求体必须是 JSON 对象"})
            return

        # 扫码配对分流：/api/pair 免 token；/api/pair/code 已并入 admin_routes，
        # 走统一的鉴权/角色/路由分发（v2.10.0 外审：不再游离在分类对账之外）。
        if u.path == "/api/pair":
            client_ip = self._client_ip()
            allowed, retry = _check_rate_windows([(f"pair:{client_ip}", PAIR_RATE_PER_MIN, 60.0)])
            if not allowed:
                self._json(
                    429,
                    {"error": "rate-limited", "hint": "配对请求过于频繁，请稍后重试"},
                    extra_headers={"Retry-After": str(retry)},
                )
                return
            raw_code = body.get("code")
            if raw_code is not None and not isinstance(raw_code, str):
                self._json(400, {"error": "invalid-code", "hint": "配对码格式不正确（需 6 位大写 Crockford Base32）"})
                return
            code = (raw_code or "").strip()
            if not _CROCKFORD_RE.fullmatch(code):
                self._json(400, {"error": "invalid-code", "hint": "配对码格式不正确（需 6 位大写 Crockford Base32）"})
                return
            # 预检配对码与锁外发响应均已在 _handle_pair 内完成（无锁回包 + 仅有效码才 deepcopy）。
            self._handle_pair(body, client_ip=client_ip, code=code)
            return

        if not _role_allows(subj, u.path, "POST"):
            self._json(403, {"error": "role-forbidden", "hint": f"角色 {subj.get('role') or 'unknown'} 无权调用 {u.path}"})
            return

        if subj.get("device_id") and "device_id" in body:
            body_dev = str(body.get("device_id") or "").strip()
            # SEC-01b（P3）：body 侧同样先编码；lone surrogate 等编码失败也要回 403 而不是断连。
            try:
                body_dev_b = body_dev.encode("utf-8")
            except UnicodeEncodeError:
                self._json(403, {"error": "invalid-device-id", "hint": "device_id 含不可编码字符"})
                return
            if body_dev and not hmac.compare_digest(body_dev_b, str(subj.get("device_id") or "").encode("utf-8")):
                self._json(403, {"error": "device-mismatch", "hint": "device_id 与当前令牌绑定设备不一致"})
                return

        # CR-2828-02：入口剥离客户端可控的内部字段。这两个字段只允许由服务端在
        # operator 分支回填；machine/admin 角色即使在 body 里伪造也不会生效。
        body.pop("__created_by_role", None)
        body.pop("__created_by_fp", None)

        role = subj.get("role") or ("machine" if subj.get("machine") else "admin")
        if role == "operator":
            tok_raw = _extract_token(self.headers)
            tok_fp = hashlib.sha256(tok_raw.encode("utf-8")).hexdigest()[:16]
            if u.path == "/api/create":
                raw_tid = body.get("task_id")
                if raw_tid is not None and not isinstance(raw_tid, str):
                    self._json(400, {"error": "invalid-task-id", "hint": "operator 建单 task_id 必须是 32 位 hex"})
                    return
                tid = (raw_tid or "").strip()
                if not _HEX32_RE.fullmatch(tid):
                    self._json(400, {"error": "invalid-task-id", "hint": "operator 建单 task_id 必须是 32 位 hex"})
                    return
                raw_mode = body.get("mode")
                if raw_mode is not None and not isinstance(raw_mode, str):
                    self._json(400, {"error": "invalid-mode", "hint": "mode 必须是字符串"})
                    return
                task_mode = (raw_mode or "").strip()
                if task_mode not in ("", "agent") or body.get("maint_ticket"):
                    self._json(403, {"error": "mode-forbidden", "hint": "operator 仅允许建 agent 任务，禁止 maint/exec/maint_ticket"})
                    return
                raw_goal = body.get("goal")
                if raw_goal is not None and not isinstance(raw_goal, str):
                    self._json(400, {"error": "invalid-goal", "hint": "goal 必须是字符串"})
                    return
                goal_raw = (raw_goal or "").strip()
                if not goal_raw:
                    self._json(400, {"error": "goal 必填"})
                    return
                if len(goal_raw) > 300:
                    self._json(400, {"error": "goal-too-long", "hint": "goal 最多 300 字符"})
                    return
                raw_title = body.get("title")
                if raw_title is not None and not isinstance(raw_title, str):
                    self._json(400, {"error": "invalid-title", "hint": "title 必须是字符串"})
                    return
                title_raw = (raw_title or "").strip()
                if len(title_raw) > 120:
                    self._json(400, {"error": "title-too-long", "hint": "title 最多 120 字符"})
                    return
                # CR-2828-04：machine 提供时必须符合身份名格式（为空保持兼容，见结果说明）。
                raw_machine = body.get("machine")
                if raw_machine is not None and not isinstance(raw_machine, str):
                    self._json(400, {"error": "invalid-machine", "hint": "machine 必须是字符串"})
                    return
                machine_raw = raw_machine.strip() if isinstance(raw_machine, str) else ""
                if machine_raw and not re.fullmatch(r"[A-Za-z0-9._:@-]{1,64}", machine_raw):
                    self._json(400, {"error": "invalid-machine",
                                     "hint": "machine 仅允许 [A-Za-z0-9._:@-]，1~64 字符"})
                    return
                allowed, retry = _check_rate_windows([
                    (f"op_create_min:{tok_fp}", OPERATOR_CREATE_PER_MIN, 60.0),
                    (f"op_create_hr:{tok_fp}", OPERATOR_CREATE_PER_HOUR, 3600.0),
                ])
                if not allowed:
                    self._json(429, {"error": "rate-limited", "hint": "建单过于频繁或本小时额度已满，请稍后重试"},
                               extra_headers={"Retry-After": str(retry)})
                    return
                # CR-2828-04：未终结任务上限的“查 + 插”统一收敛到 do_create 的
                # STATE_LOCK 临界区内，避免并发建单各自先查后插而突破软上限。
                body["__created_by_role"] = "operator"
                body["__created_by_fp"] = tok_fp
                body["mode"] = "agent"
            elif u.path == "/api/say":
                raw_tid = body.get("task_id")
                if raw_tid is not None and not isinstance(raw_tid, str):
                    self._json(400, {"error": "invalid-task-id", "hint": "task_id 必须是字符串"})
                    return
                tid = (raw_tid or "").strip()
                if not tid:
                    self._json(400, {"error": "task_id-required", "hint": "operator 发言必须带 task_id"})
                    return
                with STATE_LOCK:
                    cur_t = STATE["tasks"].get(tid)
                    if not cur_t:
                        self._json(404, {"error": "task-not-found", "task_id": tid})
                        return
                    # R-2829-01（2.9.0 复核）：归属按角色而不是设备令牌指纹。
                    # 配对令牌有 TTL、换手机/清存储都会重新扫码；若按设备指纹卡死，
                    # 旧任务会永久失去 operator 发言权（403 task-forbidden）。
                    # 同一块板子的 operator 设备视为同一操作员（配对码只能由 admin 签发，
                    # 设备之间的细分隔离不在配对模型内），tok_fp 仍用于限速与审计。
                    if cur_t.get("created_by_role") != "operator":
                        self._json(403, {"error": "task-forbidden",
                                         "hint": "operator 只能对 operator 创建的任务发言"})
                        return
                # P3-1：归属与存在校验通过后再消耗限流配额，避免 404/403 无效请求误耗正常发言额度。
                allowed, retry = _check_rate_windows([
                    (f"op_say_min:{tok_fp}", OPERATOR_SAY_PER_MIN, 60.0),
                    (f"op_say_hr:{tok_fp}", OPERATOR_SAY_PER_HOUR, 3600.0),
                ])
                if not allowed:
                    self._json(429, {"error": "rate-limited", "hint": "发言过于频繁或本小时额度已满，请稍后重试"},
                               extra_headers={"Retry-After": str(retry)})
                    return
                body["__created_by_role"] = "operator"
                body["__created_by_fp"] = tok_fp

        # v2.8.20（审查 SEC-2819-01）：建单是调度动作（Host/主控），机器绑定 token
        # 只用于执行本机任务；不把 /api/create 开放给机器 token，避免自派任务/刷队列。
        # v2.8.22（审查 SEC-2819-08）：take/untake 是 Host 调度器的派发权，
        # 不是 worker 的执行动作；机器绑定 token 不能抢占自动派发任务。
        # 分类集合见模块级 admin_routes / task_routes / member_routes / public_routes（I11）。
        machine_bound = _canon_machine(subj.get("machine", ""))
        bound_low = machine_bound.lower()
        if machine_bound:
            if u.path in admin_routes:
                self._json(403, {"error": "admin-only", "hint": "该操作需要 admin token（机器 token 只执行本机任务）"})
                return

            req_m = body.get("machine")
            if req_m:
                if _canon_machine(str(req_m)).lower() != bound_low:
                    self._json(403, {"error": "machine-forbidden", "hint": "token 未绑定该机器"})
                    return
            else:
                body["machine"] = machine_bound

            # v2.8.22（审查 SEC-2819-09）：任务归属校验必须要求「任务已明确指派给本机」。
            # 空 machine（未指派）不是"可以随便操作"，而是"谁都不能以机器身份操作"；
            # 缺省放行会让绑定 token 抢认/篡改公共排队单。
            if u.path in task_routes:
                raw_tid = body.get("task_id")
                if raw_tid is not None and not isinstance(raw_tid, str):
                    self._json(400, {"error": "invalid-task-id", "hint": "task_id 必须是字符串"})
                    return
                tid = (raw_tid or "").strip()
                if tid:
                    with STATE_LOCK:
                        cur_t = STATE["tasks"].get(tid)
                        if cur_t:
                            task_target = _canon_machine(cur_t.get("machine") or "").lower()
                            if not task_target or task_target != bound_low:
                                self._json(403, {"error": "machine-forbidden", "hint": "token 未绑定该任务的目标机器"})
                                return

        route = {
            "/api/claim": do_claim,
            "/api/beat": do_beat,
            "/api/release": do_release,
            "/api/say": do_say,
            "/api/seen": do_seen,
            "/api/seed": do_seed,
            "/api/create": do_create,
            "/api/caps": do_caps,
            "/api/metrics": do_metrics,
            "/api/mark": do_mark,
            "/api/attach": do_attach,
            "/api/take": do_take,
            "/api/untake": do_untake,
            "/api/alias": do_alias,
            "/api/forget-machine": do_forget_machine,
            "/api/prune": do_prune,
            "/api/revoke": do_revoke,
            "/api/pair/code": do_pair_code,
        }.get(u.path)
        if not route:
            self._json(404, {"error": "not found"})
            return
        # I11：每条 POST 路由都必须登记在分类清单（public/admin/task/member）里，
        # 否则失败关闭 —— 防止新增路由游离在鉴权分类与静态对账之外。
        if u.path not in _POST_ROUTE_CLASSES:
            print(f"[board_server] error: POST 路由未分类 {u.path}", file=sys.stderr)
            self._json(500, {"error": "internal-route-unclassified"})
            return
        try:
            body["__client"] = _resolve_client_ip(
                self.client_address[0],
                ", ".join(self.headers.get_all("X-Forwarded-For") or []),
            )
        except Exception:
            body["__client"] = "unknown"
        extra_headers = None
        try:
            res = route(body)
            if isinstance(res, tuple) and len(res) == 3:
                code, obj, extra_headers = res
            else:
                code, obj = res
        except StateWriteError:
            # R-06：写盘失败已回滚内存；对外只回错误码（不带本机路径）
            code, obj = 500, {"error": "state-write-failed", "hint": "状态写盘失败，本次修改已回滚，可重试"}
        except Exception as e:  # noqa: BLE001
            # v2.8.15（N-02）：500 不回显异常详情（可能含本机路径/输入片段），只给 ref；
            # 完整 traceback 写本机 stderr，运维按 ref 关联日志。
            ref = secrets.token_hex(4)
            print(f"[board_server] internal error ref={ref}", file=sys.stderr)
            traceback.print_exc(file=sys.stderr)
            code, obj = 500, {"error": "internal", "ref": ref}
        self._json(code, obj, extra_headers=extra_headers)


def lan_ips() -> list[str]:
    ips = set()
    # v2.8.0（FIX-13）：以前用 UDP connect 8.8.8.8 拿本机出口地址 —— 离线/被墙时会阻塞，
    # 而且给「纯内网板子」平添一次外部 UDP 发包。改为纯本地枚举（hostname + 各网卡地址），
    # 拿不到就不显示，不向外发任何包。
    try:
        ips.update(socket.gethostbyname_ex(socket.gethostname())[2])
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except Exception:
        pass
    return sorted(i for i in ips if not i.startswith("127.") and not i.startswith("0."))


def _pid_alive(pid: int) -> bool:
    """跨平台判断进程是否还活着。

    v3.2：Windows 上 os.kill(pid, 0) 会直接抛 OSError（并不像 POSIX 那样探测存活），
    之前据此误判成「僵尸锁」，导致第二个实例照样启动、两个进程同写一份 state.json。
    """
    if pid <= 0:
        return False
    if os.name == "nt":
        try:
            import ctypes

            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            STILL_ACTIVE = 259
            k32 = ctypes.windll.kernel32
            handle = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
            if not handle:
                return False
            try:
                code = ctypes.c_ulong()
                ok = k32.GetExitCodeProcess(handle, ctypes.byref(code))
                return bool(ok) and code.value == STILL_ACTIVE
            finally:
                k32.CloseHandle(handle)
        except Exception:
            return False
    try:
        os.kill(pid, 0)
        return True
    except Exception:
        return False


@contextmanager
def _lock_file_handle(path: str):
    """锁文件句柄的上下文包装：保证异常路径也关句柄（Windows 不关即泄漏）。"""
    fh = open(path, "r", encoding="utf-8")
    try:
        yield fh
    finally:
        fh.close()


def read_lock_info(path: str) -> tuple[str, int, int]:
    """读单实例锁：<hostname>|<pid>|<started_at> 或旧格式 <pid>。"""
    try:
        with _lock_file_handle(path) as fh:
            raw = (fh.read() or "").strip()
        if "|" in raw:
            parts = raw.split("|")
            host = (parts[0] or "").strip()
            pid = int(parts[1]) if len(parts) > 1 and parts[1].strip().isdigit() else 0
            started_at = int(parts[2]) if len(parts) > 2 and parts[2].strip().isdigit() else 0
            return host, pid, started_at
        return "", int(raw or "0"), 0
    except Exception:
        return "", 0, 0


def read_lock_pid(path: str) -> int:
    """读单实例锁里的 pid；文件缺失/内容不是数字都按 0 处理。"""
    return read_lock_info(path)[1]


class BoardServer(ThreadingHTTPServer):
    """单实例 HTTP 服务：Windows 上显式 SO_EXCLUSIVEADDRUSE，避免两个进程绑同一端口。"""

    daemon_threads = True
    # socketserver 在 Windows 默认开 SO_REUSEADDR（等价于允许重复 bind）；Windows 上关掉它，
    # 再补一个 SO_EXCLUSIVEADDRUSE，双保险。POSIX 上 SO_REUSEADDR（无 SO_REUSEPORT）只允许
    # 复绑 TIME_WAIT 套接字，内核仍会拒绝两个活跃进程同时监听同一地址/端口。
    allow_reuse_address = (os.name != "nt")

    max_concurrent = 32
    # 覆盖 socketserver 默认 backlog=5，为并发槽 32 与突发接入留余量
    request_queue_size = 64

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        try:
            n = int(os.environ.get("GP_BOARD_MAX_CONN") or self.max_concurrent)
        except Exception:
            n = self.max_concurrent
        self._slots = threading.BoundedSemaphore(max(1, n))  # v1.3.11（M2）：线程数上限

    def process_request(self, request, client_address):
        if not self._slots.acquire(False):
            try:
                request.sendall(b"HTTP/1.1 503 Busy\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            except Exception:
                pass
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._slots.release()

    def server_bind(self):
        try:
            if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        except OSError:
            pass
        super().server_bind()


def _is_loopback_bind(bind: str) -> bool:
    """v2.9.9（安全缓解）：判断 --bind 是否为回环地址（空串/localhost/127.0.0.1/::1）。"""
    b = (bind or "").strip().lower()
    if b in ("", "localhost", "127.0.0.1", "::1"):
        return True
    try:
        return ipaddress.ip_address(b).is_loopback
    except ValueError:
        return False


def main() -> int:
    global STATE_PATH
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8965)
    ap.add_argument("--bind", default="0.0.0.0")
    ap.add_argument("--state", default="")
    args = ap.parse_args()

    base = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    STATE_PATH = args.state or os.path.join(base, "_board", "state.json")
    os.makedirs(os.path.dirname(STATE_PATH), exist_ok=True)

    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

    # F-01：启动校验 token 合法性与冲突，任何错误均 exit 2 并输出详细错误到 stderr
    if _TOKEN_MAP_INIT_ERROR:
        print(f"[!] 拒绝启动：{_TOKEN_MAP_INIT_ERROR}", file=sys.stderr, flush=True)
        return 2
    route_cls_error = _validate_route_classification()
    if route_cls_error:
        print(f"[!] 拒绝启动：{route_cls_error}", file=sys.stderr, flush=True)
        return 2
    if not BOARD_TOKENS:
        print("[!] 拒绝启动：没有配置 GP_BOARD_TOKEN / GP_BOARD_TOKENS / GP_BOARD_TOKEN_MAP。", file=sys.stderr, flush=True)
        print("    请先设置 token（或从受保护的文件读入环境变量）再启动；裸板子会把读写接口全部敞开。",
              file=sys.stderr, flush=True)
        return 2

    # v3.1（安全复审 F1）：Windows 上 SO_REUSEADDR 允许两个进程同时 bind 同一端口，
    # 两边各持一份内存态互相覆盖。用 state 旁的锁文件做单实例保护。
    # 复核（v2.0.6，P2-14）：锁必须按状态文件的**规范化绝对路径** —— 一份状态只能有一个
    # 写入者。以前锁名带端口，同一份 state 换端口就能双开，各自维护内存快照、互相覆盖。
    # 同端口的第二实例继续由 socket 层（SO_EXCLUSIVEADDRUSE）拒绝。
    lock_path = "%s.lock" % os.path.realpath(STATE_PATH)
    my_host = (socket.gethostname() or "unknown").strip().replace("|", "_") or "unknown"
    allow_multihost = (os.environ.get("GP_BOARD_ALLOW_MULTIHOST") or "").strip() == "1"
    lock_fh = None
    for _ in (0, 1):
        try:
            lock_fh = open(lock_path, "x", encoding="utf-8")
            break
        except FileExistsError:
            lock_host, pid, _started_at = read_lock_info(lock_path)
            if lock_host and lock_host.lower() != my_host.lower():
                if not allow_multihost:
                    print(
                        f"[!] 锁文件属于 {lock_host}，板子服务只能单机运行；多机共享 state 会丢更新（锁文件 {lock_path}）。",
                        file=sys.stderr,
                        flush=True,
                    )
                    return 2
                print(
                    f"[warn] GP_BOARD_ALLOW_MULTIHOST=1：忽略来自 {lock_host} 的锁文件 {lock_path} 继续启动（多机共享 state 有丢更新风险）。",
                    file=sys.stderr,
                    flush=True,
                )
            else:
                alive = _pid_alive(pid)
                if alive:
                    print(f"[!] 已有板子在跑（pid={pid}，锁文件 {lock_path}）。", file=sys.stderr, flush=True)
                    print("    同一个 state.json 不能被两个进程同时写；先停掉那只再启动。", file=sys.stderr, flush=True)
                    return 1
            try:
                os.remove(lock_path)
            except Exception:
                pass
    if lock_fh is None:
        print(f"[!] 拿不到单实例锁 {lock_path}，拒绝启动。", file=sys.stderr, flush=True)
        return 1
    try:
        lock_fh.write(f"{my_host}|{os.getpid()}|{now()}")
        lock_fh.flush()
        lock_fh.close()
    except Exception:
        pass

    load_state()
    threading.Thread(target=_state_flusher, daemon=True).start()
    threading.Thread(target=reconcile_loop, daemon=True).start()
    try:
        httpd = BoardServer((args.bind, args.port), Handler)
    except OSError as e:
        print("[!] 绑定 %s:%d 失败：%s" % (args.bind, args.port, e), file=sys.stderr, flush=True)
        print("    端口已被占用（或无权绑定）。同一个端口只能有一个板子。", file=sys.stderr, flush=True)
        # v2.0.6 复审：bind 失败时把刚拿到的锁删掉，否则要靠 pid 复用/人工清理才能再启动。
        try:
            if lock_fh:
                lock_fh.close()
            os.remove(lock_path)
        except Exception:
            pass
        return 1
    httpd.daemon_threads = True
    print(f"作业板已启动，状态文件 {STATE_PATH}，鉴权 token {len(BOARD_TOKENS)} 枚", flush=True)
    if not _is_loopback_bind(args.bind):
        print(
            "  [WARN] 板子以明文 HTTP 监听 %s:%d：令牌（X-Board-Token / Bearer）以明文传输，"
            "任何同网段主机都能嗅探到；建议仅绑定回环（--bind 127.0.0.1）并前置 TLS 反向代理。"
            % (args.bind, args.port),
            file=sys.stderr,
            flush=True,
        )
    if _PAIRING_ENABLED:
        print(f"  app 设备配对已启用（每设备随机令牌，TTL={DEVICE_TOKEN_TTL_SEC}s，源：{_APP_DERIVE_SOURCE}）", flush=True)
    else:
        print("  app 角色未启用（未配置 admin token）", flush=True)
    if _LEGACY_APP_TOKENS_ACTIVE:
        print("  [warn] 已启用 deprecated 静态派生应用令牌（GP_BOARD_LEGACY_APP_TOKENS=1），建议迁移至每设备配对令牌后移除该开关", flush=True)
    if TRUSTED_PROXIES:
        print("  注意：已配置 GP_BOARD_TRUSTED_PROXIES，前置反代必须覆写（不得透传）客户端 X-Forwarded-For", flush=True)
    for ip in lan_ips():
        print(f"  http://{ip}:{args.port}/", flush=True)
    print("  Ctrl+C 结束", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("已停止", flush=True)
    finally:
        flush_state_if_dirty()
        try:
            os.remove(lock_path)
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
