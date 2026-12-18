import { PYTHON_EXE } from '../helper/python.mjs';
// v2.10.3：板子身份 boardId（state.json 顶层键，持久稳定）+ /api/board 顶层
// server:{version,build} 元数据。起真实 Python 板子走 HTTP 行为级验证：
// 首启生成/重启读回/写操作与 prune/事件裁剪不改变、缺键与非法值自愈、不同 state 得到不同 ID。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freeSafePort } from './safe-port.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PY = PYTHON_EXE;
const ADMIN = 'tok-admin-board-id-meta-01';
const GT = 'tok-worker-1-board-id-meta-01';
const BOARD_ID_RE = /^board-[0-9a-f]{32}$/;
const LEGACY_TOP_KEYS = ['now', 'updated', 'machines', 'tasks', 'events', 'counts'];
const COUNT_BUCKETS = ['blocked', 'claimed', 'done', 'failed', 'queued', 'running', 'stale', 'superseded'];

const hasPython = (() => {
  const r = spawnSync(PY, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
})();

function startBoard(port, stateFile) {
  return spawn(
    PY,
    ['tools/board_server.py', '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        GP_BOARD_TOKEN_MAP: JSON.stringify({ admin: ADMIN, 'worker-1': GT }),
        GP_BOARD_TOKEN: '',
        GP_BOARD_TOKENS: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
}

async function waitHealth(port, child, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`board exited early code=${child.exitCode}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('board health timeout');
}

async function call(port, p, { token, body, method } = {}) {
  const headers = {};
  if (token) {
    headers['x-board-token'] = token;
    headers.Authorization = `Bearer ${token}`;
  }
  const init = { method: method || (body === undefined ? 'GET' : 'POST'), headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const r = await fetch(`http://127.0.0.1:${port}${p}`, init);
  let json = null;
  try { json = await r.json(); } catch { /* 非 JSON 响应 */ }
  return { status: r.status, json };
}

async function stopBoard(child) {
  if (child.exitCode === null) {
    child.kill();
    await new Promise((r) => {
      const t = setTimeout(r, 3000);
      child.once('exit', () => { clearTimeout(t); r(); });
    });
  }
}

function readState(stateFile) {
  return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
}

async function withBoard(stateFile, fn, { timeoutMs = 15000 } = {}) {
  const port = await freeSafePort();
  const child = startBoard(port, stateFile);
  try {
    await waitHealth(port, child, timeoutMs);
    return await fn({ port, child });
  } finally {
    await stopBoard(child);
  }
}

function newTmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `board-id-meta-${tag}-`));
}

