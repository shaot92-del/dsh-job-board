// R-01 / FIX-01（2.8.24，P1）：每进程会话令牌真正生效。
// 不设 DSH_UI_SESSION_TOKEN（模拟默认部署）：令牌由 apply() 启动时随机生成，经
// 仅 loopback 的 GET /api/board/ui/session 引导；写请求必须携带；无 socket 的进程内直调保持旧行为。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { apply } from '../../lib/index.js';

delete process.env.DSH_UI_SESSION_TOKEN; // 关键：验证「Host 生成」路径

const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-uigs2-'));
process.env.DSH_TEAM_STATE_DIR = STATE_DIR;
const ID_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-uigs2-id-'));
process.env.DSH_TEAM_IDENTITY_DIR = ID_DIR;

const routes = new Map();
const ctx = {
  tools: { register: () => () => {} },
  webServer: { register: (rt) => { routes.set(rt.path, rt); return () => {}; }, getOrigin: () => 'http://127.0.0.1:9999' },
  get: () => null,
  effect: () => {},
  logger: { info() {}, warn() {}, error() {} },
};
const cleanup = apply(ctx, {
  boardUrl: 'http://127.0.0.1:1', machine: 'uigs2', token: 'x',
  timeoutMs: 200, writeTimeoutMs: 200, autoDispatch: false, petImage: '',
});
after(() => { cleanup(); fs.rmSync(STATE_DIR, { recursive: true, force: true }); fs.rmSync(ID_DIR, { recursive: true, force: true }); });

function hit(route, { method = 'GET', url, headers = {}, remote } = {}) {
  return new Promise((resolve) => {
    const req = Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = { host: '127.0.0.1:2980', ...headers };
    if (remote) req.socket = { remoteAddress: remote };
    const res = {
      status: 0, body: '', _done: false,
      writeHead(code) { this.status = code; return this; },
      setHeader() { return this; },
      end(buf) { this.body = String(buf || ''); if (!this._done) { this._done = true; resolve(this); } },
    };
    Promise.resolve(route.handler(req, res)).catch(() => {});
  });
}

const CRE = '/api/board/ui/create';
const SES = '/api/board/ui/session';
const HDRS = { 'x-dsh-team-ui': '1', 'content-type': 'application/json' };

test('R-01：/session 端点（进程内 GET）返回 Host 生成的令牌', async () => {
  const out = await hit(routes.get(SES), { method: 'GET', url: SES });
  assert.equal(out.status, 200, `session 应 200，实得 ${out.status}`);
  const j = JSON.parse(out.body);
  assert.ok(typeof j.token === 'string' && j.token.length >= 16, 'token 应为非空字符串');
});

test('FIX-01：非回环 peer 的写请求被拒（why=peer）', async () => {
  const out = await hit(routes.get(CRE), { method: 'POST', url: CRE, headers: HDRS, remote: '10.1.2.3' });
  assert.equal(out.status, 403);
  assert.match(out.body, /peer/);
});

test('R-01：未设 env 时回环写请求缺令牌仍被拒（why=session）', async () => {
  const out = await hit(routes.get(CRE), { method: 'POST', url: CRE, headers: HDRS, remote: '127.0.0.1' });
  assert.equal(out.status, 403, `缺 session 应 403，实得 ${out.status}`);
  assert.match(out.body, /session/);
});

test('R-01：回环写请求带正确令牌（取自 /session）放行', async () => {
  const s = await hit(routes.get(SES), { method: 'GET', url: SES });
  const token = JSON.parse(s.body).token;
  const out = await hit(routes.get(CRE), {
    method: 'POST', url: CRE, headers: { ...HDRS, 'x-board-ui-session': token }, remote: '127.0.0.1',
  });
  assert.notEqual(out.status, 403, `带正确令牌不应 403，实得 ${out.status} body=${out.body.slice(0, 120)}`);
});

test('R-01：回环写请求带错误令牌被拒（why=session）', async () => {
  const out = await hit(routes.get(CRE), { method: 'POST', url: CRE, headers: { ...HDRS, 'x-board-ui-session': 'wrong' }, remote: '127.0.0.1' });
  assert.equal(out.status, 403);
  assert.match(out.body, /session/);
});

test('FIX-01：进程内直调（无 socket）保持可用（非 403）', async () => {
  const out = await hit(routes.get(CRE), { method: 'POST', url: CRE, headers: HDRS });
  assert.notEqual(out.status, 403, `进程内直调不应 403，实得 ${out.status} body=${out.body.slice(0, 120)}`);
});
