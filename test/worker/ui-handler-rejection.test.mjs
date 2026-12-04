// REL-2823-01：UI 路由包装器必须把 async handler 的 rejection / 同步抛错收口，
// 不得冒泡成 unhandledRejection（Node 22 默认 --unhandled-rejections=throw 会终止宿主）。
//
// 这里的测法走真实 apply() 注册出来的 handler（不是复制一份逻辑），因此任何
// 把 catch 从包装器里删掉的回退都会让本用例变红。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { apply } from '../../lib/index.js';

const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ui-rej-'));
process.env.DSH_TEAM_STATE_DIR = STATE_DIR;
const IDENTITY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ui-rej-id-'));
process.env.DSH_TEAM_IDENTITY_DIR = IDENTITY_DIR;

function makeCtx() {
  const routes = new Map();
  const ctx = {
    tools: { register: () => () => {} },
    webServer: {
      register: (route) => {
        routes.set(route.path, route);
        return () => {};
      },
      getOrigin: () => 'http://127.0.0.1:9999',
    },
    get: () => null,
    effect: () => {},
    logger: { info() {}, warn() {}, error() {} },
  };
  return { ctx, routes };
}

function bootApply() {
  const { ctx, routes } = makeCtx();
  const cleanup = apply(ctx, {
    boardUrl: 'http://127.0.0.1:1',
    machine: 'ui-rej-test',
    token: 'x',
    timeoutMs: 200,
    writeTimeoutMs: 200,
    autoDispatch: false,
    petImage: '',
  });
  return { routes, cleanup };
}

test('REL-2823-01：async UI handler 抛错被收口，不产生 unhandledRejection 且返回的 Promise 不 reject', async () => {
  const { routes, cleanup } = bootApply();
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    // await 让 apply 内的微任务/定时器就位（路由本身注册是同步的，这里只为稳妥）。
    await new Promise((r) => setTimeout(r, 120));

    const route = routes.get('/api/board/ui/create');
    assert.ok(route, '/api/board/ui/create 未注册');

    // readJson 对空 body 解析为 {} → 走 `!body.task_id` 分支 → send(res,400)
    // → 让 res.writeHead 抛错，模拟「客户端已断开/连接被销毁」下写响应失败。
    const req = Readable.from([]);
    req.method = 'POST';
    req.url = '/api/board/ui/create';
    req.headers = {
      host: '127.0.0.1:2980',
      'x-dsh-team-ui': '1',
      'content-type': 'application/json',
    };
    const res = {
      headersSent: false,
      writableEnded: false,
      statusCode: 0,
      writeHead() {
        this.headersSent = true;
        throw new Error('simulated destroyed socket');
      },
      setHeader() { return this; },
      end() { this.writableEnded = true; },
    };

    // 关键断言 1：包装器返回的是「已处理」的 Promise，await 不会抛出 rejection。
    await assert.doesNotReject(
      Promise.resolve(route.handler(req, res)),
      '包装器不得把 rejected promise 交回宿主',
    );

    // 关键断言 2：中央 replyHandlerError 确实执行（headersSent=true → 走 res.end()）。
    assert.equal(res.writableEnded, true, '出错后应由 replyHandlerError 收尾（res.end）');

    // 关键断言 3：没有产生 unhandledRejection。
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(unhandled.length, 0, `不应有 unhandledRejection，实际 ${unhandled.length} 条`);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    cleanup();
    await new Promise((r) => setTimeout(r, 80));
  }
});

test('REL-2823-01：正常只读路由经包装器仍能正常响应（回归）', async () => {
  const { routes, cleanup } = bootApply();
  try {
    await new Promise((r) => setTimeout(r, 120));
    const route = routes.get('/api/board/ui/summary');
    assert.ok(route, '/api/board/ui/summary 未注册');
    const out = await new Promise((resolve, reject) => {
      const req = Readable.from([]);
      req.method = 'GET';
      req.url = '/api/board/ui/summary';
      req.headers = { host: '127.0.0.1:2980' };
      const res = {
        status: 0,
        body: '',
        writeHead(code) { this.status = code; return this; },
        setHeader() { return this; },
        end(buf) { this.body = String(buf || ''); resolve({ status: this.status, body: this.body }); },
      };
      Promise.resolve(route.handler(req, res)).catch(reject);
    });
    assert.notEqual(out.status, 403, `只读路由不应被方法闸拒绝（403），实际 ${out.status}`);
  } finally {
    cleanup();
    await new Promise((r) => setTimeout(r, 80));
  }
});

fs.rmSync(STATE_DIR, { recursive: true, force: true });
fs.rmSync(IDENTITY_DIR, { recursive: true, force: true });
