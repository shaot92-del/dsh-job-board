// Windows 的动态 TCP 端口范围可以低到 1024–15000（`netsh int ipv4 show dynamicport tcp`），
// 所以 `listen(0)` 偶尔会拿到 WHATWG Fetch 规范里的「bad port」——不只是 6000/6566/
// 6665–6669/6697/10080，还包括 1719、1720、1723、2049、3659、4045、4190、5060、5061、
// 6679 等。一旦拿到，undici 的 fetch 会直接抛 `TypeError: fetch failed`（cause: bad port），
// 看起来像被测逻辑坏了，其实是端口选择问题。
// 测试里统一用 listenSafe / freeSafePort，避免这类假红。
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// WHATWG Fetch「bad port」完整表（与 undici 的 badPorts 一致）。
const FETCH_BAD_PORTS = [
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540,
  548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049,
  3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679,
  6697, 10080,
];
const BLOCKED = new Set(FETCH_BAD_PORTS);

export function isBlockedPort(port) {
  return !Number.isInteger(port) || port < 1024 || port > 65535 || BLOCKED.has(port);
}

// 给已创建但未监听的 server 绑定 127.0.0.1:0；若落在 blocked port 就关掉重绑。
export async function listenSafe(server, attempts = 12) {
  let lastPort = null;
  for (let i = 0; i < attempts; i++) {
    try {
      await new Promise((resolve, reject) => {
        const onError = (e) => { server.removeListener('error', onError); reject(e); };
        server.once('error', onError);
        server.listen(0, '127.0.0.1', () => { server.removeListener('error', onError); resolve(); });
      });
    } catch (e) {
      throw new Error(`listenSafe: 第 ${i + 1} 次绑定 127.0.0.1:0 失败: ${e && e.message ? e.message : e}`, { cause: e });
    }
    const addr = server.address();
    const port = addr && typeof addr === 'object' ? addr.port : null;
    lastPort = port;
    if (!isBlockedPort(port)) return port;
    await new Promise((r) => server.close(r));
  }
  throw new Error(`listenSafe: ${attempts} 次都没拿到非 blocked 端口（最后一次 port=${String(lastPort)}）`);
}

// 并发起板时的端口唯一性靠 `TEMP/port-locks/p<port>.json` 排他锁保证：
// freeSafePort 曾经是 bind(0)→close→子进程再绑，node --test 并行跑多个测试文件时，
// OS 会把刚释放的临时端口再分给另一个文件，导致子进程 bind 失败（board exited early），
// 或健康检查被「别的板」应答（board-claim-unknown 401）。锁文件只在测试进程内持有、进程退出时释放，
// 跨进程靠 pid 存活判断清理陈旧锁（SEC-01b，测试基建修复）。
const LOCK_DIR = path.join(os.tmpdir(), 'dsh-board-port-locks');
const heldPorts = new Set();

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

function lockPath(port) {
  return path.join(LOCK_DIR, `p${port}.json`);
}

function tryReserve(port) {
  fs.mkdirSync(LOCK_DIR, { recursive: true });
  const file = lockPath(port);
  let fd = null;
  try {
    fd = fs.openSync(file, 'wx');
  } catch (e) {
    if (!e || e.code !== 'EEXIST') throw e;
    let info = null;
    try { info = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 空/坏锁：可能是并发方刚 open 还没 write */ }
    // 锁文件刚创建（<10s）说明写方可能正处于 open→write 窗口，不能当陈旧锁删掉。
    let fresh = false;
    if (!info) {
      try { fresh = Date.now() - fs.statSync(file).mtimeMs < 10000; } catch { /* 已消失 */ }
    }
    const alive = info ? (pidAlive(info.pid) && info.pid !== process.pid) : fresh;
    if (alive) return false;
    // 判死与 unlink 之间别人可能已重建新锁：unlink 前再核 inode/mtime，不一致就换端口。
    let st0 = null;
    let st1 = null;
    try { st0 = fs.statSync(file); st1 = fs.statSync(file); } catch { return tryReserve(port); }
    if (st1.ino !== st0.ino || st1.mtimeMs !== st0.mtimeMs) return tryReserve(port);
    try { fs.unlinkSync(file); } catch { /* 可能是别人先清了 */ }
    return tryReserve(port);
  }
  try {
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }));
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

function releasePort(port) {
  heldPorts.delete(port);
  try { fs.unlinkSync(lockPath(port)); } catch { /* ignore */ }
}

process.on('exit', () => {
  for (const port of [...heldPorts]) releasePort(port);
});

// 只要一个空闲可用端口（给需要起独立进程/单独 listen 的用例）。
// 先抢锁（跨进程唯一），再 bind 探活；被非测试程序占用则释放锁换下一个。
export async function freeSafePort(attempts = 40) {
  for (let i = 0; i < attempts; i++) {
    const port = 20000 + Math.floor(Math.random() * 40000);
    if (isBlockedPort(port) || heldPorts.has(port)) continue;
    if (!tryReserve(port)) continue;
    const ok = await new Promise((resolve) => {
      const srv = net.createServer();
      const onError = () => resolve(false);
      srv.once('error', onError);
      srv.listen(port, '127.0.0.1', () => {
        srv.removeListener('error', onError);
        srv.close(() => resolve(true));
      });
    });
    if (ok && !isBlockedPort(port)) {
      heldPorts.add(port);
      return port;
    }
    releasePort(port);
  }
  throw new Error(`freeSafePort: ${attempts} 次都没拿到可用端口`);
}
