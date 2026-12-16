import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { apply } from '../../lib/index.js';

const ROOT_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-agent-approve-route-'));
const IDENTITY_DIR = path.join(ROOT_STATE, 'identity');
const KEY_FILE = path.join(ROOT_STATE, 'maint-key.json');
process.env.DSH_TEAM_STATE_DIR = ROOT_STATE;
process.env.DSH_TEAM_IDENTITY_DIR = IDENTITY_DIR;
process.env.DSH_MAINT_KEY_FILE = KEY_FILE;

function makeApp(fetchImpl) {
  const routes = new Map();
  const ctx = {
    tools: { register: () => () => {} },
    webServer: {
      register(route) {
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
      getOrigin: () => 'http://127.0.0.1:2980',
    },
    get: () => null,
    effect: () => {},
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  const cleanup = apply(ctx, {
    boardUrl: 'http://127.0.0.1:8965',
    machine: 'host',
    token: 'unit-test-token',
    timeoutMs: 100,
    writeTimeoutMs: 100,
    autoDispatch: false,
    petImage: '',
    maintAuthKeyFile: KEY_FILE,
  });
  return {
    routes,
    cleanup() {
      cleanup();
      globalThis.fetch = originalFetch;
    },
  };
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function request(route, method, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.url = route.path;
  req.headers = {
    host: '127.0.0.1:2980',
    origin: 'http://127.0.0.1:2980',
    ...(method === 'GET' ? {} : {
      'x-dsh-team-ui': '1',
      'content-type': 'application/json',
    }),
  };
  return new Promise((resolve) => {
    const res = {
      status: 0,
      writeHead(status) { this.status = status; return this; },
      setHeader() { return this; },
      end(payload) { resolve({ status: this.status, body: JSON.parse(String(payload || '{}')) }); },
    };
    route.handler(req, res);
  });
}

test('agent-approve 路由：只收 machine/taskId；timeout 未确认时 ok=false；回执绑定目标 taskId', async () => {
  let created = null;
  let boardStatus = 'done';
  let receiptVerified = true;
  let boardNote = 'stage=maint verb=approve ok=1 reason=ok approval-persisted taskId=agent-1';
  const agentTask = (machine = 'worker-2') => ({
    mode: 'agent',
    machine,
    status: 'blocked',
    reason: 'agent-approval-required',
    goal: '请给 README 写摘要',
    model: 'provider/model',
    result: { reasons: ['agent-approval-required'] },
  });
  const targetTasks = {
    'agent-1': agentTask(),
    'agent-1b': agentTask(),
    'agent-1c': agentTask(),
    'agent-1d': agentTask(),
    'agent-2': agentTask(),
    'agent-cross': agentTask('worker-3'),
  };
  const app = makeApp(async (url, init = {}) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname === '/api/create') {
      created = JSON.parse(String(init.body || '{}'));
      return jsonResponse({ ok: true, task_id: created.task_id });
    }
    if (pathname === '/api/board') {
      const tasks = { ...targetTasks };
      if (created && boardStatus) {
        tasks[created.task_id] = {
          mode: 'maint',
          machine: created.machine,
          status: boardStatus,
          note: boardNote,
          maint_receipt_verified: receiptVerified,
        };
      }
      return jsonResponse({ tasks });
    }
    return jsonResponse({ ok: true });
  });

  try {
    const route = app.routes.get('/api/board/ui/agent-approve');
    assert.ok(route, 'agent-approve route must be registered');
    const source = fs.readFileSync(new URL('../../lib/index.js', import.meta.url), 'utf8');
    const routeStart = source.indexOf("path: '/api/board/ui/agent-approve'");
    const routeEnd = source.indexOf('\n    },', routeStart);
    const routeSource = source.slice(routeStart, routeEnd);
    assert.match(routeSource, /toUpperCase\(\) !== 'POST'/, 'handler itself must reject non-POST with 405');
    assert.match(routeSource, /source=panel machine=\$\{machine\} taskId=\$\{taskId\}/, 'audit log records panel source, machine and taskId');
    assert.doesNotMatch(routeSource, /body\.fp|,\s*fp\s*[},]/, 'route must not accept or forward caller-supplied fp');

    const get = await request(route, 'GET');
    assert.equal(get.status, 403, 'UI_WRITE_ROUTES 的全局 GET 守卫先拒绝');

    for (const body of [
      { taskId: 't1' },
      { machine: 'worker-2', taskId: 'bad id' },
      { machine: 'worker-2', taskId: 't1', fp: 'a'.repeat(32) },
    ]) {
      const out = await request(route, 'POST', body);
      assert.equal(out.status, 400);
    }

    const self = await request(route, 'POST', {
      machine: 'HOST',
      taskId: 't1',
    });
    assert.equal(self.body.error, 'machine-is-self');
    assert.equal(created, null, 'self 请求不得派发');

    const missing = await request(route, 'POST', { machine: 'worker-2', taskId: 'missing-task' });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error, 'approve-task-not-found');
    assert.equal(created, null, '不存在的任务不得派发 maint 任务');

    const crossMachine = await request(route, 'POST', { machine: 'worker-2', taskId: 'agent-cross' });
    assert.equal(crossMachine.status, 400);
    assert.equal(crossMachine.body.error, 'approve-machine-mismatch');
    assert.equal(created, null, '跨机请求不得派发 maint 任务');

    const success = await request(route, 'POST', { machine: 'worker-2', taskId: 'agent-1' });
    assert.equal(success.status, 200);
    assert.equal(success.body.ok, true);
    assert.equal(success.body.confirmed, true);
    assert.equal(success.body.status, 'done');
    assert.equal(success.body.machine, 'worker-2');
    assert.ok(created);
    assert.equal(created.mode, 'maint');
    assert.equal(created.dispatch, 'auto');
    assert.equal(created.machine, 'worker-2');
    assert.deepEqual(JSON.parse(created.goal), { verb: 'approve', taskId: 'agent-1' });
    assert.ok(created.maint_ticket, '维护票据随任务派发');

    boardNote = 'stage=maint verb=approve ok=1 reason=ok';
    const missingReceipt = await request(route, 'POST', { machine: 'worker-2', taskId: 'agent-1b' });
    assert.equal(missingReceipt.body.ok, false);
    assert.equal(missingReceipt.body.confirmed, false);
    assert.equal(missingReceipt.body.status, 'unconfirmed');

    boardNote = 'stage=maint verb=approve ok=1 reason=ok approval-persisted taskId=another-task';
    const mismatchedReceipt = await request(route, 'POST', { machine: 'worker-2', taskId: 'agent-1c' });
    assert.equal(mismatchedReceipt.body.ok, false);
    assert.equal(mismatchedReceipt.body.confirmed, false);
    assert.equal(mismatchedReceipt.body.status, 'unconfirmed');

    boardNote = 'stage=maint verb=approve ok=1 reason=ok approval-persisted taskId=agent-1d';
    receiptVerified = false;
    const forgedReceipt = await request(route, 'POST', { machine: 'worker-2', taskId: 'agent-1d' });
    assert.equal(forgedReceipt.body.ok, false);
    assert.equal(forgedReceipt.body.confirmed, false);
    assert.equal(forgedReceipt.body.status, 'unconfirmed');

    boardStatus = null;
    const realNow = Date.now;
    let fakeNow = realNow();
    Date.now = () => { fakeNow += 30000; return fakeNow; };
    try {
      const timeout = await request(route, 'POST', { machine: 'worker-2', taskId: 'agent-2' });
      assert.equal(timeout.body.ok, false);
      assert.equal(timeout.body.confirmed, false);
      assert.equal(timeout.body.status, 'timeout');
      assert.match(timeout.body.message, /已派发但未确认/);
    } finally {
      Date.now = realNow;
    }
  } finally {
    app.cleanup();
    fs.rmSync(ROOT_STATE, { recursive: true, force: true });
  }
});
