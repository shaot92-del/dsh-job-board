import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listLanAddresses } from './board-net.js';
import { qrToSvg, qrToTerminal } from './vendor/qrcode.js';

export const PAIR_PROTOCOL_VERSION = 2;
export const CROCKFORD_B32_RE = /^[0-9A-HJKMNP-TV-Z]{6}$/;
export const VALID_PAIR_ROLES = new Set(['viewer', 'operator']);

export function deriveAppToken(adminSecret, role = 'operator') {
  const secret = String(adminSecret || '').trim();
  if (!secret) throw new Error('adminSecret is required');
  if (!VALID_PAIR_ROLES.has(role)) throw new Error(`invalid role: ${role}`);
  const purpose = role === 'viewer' ? 'app-viewer-v1' : 'app-operator-v1';
  return crypto.createHmac('sha256', secret).update(purpose).digest('base64url');
}

function parseIpv6Groups(ip) {
  let s = ip.toLowerCase();
  const zoneIdx = s.indexOf('%');
  if (zoneIdx >= 0) s = s.slice(0, zoneIdx);
  const lastColon = s.lastIndexOf(':');
  if (lastColon >= 0 && s.slice(lastColon + 1).includes('.')) {
    const v4 = s.slice(lastColon + 1);
    if (net.isIP(v4) !== 4) return null;
    const octets = v4.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    s = `${s.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;
  const full = [...left, ...new Array(Math.max(0, missing)).fill('0'), ...right];
  if (full.length !== 8) return null;
  const groups = [];
  for (const g of full) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    groups.push(parseInt(g, 16));
  }
  return groups;
}

export function isLoopbackOrUnspecifiedHost(rawHost) {
  const h = String(rawHost || '')
    .trim()
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.+$/, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost')) return true;
  const ver = net.isIP(h);
  if (ver === 4) {
    const first = Number(h.split('.')[0]);
    return first === 127 || first === 0;
  }
  if (ver === 6) {
    const g = parseIpv6Groups(h);
    if (!g) return false;
    const prefixZero = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
    if (prefixZero && g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true; // :: or ::1
    if (prefixZero && (g[5] === 0xffff || g[5] === 0)) {
      const topOctet = (g[6] >> 8) & 0xff;
      if (topOctet === 127 || topOctet === 0) return true;
    }
  }
  return false;
}

function normalizeBoardUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) throw new Error('url is required');
  const stripped = raw.replace(/\/+$/, '');
  let u;
  try {
    u = new URL(stripped);
  } catch {
    throw new Error(`invalid url: ${raw}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`unsupported protocol in url: ${u.protocol}`);
  }
  if (isLoopbackOrUnspecifiedHost(u.hostname)) {
    throw new Error(`loopback or unspecified url is not allowed for QR pairing: ${stripped}`);
  }
  if (u.port) {
    const portNum = Number(u.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error(`invalid port in url: ${u.port}`);
    }
  }
  return `${u.protocol}//${u.host}`;
}

export function buildPayload({ url, code, role = 'operator', name = '' } = {}) {
  const u = normalizeBoardUrl(url);
  const c = String(code || '').trim();
  if (!CROCKFORD_B32_RE.test(c)) {
    throw new Error(`invalid pairing code (expected 6 Crockford Base32 chars): ${c}`);
  }
  const r = String(role || 'operator').trim();
  if (!VALID_PAIR_ROLES.has(r)) {
    throw new Error(`invalid pairing role: ${r}`);
  }
  const n = String(name || '').trim();
  if (n.length > 32) {
    throw new Error(`board name exceeds 32 chars (${n.length})`);
  }
  const payload = { v: PAIR_PROTOCOL_VERSION, u, c, r };
  if (n) payload.n = n;
  const serialized = JSON.stringify(payload);
  if (Buffer.byteLength(serialized, 'utf8') > 300) {
    throw new Error('pairing payload exceeds 300 UTF-8 bytes');
  }
  return payload;
}

export function parsePayload(input) {
  let obj = input;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > 300) {
      throw new Error('pairing payload exceeds 300 UTF-8 bytes');
    }
    try {
      obj = JSON.parse(input);
    } catch (err) {
      throw new Error(`invalid pairing payload JSON: ${err.message}`);
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('pairing payload must be a JSON object');
  }
  if (obj.v !== PAIR_PROTOCOL_VERSION) {
    throw new Error(`unsupported pairing protocol version v=${obj.v}`);
  }
  const rawU = String(obj.u || '').trim();
  if (!rawU || rawU.endsWith('/')) {
    throw new Error(`invalid url u (must not have trailing slash): ${rawU}`);
  }
  const u = normalizeBoardUrl(rawU);
  const c = String(obj.c || '');
  if (!CROCKFORD_B32_RE.test(c)) {
    throw new Error(`invalid code c: ${c}`);
  }
  const r = obj.r == null ? 'operator' : String(obj.r);
  if (!VALID_PAIR_ROLES.has(r)) {
    throw new Error(`invalid role r: ${r}`);
  }
  const out = { v: PAIR_PROTOCOL_VERSION, u, c, r };
  if (obj.n !== undefined && obj.n !== null) {
    const n = String(obj.n).trim();
    if (n.length > 32) throw new Error(`board name n exceeds 32 chars (${n.length})`);
    if (n) out.n = n;
  }
  return out;
}

