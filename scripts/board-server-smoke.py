#!/usr/bin/env python3
"""board_server.py 契约 smoke（v1.3.10）。

覆盖两件只在真板子上才看得出来的事：
  F1  同一个端口、不同 --state 起第二个实例必须拒绝绑定（Windows 上 SO_REUSEADDR
      曾经允许两个进程同时 listen，两边各持一份内存态互相覆盖）。
  F3  机器名大小写不敏感：worker-1 认领的任务，worker-1 也能 beat / mark / release
      （以前 mark/release 裸比较，`worker-1` 永远 409，客户端再也更新不了自己的任务）。

用法：
    python scripts/board-server-smoke.py
    GP_BOARD_SERVER=/path/to/board_server.py python scripts/board-server-smoke.py

默认用仓库内的 tools/board_server.py（v1.4.0 起随包发布）；找不到时才跳过并以 0 退出。
"""
from __future__ import annotations

import html
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

_HERE = os.path.dirname(os.path.abspath(__file__))
_REPO_SERVER = os.path.join(os.path.dirname(_HERE), "tools", "board_server.py")
SERVER = os.environ.get("GP_BOARD_SERVER") or _REPO_SERVER
TOKEN = "smoke-" + os.urandom(8).hex()
FAILS: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(("PASS " if ok else "FAIL ") + name + (("  " + detail) if detail and not ok else ""))
    if not ok:
        FAILS.append(name)