test('首启生成合法 boardId 并落盘，重启读回同一 ID；/api/board 顶层旧字段与 server 元数据正确且未认证仍 401', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = newTmpDir('first');
  const stateFile = path.join(dir, 'state.json');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  // 与 board_server._build_id() 同源：实际运行的 board_server.py 字节的 sha256 前 12 位。
  const expectBuild = crypto.createHash('sha256')
    .update(fs.readFileSync(path.join(ROOT, 'tools', 'board_server.py')))
    .digest('hex')
    .slice(0, 12);

  let firstId = '';
  await withBoard(stateFile, async ({ port }) => {
    const unauth = await call(port, '/api/board');
    assert.equal(unauth.status, 401, '未认证访问 /api/board 仍须 401');
    assert.equal(unauth.json && unauth.json.boardId, undefined, '401 不应泄露 boardId');
    assert.equal(unauth.json && unauth.json.server, undefined, '401 不应泄露 server 元数据');

    const r = await call(port, '/api/board', { token: ADMIN });
    assert.equal(r.status, 200);
    const b = r.json;
    assert.match(b.boardId, BOARD_ID_RE, 'boardId 必须是 board-<32 位小写 hex>');
    for (const k of LEGACY_TOP_KEYS) assert.ok(k in b, `既有顶层字段 ${k} 必须保留`);
    assert.equal(typeof b.now, 'number');
    assert.equal(typeof b.updated, 'number');
    assert.deepEqual(Object.keys(b.counts).sort(), COUNT_BUCKETS, 'counts 固定 8 桶');
    for (const k of COUNT_BUCKETS) assert.equal(typeof b.counts[k], 'number');
    assert.ok(!('cancelled' in b.counts), '服务端 counts 没有 cancelled 桶');
    assert.equal(typeof b.server, 'object');
    assert.ok(b.server && !Array.isArray(b.server));
    assert.equal(typeof b.server.version, 'string');
    assert.equal(typeof b.server.build, 'string');
    assert.equal(b.server.version, pkg.version, 'server.version == package.json version');
    assert.match(b.server.build, /^[0-9a-f]{12}$/, 'server.build 为 12 位小写 hex');
    assert.equal(b.server.build, expectBuild, 'server.build == _build_id()');

    const health = await call(port, '/api/health', { token: ADMIN });
    assert.equal(health.status, 200);
    assert.equal(health.json.build, b.server.build, 'server.build 与 /api/health 的 _build_id() 一致');

    const st = readState(stateFile);
    assert.equal(st.boardId, b.boardId, 'boardId 落在 state.json 顶层键');
    assert.match(st.boardId, BOARD_ID_RE);
    assert.ok(st.tasks && typeof st.tasks === 'object', 'load_state 保留原有任务/机器结构');
    firstId = b.boardId;
  });

  // 同一 state 文件重启：读回同一 boardId，server 元数据仍在。
  await withBoard(stateFile, async ({ port }) => {
    const r = await call(port, '/api/board', { token: ADMIN });
    assert.equal(r.status, 200);
    assert.equal(r.json.boardId, firstId, '重启后 boardId 不变');
    assert.equal(r.json.server.version, pkg.version);
    assert.equal(r.json.server.build, expectBuild);
    assert.equal(readState(stateFile).boardId, firstId);
    for (const k of LEGACY_TOP_KEYS) assert.ok(k in r.json, `重启后仍有 ${k}`);
  });
});

