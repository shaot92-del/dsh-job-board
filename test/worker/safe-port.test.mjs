// safe-port helper 行为测试（v2.10.4 测试端口竞态修复，B1-B 统一到 lib/safe-port.mjs）。
// 只调用 isBlockedPort / listenSafe / freeSafePort，不对 blocked 端口发真实 fetch，
// 避免依赖网络或触发 undici bad port 的慢等待。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import {
  FETCH_BAD_PORTS as LIB_FETCH_BAD_PORTS,
  isBlockedPort as libIsBlockedPort,
} from '../../lib/safe-port.mjs';
import { FETCH_BAD_PORTS, isBlockedPort, listenSafe, freeSafePort } from './safe-port.mjs';

const EXPECTED_GE_1024_BAD_PORTS = [
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
];

class ScriptedServer extends EventEmitter {
  constructor(ports) {
    super();
    this.pendingPorts = [...ports];
    this.currentPort = null;
    this.listenCalls = [];
    this.closeCalls = 0;
  }

  listen(_port, _host, cb) {
    this.listenCalls.push(_port);
    this.currentPort = this.pendingPorts.shift();
    queueMicrotask(cb);
  }

  address() {
    if (this.currentPort === null || this.currentPort === undefined) return null;
    return { address: '127.0.0.1', family: 'IPv4', port: this.currentPort };
  }

  close(cb) {
    this.closeCalls += 1;
    queueMicrotask(() => { if (cb) cb(); });
  }
}

class ErrorServer extends EventEmitter {
  constructor(error) {
    super();
    this.error = error;
  }

  listen(_port, _host, _cb) {
    queueMicrotask(() => {
      this.emit('error', this.error);
    });
  }
}

test('WHATWG-FETCH-BAD-PORTS: isBlockedPort 覆盖完整 Fetch 禁用端口表且不误伤安全端口', () => {
  assert.equal(FETCH_BAD_PORTS, LIB_FETCH_BAD_PORTS, '测试辅助必须同源透传 lib/safe-port.mjs 的 FETCH_BAD_PORTS');
  assert.equal(isBlockedPort, libIsBlockedPort, '测试辅助必须同源透传 lib/safe-port.mjs 的 isBlockedPort');
  assert.equal(Object.isFrozen(FETCH_BAD_PORTS), true, 'FETCH_BAD_PORTS 必须冻结');
  assert.equal(FETCH_BAD_PORTS.length, 82, '完整 WHATWG Fetch 禁用端口表应含 82 个端口');
  assert.equal(new Set(FETCH_BAD_PORTS).size, 82, 'FETCH_BAD_PORTS 不应含重复端口');
  assert.deepEqual(
    FETCH_BAD_PORTS.filter((p) => p >= 1024),
    EXPECTED_GE_1024_BAD_PORTS,
    '应覆盖全部 19 个 >=1024 的 Fetch 禁用端口',
  );
  for (const port of FETCH_BAD_PORTS) {
    assert.equal(isBlockedPort(port), true, `Fetch 禁用端口 ${port} 必须判为 blocked`);
  }
  for (const port of [0, 1, 80, 443, 1023]) {
    assert.equal(isBlockedPort(port), true, `<1024 端口 ${port} 必须判为 blocked`);
  }
  for (const port of [-1, 0, 1024.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 65536, '8080', null, undefined]) {
    assert.equal(isBlockedPort(port), true, `非法端口 ${String(port)} 必须判为不可用`);
  }
  for (const port of [1024, 1080, 3000, 5432, 8000, 8080, 8965, 12000, 15000, 19387, 20000, 49152, 65535]) {
    assert.equal(isBlockedPort(port), false, `安全端口 ${port} 不应被误判为 blocked`);
  }
});