def call(port: int, path: str, body: dict | None = None, host: str = "127.0.0.1",
         token: str | None = TOKEN) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        "http://%s:%d%s" % (host, port, path), data=data, method="POST" if data is not None else "GET"
    )
    if token:
        req.add_header("x-board-token", token)
    if data is not None:
        req.add_header("content-type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=4) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except Exception:
            return e.code, {}


def get_text(port: int, path: str) -> str:
    req = urllib.request.Request("http://127.0.0.1:%d%s" % (port, path))
    req.add_header("x-board-token", TOKEN)
    with urllib.request.urlopen(req, timeout=4) as resp:
        return resp.read().decode("utf-8", "replace")


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def lan_ip() -> str:
    """取本机对外 IPv4（连 UDP 不真正发包）；拿不到返回空串。"""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
        finally:
            s.close()
        return "" if ip.startswith("127.") else ip
    except Exception:
        return ""


def start(state: str, port: int, bind: str = "127.0.0.1", env_extra: dict | None = None) -> subprocess.Popen:
    env = dict(os.environ, GP_BOARD_TOKENS=TOKEN, PYTHONIOENCODING="utf-8")
    if env_extra:
        env.update(env_extra)
    return subprocess.Popen(
        [sys.executable, SERVER, "--bind", bind, "--port", str(port), "--state", state],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )


def wait_health(port: int, timeout: float = 12.0) -> bool:
    end = time.time() + timeout
    while time.time() < end:
        try:
            code, body = call(port, "/api/health")
            if code == 200 and body.get("ok"):
                return True
        except Exception:
            pass
        time.sleep(0.15)
    return False


def main() -> int:
    if not os.path.isfile(SERVER):
        print("SKIP 找不到板子脚本：%s" % SERVER)
        return 0

    tmp = tempfile.mkdtemp(prefix="board-smoke-")
    port = free_port()
    p1 = start(os.path.join(tmp, "a", "state.json"), port, bind="0.0.0.0")
    try:
        check("F1 第一实例启动并健康", wait_health(port), "port=%d" % port)

        tid = "smoke-" + os.urandom(4).hex()
        code, body = call(
            port, "/api/create", {"task_id": tid, "title": "smoke", "goal": "echo hi", "machine": "worker-1"}
        )
        check("建单成功", code == 200 and bool(tid), "%s %s" % (code, body))

        # F-04：按既定脱敏契约拆分验证：
        # 1) 非 goal 字段（title/workspace/note/progress/artifact/caps/metrics）中的 40-hex 与密钥形态全部脱敏；
        # 2) 非 maint 的 goal 保留通用 40-hex（git SHA），但字面配置 TOKEN 与密钥形态在 goal 中仍必须脱敏。
        fake_token = "0123456789abcdef0123456789abcdef01234567"
        goal_git_sha = "abcdef0123456789abcdef0123456789abcdef01"
        red_tid = "redact-" + os.urandom(3).hex()
        c_red, b_red = call(port, "/api/create", {
            "task_id": red_tid, "title": "title " + fake_token + " current=" + TOKEN,
            "goal": "inspect commit " + goal_git_sha + " token=" + TOKEN,
            "workspace": "workspace " + fake_token, "note": "privateKey: MC4CAQAwBQYDK2Vw" + "A" * 48,
            "machine": "worker-1", "dispatch": "auto"
        })
        call(port, "/api/claim", {"task_id": red_tid, "machine": "worker-1", "holder": "smoke-redact"})
        call(port, "/api/beat", {"task_id": red_tid, "machine": "worker-1", "holder": "smoke-redact", "progress": "progress " + fake_token})
        call(port, "/api/release", {"task_id": red_tid, "machine": "worker-1", "holder": "smoke-redact", "status": "done", "artifact": "artifact " + fake_token})
        call(port, "/api/caps", {"machine": "worker-1", "caps": {"sensitive": fake_token}})
        call(port, "/api/metrics", {"machine": "worker-1", "live": {"sensitive": fake_token}})
        call(port, "/api/seed", {"tasks": [{"task_id": "seed-redact", "goal": "seed sha=" + goal_git_sha + " current=" + TOKEN + " privateKey: MC4CAQAwBQYDK2Vw" + "B" * 48}]})
        state_path = os.path.join(tmp, "a", "state.json")
        with open(state_path, "r", encoding="utf-8") as fh:
            persisted = json.load(fh)
        persisted_text = json.dumps(persisted, ensure_ascii=False)
        _, red_board = call(port, "/api/board")
        board_text = json.dumps(red_board, ensure_ascii=False)
        try:
            html_text = get_text(port, "/")
        except Exception as exc:
            html_text = str(exc)
        html_decoded = html.unescape(html_text)
        check("F-04 title/progress/artifact 写入与 GET / 脱敏",
              c_red == 200 and fake_token not in persisted_text and TOKEN not in persisted_text
              and "MC4CAQAwBQYDK2Vw" not in persisted_text and "<redacted>" in persisted_text
              and fake_token not in board_text and TOKEN not in board_text and "MC4CAQAwBQYDK2Vw" not in board_text
              and fake_token not in html_text and TOKEN not in html_text and "<redacted>" in html_decoded,
              "state/board/html=%s/%s/%s" % (fake_token in persisted_text, fake_token in board_text, fake_token in html_text))
        check("F-04 非 maint goal 保留 40-hex git SHA 且配置 TOKEN/密钥仍脱敏",
              goal_git_sha in persisted_text and goal_git_sha in board_text
              and TOKEN not in persisted_text and TOKEN not in board_text
              and "MC4CAQAwBQYDK2Vw" not in persisted_text and "MC4CAQAwBQYDK2Vw" not in board_text,
              "sha_state/sha_board/tok=%s/%s/%s" % (goal_git_sha in persisted_text, goal_git_sha in board_text, TOKEN in persisted_text))

        # take 回执不得把维护 bearer ticket 带给调度器。
        ticket_id = "ticket-" + os.urandom(3).hex()
        call(port, "/api/create", {"task_id": ticket_id, "goal": "payload", "mode": "maint",
                                     "dispatch": "auto", "maint_ticket": "TicketValue012345"})
        c_take, b_take = call(port, "/api/take", {"task_id": ticket_id, "machine": "host", "holder": "smoke-taker"})
        check("F-04 take 响应剥除 maint_ticket",
              c_take == 200 and "maint_ticket" not in ((b_take.get("task") or {})), "%s" % b_take)

        code, body = call(port, "/api/claim", {"task_id": tid, "machine": "worker-1", "minutes": 5})
        check("F3 用 worker-1 认领", code == 200, "%s %s" % (code, body))

        code, body = call(port, "/api/beat", {"task_id": tid, "machine": "worker-1", "minutes": 5})
        check("F3 worker-1 心跳不再 409", code == 200, "%s %s" % (code, body))

        code, body = call(port, "/api/mark", {"task_id": tid, "machine": "worker-1", "note": "case-insensitive"})
        check("F3 worker-1 可以改写自己的任务", code == 200, "%s %s" % (code, body))

        code, body = call(port, "/api/mark", {"task_id": tid, "machine": "worker-2", "note": "not yours"})
        check("F3 别的机器仍然 409", code == 409, "%s %s" % (code, body))

        code, body = call(port, "/api/release", {"task_id": tid, "machine": "worker-1", "status": "done"})
        check("F3 worker-1 可以交付", code == 200, "%s %s" % (code, body))
        # v2.5.8 结果契约：mark 可带 result（ok/expected/actual/reasons），快照要原样带回
        code, body = call(port, "/api/mark", {"task_id": tid, "machine": "worker-1", "status": "done",
                                            "result": {"ok": False, "expected": 30, "actual": 1,
                                                       "reasons": ["only one case ran"]}})
        ok_result = code == 200
        _, board = call(port, "/api/board")
        tr = ((board or {}).get("tasks") or {}).get(tid) or {}
        r = tr.get("result") or {}
        check("F3b result 落库（ok/expected/actual/reasons）",
              ok_result and r.get("ok") is False and r.get("expected") == 30 and r.get("actual") == 1
              and r.get("reasons") == ["only one case ran"], "%s %s" % (code, r))
        # v2.6.9 R4：终态不能通过 mark/release 复活成非终态；回队列要另开任务走 running→queued。
        code, body = call(port, "/api/mark", {"task_id": tid, "machine": "worker-1", "status": "queued"})
        _, board = call(port, "/api/board")
        tr = ((board or {}).get("tasks") or {}).get(tid) or {}
        check("F3c 终态不能回 queued（409）", code == 409, "%s %s" % (code, body))
        code, body = call(port, "/api/release", {"task_id": tid, "machine": "worker-1", "status": "failed"})
        check("F3c 终态不能改成别的终态（409）", code == 409, "%s %s" % (code, body))
        code, body = call(port, "/api/release", {"task_id": tid, "machine": "worker-1", "status": "done"})
        check("F3c 终态同状态归档 200", code == 200, "%s %s" % (code, body))
        # v2.6.9 N1：面板清理需要任意终态 → superseded
        for st in ("failed", "blocked"):
            call(port, "/api/create", {"task_id": "f3c-" + st, "goal": "清理", "machine": "worker-1", "dispatch": "auto"})
            call(port, "/api/claim", {"task_id": "f3c-" + st, "machine": "worker-1", "holder": "inst-" + st})
            call(port, "/api/mark", {"task_id": "f3c-" + st, "machine": "worker-1", "holder": "inst-" + st, "status": st})
            code, body = call(port, "/api/release", {"task_id": "f3c-" + st, "machine": "worker-1", "status": "superseded", "note": "GUI 清理"})
            check("F3c %s→superseded 200" % st, code == 200, "%s %s" % (code, body))
        call(port, "/api/create", {"task_id": "f3e", "goal": "回队列清 result", "machine": "worker-1", "dispatch": "auto"})
        call(port, "/api/claim", {"task_id": "f3e", "machine": "worker-1", "holder": "inst-f3"})
        call(port, "/api/mark", {"task_id": "f3e", "machine": "worker-1", "holder": "inst-f3", "status": "running",
                                 "result": {"ok": False, "expected": 5, "actual": 1}})
        code, body = call(port, "/api/mark", {"task_id": "f3e", "machine": "worker-1", "holder": "inst-f3", "status": "queued"})
        _, board = call(port, "/api/board")
        tr = ((board or {}).get("tasks") or {}).get("f3e") or {}
        check("F3c 非终态回队列清掉旧 result", code == 200 and "result" not in tr, "%s %s" % (code, tr.get("result")))
        call(port, "/api/mark", {"task_id": tid, "machine": "worker-1", "status": "done",
                                 "result": {"ok": False, "expected": 3, "actual": 1}})
        call(port, "/api/mark", {"task_id": tid, "machine": "worker-1", "result": {"ok": "yes"}})
        _, board = call(port, "/api/board")
        tr = ((board or {}).get("tasks") or {}).get(tid) or {}
        rr = tr.get("result") or {}
        check("F3d 非法 result 不抹掉旧结论", rr.get("ok") is False and rr.get("expected") == 3, "%s" % rr)

        # M1（v1.3.11）：非回环客户端改状态必须带 machine/holder，不能靠省略字段绕过
        lan = lan_ip()
        if lan:
            try:
                code, body = call(port, "/api/health", token=None, host=lan)
            except Exception as exc:  # 防火墙/网卡限制：本机非回环地址不可达
                print("SKIP 局域网地址 %s 不可达（%s），跳过 L1/M1" % (lan, exc))
                lan = ""
        if lan:
            check("L1 无 token 的 health 只有 ok", code == 200 and set(body.keys()) == {"ok"},
                  "%s %s" % (code, body))
            tid2 = "m1-" + os.urandom(4).hex()
            call(port, "/api/create", {"task_id": tid2, "title": "m1", "goal": "echo hi", "machine": "worker-1"})
            call(port, "/api/claim", {"task_id": tid2, "machine": "worker-1", "minutes": 5})
            code, body = call(port, "/api/mark", {"task_id": tid2, "note": "no identity"}, host=lan)
            check("M1 局域网匿名 mark 被拒（400）", code == 400 and body.get("error") == "identity-required",
                  "%s %s" % (code, body))
            code, body = call(port, "/api/mark",
                              {"task_id": tid2, "machine": "worker-1", "note": "with identity"}, host=lan)
            check("M1 带 machine 的 mark 仍然放行", code == 200, "%s %s" % (code, body))
            code, body = call(port, "/api/release", {"task_id": tid2, "status": "done"}, host=lan)
            check("M1 局域网匿名 release 被拒（400）", code == 400 and body.get("error") == "identity-required",
                  "%s %s" % (code, body))
            code, body = call(port, "/api/release", {"task_id": tid2, "machine": "worker-1", "status": "done"}, host=lan)
            check("M1 带 machine 的 release 放行", code == 200, "%s %s" % (code, body))
        else:
            print("SKIP 找不到非回环 IPv4，跳过 M1 局域网用例")

        # R21 的板子侧语义（v1.5.3）：同机不同实例（holder 不同）再 take 必须 409，
        # 否则同一条任务会被两个 DSH 进程各派一遍。
        tid3 = "hold-" + os.urandom(4).hex()
        call(port, "/api/create", {"task_id": tid3, "title": "holder", "goal": "echo hi",
                                   "dispatch": "auto", "machine": "worker-1"})
        code, body = call(port, "/api/take",
                          {"task_id": tid3, "machine": "worker-1", "holder": "inst-a", "minutes": 5})
        check("同机实例 A 认领成功", code == 200, "%s %s" % (code, body))
        code, body = call(port, "/api/take",
                          {"task_id": tid3, "machine": "worker-1", "holder": "inst-b", "minutes": 5})
        check("同机实例 B 被 holder 挡住（409）", code == 409 and "另一个实例" in str(body.get("error", "")),
              "%s %s" % (code, body))
        code, body = call(port, "/api/release",
                          {"task_id": tid3, "machine": "worker-1", "holder": "inst-a", "status": "done"})
        check("实例 A 可以交付", code == 200, "%s %s" % (code, body))

        # L2（v1.3.11）：caps / metrics / seed 都有大小上限
        big = "x" * (9 * 1024)
        code, body = call(port, "/api/caps", {"machine": "worker-1", "caps": {"blob": big}})
        check("L2 超大 caps 被拒（413）", code == 413, "%s %s" % (code, body))
        code, body = call(port, "/api/metrics", {"machine": "worker-1", "live": {"blob": "y" * (5 * 1024)}})
        check("L2 超大 metrics 被拒（413）", code == 413, "%s %s" % (code, body))
        code, body = call(port, "/api/seed", {"tasks": [{"taskId": "z%d" % i, "goal": "g"} for i in range(250)]})
        check("L2 超量 seed 被拒（413）", code == 413, "%s %s" % (code, body))

        # F1：同端口、不同 state 的第二实例必须拒绝绑定
        p2 = start(os.path.join(tmp, "b", "state.json"), port)
        try:
            rc = p2.wait(timeout=8)
        except subprocess.TimeoutExpired:
            rc = None
        err = (p2.stderr.read() or b"").decode("utf-8", "replace") if p2.stderr else ""
        if rc is None:
            p2.kill()
        check("F1 第二实例拒绝启动", rc not in (0, None), "rc=%s" % rc)
        check("F1 失败原因写清了", "绑定" in err or "占用" in err, err.strip()[:160])

        # P2-14（v2.0.6）：同一份 state、换一个端口，也必须只有一个写入者
        p3 = start(os.path.join(tmp, "a", "state.json"), free_port())
        try:
            rc3 = p3.wait(timeout=8)
        except subprocess.TimeoutExpired:
            rc3 = None
        err3 = (p3.stderr.read() or b"").decode("utf-8", "replace") if p3.stderr else ""
        if rc3 is None:
            p3.kill()
        check("P2-14 同 state 不同端口拒绝启动", rc3 not in (0, None), "rc=%s" % rc3)
        check("P2-14 说明了是同一份 state", "已有板子在跑" in err3, err3.strip()[:160])

        # P2-15（v2.0.6）：create 与 claim 都要吃总数上限，不能只卡 seed
        p4_port = free_port()
        p4 = start(os.path.join(tmp, "c", "state.json"), p4_port, env_extra={"GP_BOARD_MAX_TASKS": "2"})
        try:
            check("P2-15 限额实例启动", wait_health(p4_port))
            c1, _ = call(p4_port, "/api/create", {"task_id": "cap-1", "goal": "g1"})
            c2, _ = call(p4_port, "/api/create", {"task_id": "cap-2", "goal": "g2"})
            c3, b3 = call(p4_port, "/api/create", {"task_id": "cap-3", "goal": "g3"})
            check("P2-15 前两条可以建", c1 == 200 and c2 == 200, "%s %s" % (c1, c2))
            check("P2-15 第三条 create 被拒（413）", c3 == 413, "%s %s" % (c3, b3))
            c4, b4 = call(p4_port, "/api/claim", {"task_id": "cap-4", "machine": "worker-1"})
            check("R-12 未知任务 claim 返回 404（不再自动建单）", c4 == 404 and b4.get("error") == "task-not-found", "%s %s" % (c4, b4))
        finally:
            p4.terminate()
            try:
                p4.wait(timeout=5)
            except Exception:
                p4.kill()

        # P2-16（v2.0.7）：终态任务不修剪时，MAX_TASKS 实际是"历史总量"上限，
        # 跑到 5000 之后新任务永远建不出来。这里预置 3 条 40 天前的 done，
        # 上限设 2 —— 容量检查前必须先 prune，否则 create 必 413。
        p5_port = free_port()
        p5_state = os.path.join(tmp, "d", "state.json")
        os.makedirs(os.path.dirname(p5_state), exist_ok=True)
        old_ts = time.time() - 40 * 24 * 3600
        with open(p5_state, "w", encoding="utf-8") as fh:
            json.dump({
                "updated": int(time.time()),
                "tasks": {
                    "old-1": {"status": "done", "updated_at": old_ts},
                    "old-2": {"status": "failed", "updated_at": old_ts},
                    "old-3": {"status": "superseded", "updated_at": old_ts},
                },
                "machines": {},
                "events": [],
            }, fh)
        p5 = start(p5_state, p5_port, env_extra={"GP_BOARD_MAX_TASKS": "2"})
        try:
            check("P2-16 修剪实例启动", wait_health(p5_port))
            c5, b5 = call(p5_port, "/api/create", {"task_id": "fresh-1", "goal": "g"})
            check("P2-16 过期终态被清后仍可建单", c5 == 200, "%s %s" % (c5, b5))
            gb, board = call(p5_port, "/api/board")
            tasks = (board or {}).get("tasks") or {}
            left = [k for k in ("old-1", "old-2", "old-3") if k in tasks]
            check("P2-16 40 天前的终态已清掉", not left, "left=%s" % left)
        finally:
            p5.terminate()
            try:
                p5.wait(timeout=5)
            except Exception:
                p5.kill()
        # B1（v2.1.0 复审）：显示名只当查找键，attach 落库必须是身份；未知显示名 400；alias 全局唯一
        p6_port = free_port()
        p6_state = os.path.join(tmp, "e", "state.json")
        os.makedirs(os.path.dirname(p6_state), exist_ok=True)
        p6 = start(p6_state, p6_port)
        try:
            check("B1 实例启动", wait_health(p6_port))
            c6, b6 = call(p6_port, "/api/caps", {"machine": "worker-1", "caps": {"os": "windows", "alias": "worker-1 工作机"}})
            check("B1 上报显示名", c6 == 200, "%s %s" % (c6, b6))
            c6, b6 = call(p6_port, "/api/caps", {"machine": "worker-2", "caps": {"alias": "worker-1 工作机"}})
            check("B1 caps 撞名只丢 alias（200）", c6 == 200, "%s %s" % (c6, b6))
            c6, b6 = call(p6_port, "/api/create", {"task_id": "b1-1", "goal": "g", "machine": "worker-1"})
            check("B1 建单", c6 == 200, "%s %s" % (c6, b6))
            c6, b6 = call(p6_port, "/api/attach", {"task_id": "b1-1", "remote_id": "ui-b1", "machine": "worker-1 工作机"})
            check("B1 attach 显示名折回身份", c6 == 200, "%s %s" % (c6, b6))
            _, board6 = call(p6_port, "/api/board")
            t6 = ((board6 or {}).get("tasks") or {}).get("b1-1") or {}
            check("B1 任务 machine 是身份", t6.get("machine") == "worker-1", repr(t6.get("machine")))
            mach6 = (board6 or {}).get("machines") or {}
            check("B1 没有 ghost 机器", "worker-1 工作机" not in mach6, ",".join(mach6.keys()))
            c6, b6 = call(p6_port, "/api/create", {"task_id": "b1-2", "goal": "g", "machine": "worker-1"})
            check("B1 第二单", c6 == 200, "%s %s" % (c6, b6))
            c6, b6 = call(p6_port, "/api/attach", {"task_id": "b1-2", "remote_id": "ui-b1b", "machine": "worker-1 工作机二"})
            check("B1 未知显示名 attach 被拒（400）", c6 == 400, "%s %s" % (c6, b6))
            c6, b6 = call(p6_port, "/api/caps", {"machine": "worker-2", "caps": {"alias": "worker-2 机"}})
            check("A1 第二台机器上报显示名", c6 == 200, "%s %s" % (c6, b6))
            c6, b6 = call(p6_port, "/api/alias", {"machine": "worker-1", "alias": "worker-1 新名字"})
            check("A1 看板改显示名（200）", c6 == 200 and b6.get("alias") == "worker-1 新名字", "%s %s" % (c6, b6))
            _, board6 = call(p6_port, "/api/board")
            check("A1 快照出现新显示名", ((board6 or {}).get("machines") or {}).get("worker-1", {}).get("caps", {}).get("alias") == "worker-1 新名字", "")
            # A1b：机器自己的 caps 上报（空 alias）不能把看板侧改的名字洗掉
            c6, b6 = call(p6_port, "/api/caps", {"machine": "worker-1", "caps": {"os": "windows"}})
            board6 = call(p6_port, "/api/board", token=TOKEN)[1]
            got = ((board6.get("machines") or {}).get("worker-1", {}).get("caps", {}).get("alias") or "")
            check("A1b caps 不覆盖看板改名", c6 == 200 and got == "worker-1 新名字", "%s %r" % (c6, got))
            # A1c：改名不算心跳（离线机器不会因为改名变在线）——用 force:"false" 字符串验证严格布尔
            c6, b6 = call(p6_port, "/api/forget-machine", {"machine": "worker-1", "force": "false"})
            check("A1c force 字符串不生效（409）", c6 == 409, "%s %s" % (c6, b6))
            c6, b6 = call(p6_port, "/api/alias", {"machine": "worker-2", "alias": "worker-1 新名字"})
            check("A1 改显示名撞名被拒（409）", c6 == 409, "%s %s" % (c6, b6))
            c6, b6 = call(p6_port, "/api/forget-machine", {"machine": "worker-2"})
            check("A2 在线机器移除需 force（409）", c6 == 409, "%s %s" % (c6, b6))
            c6, b6 = call(p6_port, "/api/forget-machine", {"machine": "worker-2", "force": True})
            check("A2 force 移除在线机器（200）", c6 == 200, "%s %s" % (c6, b6))
            _, board6 = call(p6_port, "/api/board")
            check("A2 快照里已没有 worker-2", "worker-2" not in ((board6 or {}).get("machines") or {}), ",".join(((board6 or {}).get("machines") or {}).keys()))
            # A3：say 不带 machine 时不能凭空造一台 "?" 幻影机器
            c6, b6 = call(p6_port, "/api/say", {"text": "hello"})
            _, board7 = call(p6_port, "/api/board")
            check("A3 say 不带机器不造 ? 幻影机", c6 == 200 and "?" not in ((board7 or {}).get("machines") or {}),
                  "%s %s" % (c6, ",".join(((board7 or {}).get("machines") or {}).keys())))

            # v2.6.6（外部审查）：中文显示名不能被 _alias_key 全部剥成空串而互相冲突
            call(p6_port, "/api/caps", {"machine": "worker-2", "caps": {"os": "windows"}})
            c6, b6 = call(p6_port, "/api/alias", {"machine": "worker-1", "alias": "主机甲"})
            c7, b7 = call(p6_port, "/api/alias", {"machine": "worker-2", "alias": "主机乙"})
            check("V266 中文显示名可共存", c6 == 200 and c7 == 200, "%s %s / %s %s" % (c6, b6, c7, b7))
            _, board_cjk = call(p6_port, "/api/board")
            gm = ((board_cjk or {}).get("machines") or {})
            check("V266 两个中文别名都落库",
                  (gm.get("worker-1", {}).get("caps", {}).get("alias") == "主机甲")
                  and (gm.get("worker-2", {}).get("caps", {}).get("alias") == "主机乙"),
                  "%s" % (gm.get("worker-1", {}).get("caps", {}),))

            # v2.6.6：claim 落 holder，同机第二个实例不能再认领/回写
            _, _ = call(p6_port, "/api/create", {"task_id": "v266-h1", "machine": "worker-1", "mode": "exec",
                                                 "dispatch": "auto", "goal": "holder test"})
            c6, b6 = call(p6_port, "/api/claim", {"task_id": "v266-h1", "machine": "worker-1", "holder": "inst-A"})
            check("V266 claim 带 holder 成功", c6 == 200, "%s %s" % (c6, b6))
            _, board_h = call(p6_port, "/api/board")
            check("V266 快照落 holder",
                  ((board_h or {}).get("tasks") or {}).get("v266-h1", {}).get("holder") == "inst-A", "")
            c7, b7 = call(p6_port, "/api/claim", {"task_id": "v266-h1", "machine": "worker-1", "holder": "inst-B"})
            check("V266 同机另一实例 claim 409", c7 == 409, "%s %s" % (c7, b7))
            # v2.6.6 复审：省略 holder 不能接管在跑任务（fail-closed）
            c7, b7 = call(p6_port, "/api/claim", {"task_id": "v266-h1", "machine": "worker-1"})
            check("V266 省略 holder claim 409", c7 == 409, "%s %s" % (c7, b7))
            c7, b7 = call(p6_port, "/api/claim", {"task_id": "v266-h1", "machine": "worker-2", "holder": "inst-C"})
            check("V266 跨机 claim 409", c7 == 409, "%s %s" % (c7, b7))
            # v2.6.9 / OpenPangu VULN-002：旧实例不带 holder claim 后，新实例同机 claim 必须 409
            c6, b6 = call(p6_port, "/api/create", {"task_id": "v266-old", "goal": "old+new", "dispatch": "auto"})
            c6, b6 = call(p6_port, "/api/claim", {"task_id": "v266-old", "machine": "worker-1"})
            check("V266b 旧客户端无 holder claim 200", c6 == 200, "%s %s" % (c6, b6))
            c7, b7 = call(p6_port, "/api/claim", {"task_id": "v266-old", "machine": "worker-1", "holder": "inst-new"})
            check("V266b 新实例接旧占位 409", c7 == 409, "%s %s" % (c7, b7))

            c7, b7 = call(p6_port, "/api/mark", {"task_id": "v266-h1", "machine": "worker-1", "holder": "inst-B", "status": "done"})
            check("V266 同机另一实例 mark 409", c7 == 409, "%s %s" % (c7, b7))

            # v2.6.11（P0-1）：mark 进入终态必须清掉 holder/lease_until
            c8, _ = call(p6_port, "/api/create", {"task_id": "v2611-clean", "goal": "cleanup", "dispatch": "auto"})
            c8, _ = call(p6_port, "/api/claim", {"task_id": "v2611-clean", "machine": "worker-1", "holder": "inst-clean"})
            c8, _ = call(p6_port, "/api/mark", {"task_id": "v2611-clean", "machine": "worker-1", "holder": "inst-clean", "status": "done"})
            _, board_c = call(p6_port, "/api/board")
            t_clean = (((board_c or {}).get("tasks") or {}).get("v2611-clean") or {})
            check("V2611 终态 mark 清 holder/lease", c8 == 200 and not t_clean.get("holder") and not t_clean.get("lease_until"),
                  "%s holder=%r lease=%r" % (c8, t_clean.get("holder"), t_clean.get("lease_until")))

            # v2.6.11（sec-v2611 P3-C）：终态任务不再接受 beat
            c9, _ = call(p6_port, "/api/create", {"task_id": "v2611-beat", "goal": "beat-guard", "dispatch": "auto"})
            c9, _ = call(p6_port, "/api/claim", {"task_id": "v2611-beat", "machine": "worker-1", "holder": "inst-beat"})
            c9, _ = call(p6_port, "/api/mark", {"task_id": "v2611-beat", "machine": "worker-1", "holder": "inst-beat", "status": "done"})
            c9, b9 = call(p6_port, "/api/beat", {"task_id": "v2611-beat", "machine": "worker-1", "holder": "inst-beat"})
            check("V2611 终态 beat 409", c9 == 409, "%s %s" % (c9, b9))

            # v2.6.11（sec-v2611 P3-A）：seed 批次 created_at 递增，保留导入顺序
            c9, _ = call(p6_port, "/api/seed", {"tasks": [{"task_id": "seed-a", "goal": "a"}, {"task_id": "seed-b", "goal": "b"}]})
            _, board_s = call(p6_port, "/api/board")
            ts = ((board_s or {}).get("tasks") or {})
            ta = (ts.get("seed-a") or {}).get("created_at") or 0
            tb = (ts.get("seed-b") or {}).get("created_at") or 0
            check("V2611 seed created_at 递增", c9 == 200 and ta > 0 and tb > ta, "%s a=%s b=%s" % (c9, ta, tb))

            # v2.6.6：空 machine 的 release 不能造出 "" 幽灵机器
            c6, b6 = call(p6_port, "/api/release", {"task_id": "v266-h1", "status": "failed"})
            _, board_e = call(p6_port, "/api/board")
            check("V266 空 machine release 不造幽灵机", "" not in ((board_e or {}).get("machines") or {}),
                  "%s %s" % (c6, ",".join(((board_e or {}).get("machines") or {}).keys())))

            # v2.8.28：扫码配对契约 smoke（pair 成功 / 重放 409 / 限速 429 / operator 建单与越权 403）
            pc_code, pc_body = call(p6_port, "/api/pair/code", {"role": "operator"})
            pair_code = (pc_body or {}).get("code") or ""
            check("QR 生成配对码成功", pc_code == 200 and len(pair_code) == 6, "%s %s" % (pc_code, pc_body))

            pr_code, pr_body = call(p6_port, "/api/pair", {"code": pair_code, "client": {"name": "SmokeApp", "platform": "harmonyos", "ver": "1.0.0"}}, token=None)
            op_tok = (pr_body or {}).get("token") or ""
            check("QR 兑换 operator token 成功", pr_code == 200 and bool(op_tok) and pr_body.get("role") == "operator" and pr_body.get("version") == 4 and int(pr_body.get("expires_in") or 0) > 0 and bool(pr_body.get("device_id")), "%s %s" % (pr_code, pr_body))

            rep_code, rep_body = call(p6_port, "/api/pair", {"code": pair_code}, token=None)
            check("QR 同码重放 409", rep_code == 409 and (rep_body or {}).get("error") == "code-used", "%s %s" % (rep_code, rep_body))

            op_tid = os.urandom(16).hex()
            oc_code, oc_body = call(p6_port, "/api/create", {"task_id": op_tid, "goal": "smoke pair create", "mode": "agent", "dispatch": "auto"}, token=op_tok)
            check("QR operator 建单成功", oc_code == 200, "%s %s" % (oc_code, oc_body))

            empty_tid = os.urandom(16).hex()
            em_code, em_body = call(p6_port, "/api/create", {
                "task_id": empty_tid,
                "goal": "{\"scriptPath\":\"C:\\\\Windows\\\\Temp\\\\pwn.ps1\"}",
                "mode": "",
                "dispatch": "auto",
                "note": "injected",
            }, token=op_tok)
            _, em_board = call(p6_port, "/api/board")
            em_task = ((em_board or {}).get("tasks") or {}).get(empty_tid) or {}
            check("SEC-2828-01 operator 空 mode 归一为 agent",
                  em_code == 200 and em_task.get("mode") == "agent" and em_task.get("note") == "",
                  "%s %s" % (em_code, em_task))

            forbid_ok = True
            forbid_detail = ""
            for fp, fb in (
                ("/api/take", {"task_id": op_tid, "machine": "host"}),
                ("/api/mark", {"task_id": op_tid, "status": "done"}),
                ("/api/alias", {"machine": "worker-1", "alias": "hack"}),
                ("/api/prune", {}),
            ):
                fc, fbody = call(p6_port, fp, fb, token=op_tok)
                if fc != 403:
                    forbid_ok = False
                    forbid_detail = "%s -> %s %s" % (fp, fc, fbody)
                    break
            check("QR operator take/mark/alias/prune 403", forbid_ok, forbid_detail)

            rl_hit = False
            for _ in range(5):
                rc, _ = call(p6_port, "/api/pair", {"code": "ZZZZZZ"}, token=None)
                if rc == 429:
                    rl_hit = True
                    break
            check("QR /api/pair 同源第 6 次限速 429", rl_hit, "")
        finally:
            p6.terminate()
            try:
                p6.wait(timeout=5)
            except Exception:
                p6.kill()

        # v2.8.28：短 TTL 配对码过期 410
        p7_port = free_port()
        p7_state = os.path.join(tmp, "f", "state.json")
        os.makedirs(os.path.dirname(p7_state), exist_ok=True)
        p7 = start(p7_state, p7_port, env_extra={"GP_BOARD_PAIR_TTL_SEC": "1"})
        try:
            check("QR TTL 实例启动", wait_health(p7_port))
            c7, b7 = call(p7_port, "/api/pair/code", {"role": "operator"})
            code7 = (b7 or {}).get("code") or ""
            time.sleep(1.25)
            e7, eb7 = call(p7_port, "/api/pair", {"code": code7}, token=None)
            check("QR 配对码过期返回 410", c7 == 200 and e7 == 410 and (eb7 or {}).get("error") == "code-expired", "%s %s" % (e7, eb7))
        finally:
            p7.terminate()
            try:
                p7.wait(timeout=5)
            except Exception:
                p7.kill()

    finally:
        for proc in (p1,):
            try:
                proc.terminate()
                proc.wait(timeout=5)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    print("\n%d 项失败" % len(FAILS) if FAILS else "\n全部通过")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