test('普通写操作、/api/prune 与 events 超 200 裁剪后 boardId 不变且重启仍一致', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = newTmpDir('ops');
  const stateFile = path.join(dir, 'state.json');
  let boardId = '';
  let healthBuild = '';
  await withBoard(stateFile, async ({ port }) => {
    const b0 = await call(port, '/api/board', { token: ADMIN });
    assert.equal(b0.status, 200);
    boardId = b0.json.boardId;
    assert.match(boardId, BOARD_ID_RE);
    const h = await call(port, '/api/health', { token: ADMIN });
    assert.equal(h.status, 200);
    healthBuild = h.json.build;

    // 派工（建单）
    const created = await call(port, '/api/create', {
      token: ADMIN,
      body: { task_id: 't-id-1', goal: 'boardId 写操作回归', machine: 'worker-1', dispatch: 'auto' },
    });
    assert.equal(created.status, 200, `create: ${JSON.stringify(created.json)}`);
    assert.equal(readState(stateFile).tasks['t-id-1'].status, 'queued');
    assert.equal(readState(stateFile).boardId, boardId);

    // 认领 + 心跳（普通写操作，保存后不变）
    const claimed = await call(port, '/api/claim', {
      token: GT,
      body: { task_id: 't-id-1', machine: 'worker-1', holder: 'inst-board-id' },
    });
    assert.equal(claimed.status, 200, `claim: ${JSON.stringify(claimed.json)}`);
    assert.equal(readState(stateFile).tasks['t-id-1'].status, 'claimed');
    assert.equal(readState(stateFile).boardId, boardId);

    const beat = await call(port, '/api/beat', {
      token: GT,
      body: { task_id: 't-id-1', machine: 'worker-1', holder: 'inst-board-id', minutes: 5, progress: '50%' },
    });
    assert.equal(beat.status, 200, `beat: ${JSON.stringify(beat.json)}`);
    const stAfterBeat = readState(stateFile);
    assert.equal(stAfterBeat.tasks['t-id-1'].status, 'running');
    assert.equal(stAfterBeat.tasks['t-id-1'].progress, '50%');
    assert.equal(stAfterBeat.boardId, boardId);

    // 更新到终态
    const marked = await call(port, '/api/mark', {
      token: GT,
      body: { task_id: 't-id-1', machine: 'worker-1', holder: 'inst-board-id', status: 'done', note: '完成', reason: 'regression-ok' },
    });
    assert.equal(marked.status, 200, `mark: ${JSON.stringify(marked.json)}`);
    const stAfterMark = readState(stateFile);
    assert.equal(stAfterMark.tasks['t-id-1'].status, 'done');
    assert.equal(stAfterMark.boardId, boardId);

    // events 超 200 裁剪：每次 say 追加一条事件并同步落盘，add_event 固定保留最近 200 条。
    const sayTotal = 210;
    for (let i = 0; i < sayTotal; i += 1) {
      const s = await call(port, '/api/say', { token: ADMIN, body: { machine: 'worker-1', text: `ping-${i}` } });
      assert.equal(s.status, 200, `say #${i}: ${JSON.stringify(s.json)}`);
    }
    const stAfterSay = readState(stateFile);
    assert.ok(Array.isArray(stAfterSay.events));
    assert.equal(stAfterSay.events.length, 200, '事件裁剪到 200 条后落盘');
    assert.equal(stAfterSay.events[0].text, `ping-${sayTotal - 200}`, '保留的是最近 200 条');
    assert.equal(stAfterSay.events[stAfterSay.events.length - 1].text, `ping-${sayTotal - 1}`);
    assert.equal(stAfterSay.boardId, boardId, '事件裁剪不改 boardId');
    const bAfterSay = await call(port, '/api/board', { token: ADMIN });
    assert.equal(bAfterSay.status, 200);
    assert.equal(bAfterSay.json.boardId, boardId);
    assert.equal(bAfterSay.json.server.build, healthBuild);

    // /api/prune 清理终态任务：任务确实被清掉，boardId 不变。
    const pruned = await call(port, '/api/prune', { token: ADMIN, body: { keep_terminal: 0 } });
    assert.equal(pruned.status, 200, `prune: ${JSON.stringify(pruned.json)}`);
    assert.ok(pruned.json.removed >= 1, `prune 应至少移除 1 条终态任务: ${JSON.stringify(pruned.json)}`);
    assert.equal(pruned.json.remaining, 0);
    const stAfterPrune = readState(stateFile);
    assert.equal(Object.keys(stAfterPrune.tasks).length, 0, '终态任务已被清理');
    assert.equal(stAfterPrune.boardId, boardId, '/api/prune 不改 boardId');
    assert.ok(stAfterPrune.events.length <= 200);
  });

  // 重启后再核对一次。
  await withBoard(stateFile, async ({ port }) => {
    const r = await call(port, '/api/board', { token: ADMIN });
    assert.equal(r.status, 200);
    assert.equal(r.json.boardId, boardId, '写操作/prune/事件裁剪并重启后 boardId 不变');
    assert.equal(r.json.server.build, healthBuild);
    assert.equal(readState(stateFile).boardId, boardId);
  });
});