test('SAFE-PORT-LISTEN: listenSafe 跳过 blocked 端口并重试，耗尽时明确报错', async () => {
  const fake = new ScriptedServer([2049, 6679, 24567]);
  const port = await listenSafe(fake, 5);
  assert.equal(port, 24567, 'listenSafe 应返回首个非 blocked 端口');
  assert.deepEqual(fake.listenCalls, [0, 0, 0], '前两次 blocked 后应关闭并重新 listen(0)');
  assert.equal(fake.closeCalls, 2, '两个 blocked 端口都应被 close 掉');
  assert.equal(isBlockedPort(port), false);

  const exhausted = new ScriptedServer([2049, 6679]);
  await assert.rejects(
    () => listenSafe(exhausted, 2),
    (e) => e instanceof Error && /listenSafe/.test(e.message) && /非 blocked/.test(e.message),
    '尝试次数耗尽必须抛出带上下文 listenSafe 错误',
  );
  assert.equal(exhausted.closeCalls, 2, '被拒绝的 blocked 端口同样要 close，不能泄漏监听');

  const listenErr = Object.assign(new Error('permission denied'), { code: 'EACCES' });
  const errServer = new ErrorServer(listenErr);
  await assert.rejects(
    () => listenSafe(errServer, 3),
    (e) => e instanceof Error
      && /listenSafe/.test(e.message)
      && /绑定 127\.0\.0\.1:0 失败/.test(e.message)
      && e.cause
      && e.cause.code === 'EACCES',
    'listen 触发 error 事件必须 reject 并保留 cause',
  );
  assert.equal(errServer.listenerCount('error'), 0, 'reject 后不应残留 error 监听器');

  const real = net.createServer();
  try {
    const realPort = await listenSafe(real);
    assert.ok(Number.isInteger(realPort) && realPort >= 1024 && realPort <= 65535, `真实端口非法: ${realPort}`);
    assert.equal(isBlockedPort(realPort), false, `真实 listenSafe 返回了 blocked 端口 ${realPort}`);
  } finally {
    if (real.listening) await new Promise((resolve) => real.close(resolve));
  }
});

test('SAFE-PORT-FREE: freeSafePort 返回的端口互不重复且不在完整 Fetch 禁用端口表内', async () => {
  const seen = new Set();
  const blockedSet = new Set(FETCH_BAD_PORTS);
  for (let i = 0; i < 24; i += 1) {
    const port = await freeSafePort();
    assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535, `freeSafePort 返回非法端口: ${port}`);
    assert.equal(isBlockedPort(port), false, `freeSafePort 返回了 blocked 端口 ${port}`);
    assert.equal(blockedSet.has(port), false, `freeSafePort 返回了 Fetch 禁用端口 ${port}`);
    assert.equal(seen.has(port), false, `freeSafePort 重复发放端口 ${port}`);
    seen.add(port);
  }
  assert.equal(seen.size, 24);
});

test('SAFE-PORT-FREE-COLLISION: freeSafePort 跳过 blocked/活跃锁、回收 dead PID 锁并在 probeBind 失败后释放锁换下一安全端口', async () => {
  const tmpLockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1b-safe-port-collision-'));
  const activePid = process.pid + 100000;
  const deadPid = process.pid + 200000;
  const held = new Set([25001]);
  const seq = [2049, 25001, 25002, 25003, 25004];
  const probeCalls = [];
  try {
    fs.writeFileSync(path.join(tmpLockDir, 'p25002.json'), JSON.stringify({ pid: activePid, ts: Date.now() }), 'utf8');
    fs.writeFileSync(path.join(tmpLockDir, 'p25003.json'), JSON.stringify({ pid: deadPid, ts: Date.now() }), 'utf8');
    fs.writeFileSync(path.join(tmpLockDir, 'p25004.json'), JSON.stringify({ pid: deadPid, ts: Date.now() }), 'utf8');

    const port = await freeSafePort(seq.length, {
      lockDir: tmpLockDir,
      held,
      pickPort: (i) => seq[i],
      isPidAlive: (pid) => pid === activePid,
      probeBind: async (p) => {
        probeCalls.push(p);
        return p === 25004;
      },
    });

    assert.equal(port, 25004);
    assert.deepEqual(probeCalls, [25003, 25004], '只应对抢到锁的 25003/25004 执行 probeBind');
    assert.equal(fs.existsSync(path.join(tmpLockDir, 'p2049.json')), false, 'blocked 端口不应建锁');
    assert.equal(fs.existsSync(path.join(tmpLockDir, 'p25002.json')), true, '活跃锁必须保留');
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmpLockDir, 'p25002.json'), 'utf8')).pid, activePid);
    assert.equal(fs.existsSync(path.join(tmpLockDir, 'p25003.json')), false, 'probeBind 失败后必须释放锁');
    assert.equal(fs.existsSync(path.join(tmpLockDir, 'p25004.json')), true, '成功分配的端口必须持有锁');
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmpLockDir, 'p25004.json'), 'utf8')).pid, process.pid);
    assert.equal(held.has(25004), true);
    assert.equal(held.has(25003), false);
  } finally {
    fs.rmSync(tmpLockDir, { recursive: true, force: true });
  }
});