function payloadText(payload) {
  return typeof payload === 'string' ? payload : JSON.stringify(payload);
}

// v2.10.3（SEC-07/CQ-02）：配对/探活响应体上限 8 MiB。
// 优先 Response.body.getReader 流式读取（超限立刻取消）；运行时没有 reader 时
// 退化为 text() 后检查长度，至少不会无上限地落进内存。
const MAX_PAIR_RESPONSE_BYTES = 8 * 1024 * 1024;
async function readCapped(res, limit = MAX_PAIR_RESPONSE_BYTES) {
  const tooLarge = () => new Error(`response body exceeds ${limit} bytes`);
  const body = res && res.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        total += buf.length;
        if (total > limit) throw tooLarge();
        chunks.push(buf);
      }
    } finally {
      try { await reader.cancel(); } catch { /* 已读完 / 已取消 */ }
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > limit) throw tooLarge();
  return text;
}

export function payloadToQrSvg(payload, opts = {}) {
  const text = payloadText(payload);
  return qrToSvg(text, { ecLevel: 'M', ...opts });
}

export function payloadToTerminal(payload, opts = {}) {
  const text = payloadText(payload);
  return qrToTerminal(text, { ecLevel: 'M', ...opts });
}

export async function createPairCode({ boardUrl, token, role = 'operator', timeoutMs = 4000 } = {}) {
  const base = String(boardUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('boardUrl is required');
  if (!token) throw new Error('admin token is required');
  if (!VALID_PAIR_ROLES.has(role)) throw new Error(`invalid role: ${role}`);

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/api/pair/code`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-board-token': String(token),
      },
      body: JSON.stringify({ role }),
      signal: ctl.signal,
      // v2.10.3（CQ-02）：禁止跟随 302 —— undici 只剥离 Authorization/Cookie，
      // 自定义 x-board-token 会随重定向发往新 origin（admin token 泄露）。
      redirect: 'error',
    });
    const text = await readCapped(res);
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const msg = (json && (json.hint || json.error)) || `HTTP ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      err.body = json;
      throw err;
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

export async function probeBoard(url, { token = '', timeoutMs = 2500 } = {}) {
  const base = String(url || '').trim().replace(/\/+$/, '');
  if (!base) return { ok: false, error: 'empty-url' };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const headers = token ? { 'x-board-token': String(token) } : {};
    // v2.10.3（CQ-02/SEC-17）：禁止 302 跟随；响应体走 8MiB 上限的 readCapped。
    const res = await fetch(`${base}/api/health`, { method: 'GET', headers, signal: ctl.signal, redirect: 'error' });
    let json = null;
    try {
      const text = await readCapped(res);
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: res.ok && Boolean(json && json.ok), status: res.status, health: json };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

function defaultStateDir() {
  return process.env.DSH_TEAM_STATE_DIR || path.join(os.homedir(), '.dsh', 'dsh-team');
}

function loadBoardConnectionConfig() {
  const cfgPath = path.join(defaultStateDir(), 'config.json');
  let saved = {};
  try {
    if (fs.existsSync(cfgPath)) saved = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) || {};
  } catch {
    saved = {};
  }
  const boardUrl = String(process.env.GP_BOARD_URL || saved.boardUrl || '').trim().replace(/\/+$/, '');
  const token = String(process.env.GP_BOARD_TOKEN || saved.token || '').trim();
  const solo = Boolean(saved.solo);
  const name = String(saved.machineAlias || saved.machine || os.hostname() || 'host').trim().slice(0, 32);
  return { boardUrl, token, solo, name };
}

export async function runBoardPairCli(argv = process.argv.slice(2), opts = {}) {
  let role = 'operator';
  let jsonMode = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') jsonMode = true;
    else if (arg === '--role' && argv[i + 1]) {
      role = String(argv[++i]).trim();
    } else if (arg.startsWith('--role=')) {
      role = arg.slice('--role='.length).trim();
    }
  }
  if (!VALID_PAIR_ROLES.has(role)) {
    const msg = `无效角色 ${role}（仅支持 operator / viewer）`;
    if (jsonMode) console.error(JSON.stringify({ ok: false, error: 'invalid-role', hint: msg }));
    else console.error(msg);
    return 2;
  }

  const conf = {
    ...loadBoardConnectionConfig(),
    ...(opts.boardUrl ? { boardUrl: String(opts.boardUrl).replace(/\/+$/, '') } : {}),
    ...(opts.token ? { token: String(opts.token) } : {}),
    ...(opts.name ? { name: String(opts.name).slice(0, 32) } : {}),
    ...(opts.solo !== undefined ? { solo: Boolean(opts.solo) } : {}),
  };

  let isLoopback = false;
  try {
    isLoopback = !conf.boardUrl || isLoopbackOrUnspecifiedHost(new URL(conf.boardUrl).hostname);
  } catch {
    isLoopback = false;
  }
  if (conf.solo || !conf.boardUrl || !conf.token) {
    const hint = conf.solo
      ? '当前为 solo 本机板（127.0.0.1），不支持手机扫码接入。请配置主机的局域网板子与 admin token。'
      : '未配置板子地址或 admin token（请先配置 ~/.dsh/dsh-team/config.json 或 GP_BOARD_URL / GP_BOARD_TOKEN）。';
    if (jsonMode) console.error(JSON.stringify({ ok: false, error: 'pairing-unavailable', hint }));
    else console.error(hint);
    return 1;
  }

  // v2.10.0（外审 P1-07）：回环 boardUrl 不再盲选 lan[0]；逐个探活，全不可达直接退出（不消耗配对码）。
  const probe = typeof opts.probeBoard === 'function' ? opts.probeBoard : probeBoard;
  const issueCode = typeof opts.createPairCode === 'function' ? opts.createPairCode : createPairCode;
  const listLan = typeof opts.listLanAddresses === 'function' ? opts.listLanAddresses : listLanAddresses;
  const fail = (code, hint) => {
    if (jsonMode) console.error(JSON.stringify({ ok: false, error: code, hint }));
    else console.error(hint);
    return 1;
  };

  let port = '8965';
  let proto = 'http:';
  try {
    const u = new URL(conf.boardUrl);
    proto = u.protocol;
    port = u.port || (u.protocol === 'https:' ? '443' : '80');
  } catch { /* fallback */ }

  let primaryUrl = conf.boardUrl;
  let restCandidates = [];
  if (isLoopback) {
    const lan = listLan();
    if (!lan.length) {
      return fail('no-lan-address', '未检测到可用的局域网 IPv4 地址（已过滤回环与虚拟网卡），无法生成手机可访问的二维码。');
    }
    let picked = -1;
    for (let i = 0; i < lan.length; i += 1) {
      const candidate = `${proto}//${lan[i].ip}:${port}`;
      let probeResult;
      try {
        // v2.10.3（SEC-17）：LAN 候选探测只打无鉴权的 /api/health，不带 admin token ——
        // 候选地址由本机网卡枚举得出，但同网段仍可能有人抢占应答，不能把 token 广播给每个候选。
        probeResult = await probe(candidate);
      } catch (err) {
        probeResult = { ok: false, error: err && err.message ? err.message : String(err) };
      }
      if (probeResult && probeResult.ok) {
        picked = i;
        break;
      }
    }
    if (picked < 0) {
      return fail(
        'no-reachable-lan-address',
        `本机所有候选局域网地址均不可达（${lan.map((x) => x.ip).join(', ')}）：请确认看板监听在 0.0.0.0（--bind 0.0.0.0）且防火墙已放行端口 ${port}，未生成配对码。`,
      );
    }
    primaryUrl = `${proto}//${lan[picked].ip}:${port}`;
    restCandidates = lan.slice(picked + 1);
  }

  // 先用占位码校验 URL / 角色 / 名称，避免 payload 非法时白白消耗看板的活跃配对码配额。
  try {
    buildPayload({ url: primaryUrl, code: 'AAAAAA', role, name: conf.name });
  } catch (err) {
    return fail('invalid-pair-payload', '配对参数校验失败：' + (err && err.message ? err.message : String(err)));
  }

  let issued;
  try {
    issued = await issueCode({ boardUrl: conf.boardUrl, token: conf.token, role });
  } catch (err) {
    return fail('pair-code-failed', '生成配对码失败：' + (err && err.message ? err.message : String(err)));
  }

  const payload = buildPayload({
    url: primaryUrl,
    code: issued.code,
    role: issued.role || role,
    name: conf.name,
  });

  if (jsonMode) {
    console.log(JSON.stringify(payload));
    return 0;
  }

  const ttl = Number(issued.ttl || 120);
  console.log(payloadToTerminal(payload));
  console.log(`\n板子地址: ${payload.u}`);
  console.log(`一次性配对码: ${payload.c}  角色: ${payload.r}  有效倒计时: ${ttl} 秒`);
  if (restCandidates.length > 0) {
    console.log(`其他候选局域网地址: ${restCandidates.map((x) => `${proto}//${x.ip}:${port} (${x.iface})`).join(', ')}`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runBoardPairCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(err && err.message ? err.message : String(err));
      process.exit(1);
    });
}