test('state 缺 boardId、空串或非法值时启动补全为合法值并立即落盘；不同 state 文件得到不同 boardId', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = newTmpDir('heal');
  const seenIds = new Set();
  const variants = [
    { tag: 'missing', state: { tasks: { 'keep-task': { task_id: 'keep-task', status: 'queued', goal: 'keep', machine: 'worker-1' } }, machines: {} } },
    { tag: 'empty', state: { boardId: '', tasks: {}, machines: {} } },
    { tag: 'invalid', state: { boardId: 'not-a-board', tasks: {}, machines: {} } },
    { tag: 'bad-shape', state: { boardId: 12345, tasks: {}, machines: {} } },
  ];
  for (const v of variants) {
    const stateFile = path.join(dir, `state-${v.tag}.json`);
    fs.writeFileSync(stateFile, JSON.stringify(v.state), 'utf8');
    await withBoard(stateFile, async ({ port }) => {
      const r = await call(port, '/api/board', { token: ADMIN });
      assert.equal(r.status, 200);
      assert.match(r.json.boardId, BOARD_ID_RE, `${v.tag}：启动后必须生成合法 boardId`);
      if (v.tag === 'missing') assert.equal(readState(stateFile).boardId, r.json.boardId, '缺键启动即生成并落盘');
      if (v.tag === 'empty') assert.equal(readState(stateFile).boardId, r.json.boardId, '空串启动即生成并落盘');
      if (v.tag === 'invalid' || v.tag === 'bad-shape') {
        assert.notEqual(r.json.boardId, v.state.boardId, `${v.tag}：非法值必须被替换`);
        assert.equal(readState(stateFile).boardId, r.json.boardId, `${v.tag}：重建值立即落盘`);
      }
      assert.equal(typeof readState(stateFile).boardId, 'string');
      if (v.tag === 'missing') assert.ok(readState(stateFile).tasks['keep-task'], '补键不得损坏已有任务数据');
      seenIds.add(r.json.boardId);
    });
    // 自愈一次后再重启：已是合法值，不再轮换。
    await withBoard(stateFile, async ({ port }) => {
      const r = await call(port, '/api/board', { token: ADMIN });
      assert.equal(r.status, 200);
      const persisted = readState(stateFile).boardId;
      assert.match(persisted, BOARD_ID_RE);
      assert.equal(r.json.boardId, persisted, `${v.tag}：自愈后重启不轮换`);
    });
  }
  assert.equal(seenIds.size, variants.length, '不同 state 文件得到不同 boardId');
});

test('单文件扁平部署（无相邻及父目录 package.json）裸跑仍返回真实 server.version 且与 /api/health.build 一致', { skip: !hasPython && 'python 不可用' }, async () => {
  const outer = newTmpDir('flat-outer');
  const flatDir = path.join(outer, '_tools');
  fs.mkdirSync(flatDir, { recursive: true });
  const srcBoard = path.join(ROOT, 'tools', 'board_server.py');
  const flatBoard = path.join(flatDir, 'board_server.py');
  fs.copyFileSync(srcBoard, flatBoard);
  assert.equal(fs.existsSync(path.join(flatDir, 'package.json')), false, '扁平目录内不得存在 package.json');
  assert.equal(fs.existsSync(path.join(outer, 'package.json')), false, '扁平父目录内不得存在 package.json');

  const stateFile = path.join(flatDir, 'state.json');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const expectBuild = crypto.createHash('sha256')
    .update(fs.readFileSync(flatBoard))
    .digest('hex')
    .slice(0, 12);

  const port = await freeSafePort();
  const child = spawn(
    PY,
    [flatBoard, '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile],
    {
      cwd: flatDir,
      env: {
        ...process.env,
        GP_BOARD_TOKEN_MAP: JSON.stringify({ admin: ADMIN, 'worker-1': GT }),
        GP_BOARD_TOKEN: '',
        GP_BOARD_TOKENS: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  try {
    await waitHealth(port, child);
    const board = await call(port, '/api/board', { token: ADMIN });
    assert.equal(board.status, 200);
    assert.ok(board.json && board.json.server, '扁平部署 /api/board 必须返回 server 对象');
    assert.equal(board.json.server.version, pkg.version, '扁平部署 server.version 必须等于 package.json version（不得退回 unknown）');
    assert.match(board.json.server.build, /^[0-9a-f]{12}$/, '扁平部署 server.build 为 12 位小写 hex');
    assert.equal(board.json.server.build, expectBuild, '扁平部署 server.build == _build_id()');

    const health = await call(port, '/api/health', { token: ADMIN });
    assert.equal(health.status, 200);
    assert.equal(board.json.server.build, health.json.build, '扁平部署 /api/board server.build 必须与 /api/health.build 同源一致');
  } finally {
    await stopBoard(child);
    fs.rmSync(outer, { recursive: true, force: true });
  }
});