test('SAFE-PORT-FREE-EXHAUSTED: freeSafePort 耗尽时明确 reject 且 lockDir 无孤儿锁', async () => {
  const tmpLockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1b-safe-port-exhaust-'));
  const seq = [2049, 6679, 26001, 26002];
  try {
    await assert.rejects(
      () => freeSafePort(4, {
        lockDir: tmpLockDir,
        held: new Set(),
        pickPort: (i) => seq[i],
        probeBind: async () => false,
      }),
      (e) => e instanceof Error && /freeSafePort/.test(e.message) && /4 次/.test(e.message),
      '尝试次数耗尽必须明确 reject',
    );
    assert.deepEqual(fs.readdirSync(tmpLockDir), [], '耗尽后 lockDir 不应残留孤儿锁');
  } finally {
    fs.rmSync(tmpLockDir, { recursive: true, force: true });
  }
});

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof', 'instanceof',
  'in', 'of', 'yield', 'await', 'new', 'do', 'else',
]);
const NON_REGEX_PUNCTUATORS = new Set(['}', ')', ']', '++', '--']);
const CALLBACK_ARG_NAME_RE = /^(?:cb|callback|resolve|done|onListen(?:ing)?)$/i;

function canStartRegex(prev) {
  if (!prev) return true;
  if (prev.type === 'punct') return !NON_REGEX_PUNCTUATORS.has(prev.value);
  return prev.type === 'ident' && REGEX_PRECEDING_KEYWORDS.has(prev.value);
}

function tokenizeJs(source) {
  const tokens = [];
  const templateBraceDepths = [];
  let i = 0;
  let line = 1;
  let prev = null;
  const push = (type, value, tokLine = line) => {
    const tok = { type, value, line: tokLine };
    tokens.push(tok);
    prev = tok;
  };
  const scanTemplateChunk = () => {
    const startLine = line;
    while (i < source.length) {
      const ch = source[i];
      if (ch === '\\') {
        if (source[i + 1] === '\n') line += 1;
        i += 2;
        continue;
      }
      if (ch === '\n') {
        line += 1;
        i += 1;
        continue;
      }
      if (ch === '`') {
        i += 1;
        push('string', '', startLine);
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2;
        templateBraceDepths.push(0);
        push('punct', '${', line);
        return;
      }
      i += 1;
    }
  };
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line += 1;
        i += 1;
      }
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const startLine = line;
      let val = '';
      i += 1;
      while (i < source.length) {
        const c = source[i];
        if (c === '\\') {
          if (source[i + 1] === '\n') line += 1;
          val += source.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (c === '\n') line += 1;
        if (c === quote) {
          i += 1;
          break;
        }
        val += c;
        i += 1;
      }
      push('string', val, startLine);
      continue;
    }
    if (ch === '`') {
      i += 1;
      scanTemplateChunk();
      continue;
    }
    if (ch === '/' && canStartRegex(prev)) {
      const startLine = line;
      let inClass = false;
      i += 1;
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') {
        const c = source[i];
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          i += 1;
          while (/[A-Za-z]/.test(source[i] || '')) i += 1;
          break;
        }
        i += 1;
      }
      push('regex', '', startLine);
      continue;
    }
    if (ch === '{' && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1] += 1;
      push('punct', '{');
      i += 1;
      continue;
    }
    if (ch === '}' && templateBraceDepths.length > 0) {
      const depth = templateBraceDepths[templateBraceDepths.length - 1];
      if (depth === 0) {
        templateBraceDepths.pop();
        i += 1;
        scanTemplateChunk();
        continue;
      }
      templateBraceDepths[templateBraceDepths.length - 1] = depth - 1;
      push('punct', '}');
      i += 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i])) i += 1;
      push('ident', source.slice(start, i));
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < source.length && /[0-9A-Za-z_.]/.test(source[i])) i += 1;
      push('number', source.slice(start, i));
      continue;
    }
    const tri = source.slice(i, i + 3);
    if (tri === '...') {
      push('punct', tri);
      i += 3;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (two === '?.' || two === '=>' || two === '++' || two === '--') {
      push('punct', two);
      i += 2;
      continue;
    }
    push('punct', ch);
    i += 1;
  }
  return tokens;
}

function splitTopLevel(tokens, sepValue) {
  const parts = [];
  let current = [];
  let depth = 0;
  for (const tok of tokens) {
    if (tok.type === 'punct') {
      if (tok.value === '(' || tok.value === '[' || tok.value === '{' || tok.value === '${') depth += 1;
      else if (tok.value === ')' || tok.value === ']' || tok.value === '}') depth -= 1;
      else if (depth === 0 && tok.value === sepValue) {
        parts.push(current);
        current = [];
        continue;
      }
    }
    current.push(tok);
  }
  if (current.length > 0 || parts.length > 0) parts.push(current);
  return parts;
}

function findMatchingIndex(tokens, openIdx, openVal, closeVal) {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type === 'punct' && t.value === openVal) depth += 1;
    else if (t.type === 'punct' && t.value === closeVal) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function isZeroOrNullish(tokens) {
  let core = tokens;
  if (core.length === 2 && core[0].type === 'punct' && (core[0].value === '+' || core[0].value === '-')) {
    core = core.slice(1);
  }
  if (core.length !== 1) return false;
  const tok = core[0];
  if (tok.type === 'number') {
    const cleaned = tok.value.replace(/_/g, '');
    if (/^0n$/i.test(cleaned)) return true;
    const n = Number(cleaned);
    return Number.isFinite(n) && n === 0;
  }
  if (tok.type === 'string') return tok.value === '0' || tok.value === '';
  if (tok.type === 'ident') return tok.value === 'undefined' || tok.value === 'null';
  return false;
}

function hasTopLevelArrow(tokens) {
  let depth = 0;
  for (const tok of tokens) {
    if (tok.type === 'punct') {
      if (tok.value === '(' || tok.value === '[' || tok.value === '{' || tok.value === '${') depth += 1;
      else if (tok.value === ')' || tok.value === ']' || tok.value === '}') depth -= 1;
      else if (depth === 0 && tok.value === '=>') return true;
    }
  }
  return false;
}

function classifyListenCall(argTokens) {
  const args = splitTopLevel(argTokens, ',');
  if (args.length === 0 || args[0].length === 0) return 'empty-args';
  const arg0 = args[0];
  if (isZeroOrNullish(arg0)) return 'port-zero';
  if (
    (arg0[0].type === 'ident' && arg0[0].value === 'function')
    || (arg0[0].type === 'ident' && arg0[0].value === 'async' && arg0[1]?.type === 'ident' && arg0[1].value === 'function')
    || hasTopLevelArrow(arg0)
    || (args.length === 1 && arg0.length === 1 && arg0[0].type === 'ident' && CALLBACK_ARG_NAME_RE.test(arg0[0].value))
  ) {
    return 'callback-first-arg';
  }
  if (arg0[0].type === 'punct' && arg0[0].value === '{' && findMatchingIndex(arg0, 0, '{', '}') === arg0.length - 1) {
    const props = splitTopLevel(arg0.slice(1, -1), ',');
    let hasPort = false;
    let hasAltEndpoint = false;
    let hasSpread = false;
    for (const prop of props) {
      if (prop.length === 0) continue;
      if (prop[0].type === 'punct' && prop[0].value === '...') {
        hasSpread = true;
        continue;
      }
      if (prop[0].type === 'ident' || prop[0].type === 'string') {
        const key = prop[0].value;
        if (key === 'port') {
          hasPort = true;
          if (prop.length >= 2 && prop[1].type === 'punct' && prop[1].value === ':') {
            if (isZeroOrNullish(prop.slice(2))) return 'options-port-zero';
          }
        } else if (key === 'path' || key === 'fd' || key === 'handle') {
          hasAltEndpoint = true;
        }
      }
    }
    if (!hasPort && !hasAltEndpoint && !hasSpread) return 'options-missing-port';
  }
  return null;
}

function findBareListenCalls(source) {
  const tokens = tokenizeJs(source);
  const hits = [];
  for (let i = 0; i + 2 < tokens.length; i += 1) {
    const dot = tokens[i];
    const name = tokens[i + 1];
    const open = tokens[i + 2];
    if (
      dot.type === 'punct' && (dot.value === '.' || dot.value === '?.')
      && name.type === 'ident' && name.value === 'listen'
      && open.type === 'punct' && open.value === '('
    ) {
      const closeIdx = findMatchingIndex(tokens, i + 2, '(', ')');
      if (closeIdx < 0) continue;
      const reason = classifyListenCall(tokens.slice(i + 3, closeIdx));
      if (reason) hits.push({ line: name.line, reason });
    }
  }
  return hits;
}

function listTestJsFiles(dir, rootDir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) listTestJsFiles(full, rootDir, out);
    else if (ent.isFile() && /\.(?:js|mjs|cjs)$/.test(ent.name)) {
      out.push(path.relative(rootDir, full).split(path.sep).join('/'));
    }
  }
  return out.sort();
}

test('SAFE-PORT-NO-BARE-LISTEN-SCANNER: 零依赖词法扫描器覆盖正负例、注释/字符串/正则跳过与模板插值', () => {
  const positives = [
    ['srv' + '.listen(0)', 'port-zero'],
    ['srv' + ".listen(0, '127.0.0.1', cb)", 'port-zero'],
    ['board' + ".listen(0, '127.0.0.1')", 'port-zero'],
    ['srv?.' + 'listen(0)', 'port-zero'],
    ['srv' + '.listen()', 'empty-args'],
    ['srv' + '.listen(() => {})', 'callback-first-arg'],
    ['srv' + '.listen(async () => {})', 'callback-first-arg'],
    ['srv' + '.listen(function () {})', 'callback-first-arg'],
    ['srv' + '.listen(callback)', 'callback-first-arg'],
    ['srv' + '.listen({ port: 0 })', 'options-port-zero'],
    ['srv' + ".listen({ host: '127.0.0.1', 'port': 0 })", 'options-port-zero'],
    ['srv' + ".listen({ host: '127.0.0.1' })", 'options-missing-port'],
    ['srv' + '.listen({})', 'options-missing-port'],
    ['`a ${srv' + '.listen(0)} b`', 'port-zero'],
    ['`a ${(() => { const o = { k: 1 }; return srv' + '.listen(0); })()} b`', 'port-zero'],
    ['const x = a / b; srv' + '.listen(0);', 'port-zero'],
  ];
  for (const [sample, expectedReason] of positives) {
    const hits = findBareListenCalls(sample);
    assert.equal(hits.length, 1, `正例应恰好命中 1 次：${sample} -> ${JSON.stringify(hits)}`);
    assert.equal(hits[0].reason, expectedReason, `正例原因不符：${sample} -> ${JSON.stringify(hits)}`);
  }

  const negatives = [
    '// srv' + '.listen(0)',
    '/* srv' + '.listen() */',
    "'srv" + ".listen(0)'",
    '"srv' + '.listen()"',
    '`plain ${x} srv' + '.listen(0)`',
    'const re = /\\.listen\\(0\\)/; const re2 = /[\\/].listen(0)/;',
    'startSoloBoard({ port: 0 })',
    'await listenSafe(server)',
    'const p = await freeSafePort(); srv' + ".listen(p, '127.0.0.1', cb);",
    'srv' + '.listen(port)',
    'srv' + '.listen(8965)',
    'srv' + ".listen({ port, host: '127.0.0.1' })",
    'srv' + '.listen({ port: 8965 })',
    'srv' + ".listen({ path: '/tmp/a.sock' })",
    'class Fake { listen(port, host, cb) {} }',
  ];
  for (const sample of negatives) {
    const hits = findBareListenCalls(sample);
    assert.deepEqual(hits, [], `负例不应误报：${sample} -> ${JSON.stringify(hits)}`);
  }
});

test('SAFE-PORT-NO-BARE-LISTEN: test/ 下全部 JS/MJS/CJS 文件无裸 listen(0)（仅 safe-port.mjs 1 处白名单）', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..', '..');
  const testDir = path.join(repoRoot, 'test');
  const files = listTestJsFiles(testDir, repoRoot);
  const whitelist = 'test/worker/safe-port.mjs';
  assert.ok(files.includes(whitelist), `白名单文件缺失：${whitelist}`);

  const whitelistHits = findBareListenCalls(fs.readFileSync(path.join(repoRoot, whitelist), 'utf8'));
  assert.equal(
    whitelistHits.length,
    1,
    `白名单 ${whitelist} 应恰好含 1 处裸 listen(0)，实际：${JSON.stringify(whitelistHits)}`,
  );
  assert.equal(whitelistHits[0].reason, 'port-zero', `白名单命中类型不符：${JSON.stringify(whitelistHits[0])}`);

  const violations = [];
  for (const rel of files) {
    if (rel === whitelist) continue;
    const hits = findBareListenCalls(fs.readFileSync(path.join(repoRoot, rel), 'utf8'));
    for (const hit of hits) {
      violations.push(`${rel}:${hit.line} (${hit.reason})`);
    }
  }
  assert.deepEqual(violations, [], `发现未迁移的裸 listen 调用：\n${violations.join('\n')}`);
});
