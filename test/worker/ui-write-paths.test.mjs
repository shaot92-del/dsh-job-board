// ui-write-paths.test.mjs —— v2.8.0（FIX-14）：写型 UI 路由清单必须「从注册路由推导」。
//
// 背景：uiGuard 在 GET/HEAD 打到写型路径时直接以 'method' 拒绝（< img> 型 CSRF
// 不能触发写操作）。旧测试手抄一份路径清单，与 lib/index.js 的 UI_WRITE_PATHS
// 各自维护 —— 漏一条就永远是绿的（审计实测漏 5 条）。
//
// 现在的口径：
//   1. apply() 注册路由时带 `write` 元数据；测试只从宿主实际收到的 route 对象推导清单。
//   2. 再扫一遍 lib/index.js 源码：凡是 handler 里做「只支持 POST」判断的路由，
//      必须出现在推导出的 write 清单里 —— 新增写路由忘了标记会立刻红。
//
// 不联网：apply 用不可达 boardUrl + 假 ctx，只捕获注册进来的 handler 打 GET。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { apply } from '../../lib/index.js';

// v2.6.28：apply 会写 state dir / identity dir，必须隔离到临时目录，不污染本机。
const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ui-wp-'));
process.env.DSH_TEAM_STATE_DIR = STATE_DIR;
const IDENTITY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ui-wp-id-'));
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

function getAsGet(route, p) {
  return new Promise((resolve) => {
    const req = Readable.from([]);
    req.method = 'GET';
    req.url = p;
    req.headers = { host: '127.0.0.1:2980' };
    const res = {
      status: 0,
      writeHead(code) { this.status = code; return this; },
      setHeader() { return this; },
      end(buf) { resolve({ status: this.status, body: String(buf || '') }); },
    };
    route.handler(req, res);
  });
}

test('UI_WRITE_PATHS：清单从注册路由推导，且每个写路径 GET 返回 403 why=method', async () => {
  const { ctx, routes } = makeCtx();
  // boardUrl 不可达：通过闸门后 handler 会自己失败，但不会返回 403。
  const cleanup = apply(ctx, {
    boardUrl: 'http://127.0.0.1:1',
    machine: 'ui-wp-test',
    token: 'x',
    timeoutMs: 300,
    writeTimeoutMs: 300,
    autoDispatch: false,
    petImage: '',
  });
  await new Promise((r) => setTimeout(r, 250));

  try {
    const writeRoutes = [...routes.values()].filter((r) => r && r.write === true);
    assert.ok(writeRoutes.length >= 23, `写路由只找到 ${writeRoutes.length} 条（应 ≥23）`);
    // v2.7.25 补的 5 条必须还在（否则等于回退到 BLOCKER-4）。
    for (const p of [
      '/api/board/ui/node-upgrade',
      '/api/board/ui/node-restart',
      '/api/board/ui/node-version',
      '/api/board/ui/caps-probe',
      '/api/board/ui/workload-probe',
      '/api/board/ui/agent-approve',
    ]) {
      assert.ok(writeRoutes.some((r) => r.path === p), `写路由清单缺 ${p}`);
    }

    for (const r of writeRoutes) {
      const out = await getAsGet(r, r.path);
      assert.equal(out.status, 403, `GET ${r.path} 应返回 403，实际 ${out.status} body=${out.body.slice(0, 80)}`);
      // 既有语义：uiGuard 对 GET 写路径返回 why='method'（不引入新的 'write-path' 值）。
      assert.ok(out.body.includes('method'), `GET ${r.path} 拒绝原因应是 method，body=${out.body}`);
    }
  } finally {
    cleanup();
    await new Promise((r) => setTimeout(r, 100));
  }
});

test('UI_WRITE_PATHS：源码里做「只支持 POST」判断的路由必须标记 write', async () => {
  // 反漂移：没人能靠「忘记加进清单」让新写路由绕过方法闸。
  const src = fs.readFileSync(new URL('../../lib/index.js', import.meta.url), 'utf8');
  const declared = src.split("path: '/api/board/ui/").slice(1).map((head) => {
    const p = '/api/board/ui/' + head.slice(0, head.indexOf("'"));
    const chunk = head.slice(0, 1400);
    // 路由块里的 POST 判断有两种历史写法：中文报错串 / 直接比方法名。
    return { path: p, postOnly: /只支持\s*POST|!==\s*'POST'|!==\s*"POST"/.test(chunk) };
  });

  const { ctx, routes } = makeCtx();
  const cleanup = apply(ctx, {
    boardUrl: 'http://127.0.0.1:1',
    machine: 'ui-wp-src',
    token: 'x',
    timeoutMs: 200,
    writeTimeoutMs: 200,
    autoDispatch: false,
    petImage: '',
  });
  try {
    const offenders = [];
    for (const d of declared) {
      if (!d.postOnly) continue;
      const route = routes.get(d.path);
      if (!route) continue; // 源码里的死路径（未注册）
      if (route.write !== true) offenders.push(d.path);
    }
    assert.deepEqual(offenders, [], `这些路由做 POST 判断却没标记 write：${offenders.join(', ')}`);
  } finally {
    cleanup();
  }
});

test('UI_WRITE_PATHS：只读路径 GET 不被方法闸拒绝（回归）', async () => {
  const { ctx, routes } = makeCtx();
  const cleanup = apply(ctx, {
    boardUrl: 'http://127.0.0.1:1',
    machine: 'ui-wp-test-2',
    token: 'x',
    timeoutMs: 300,
    writeTimeoutMs: 300,
    autoDispatch: false,
    petImage: '',
  });
  await new Promise((r) => setTimeout(r, 250));

  try {
    const p = '/api/board/ui/summary';
    const route = routes.get(p);
    assert.ok(route, `路由 ${p} 未注册`);
    assert.notEqual(route.write, true, `${p} 不该标记为写路由`);
    const out = await getAsGet(route, p);
    assert.notEqual(out.status, 403, `只读路由 ${p} 的 GET 不应被方法闸拒绝（403），实际 ${out.status}`);
  } finally {
    cleanup();
    await new Promise((r) => setTimeout(r, 100));
  }
});

test('maint-key 路由仅接受 GET，且对外只回显 keyFile basename', () => {
  const source = fs.readFileSync(new URL('../../lib/index.js', import.meta.url), 'utf8');
  const start = source.indexOf("path: '/api/board/ui/maint-key'");
  assert.ok(start >= 0, 'maint-key route must exist');
  const route = source.slice(start, source.indexOf("\n    },", start));
  assert.match(route, /req\.method !== 'GET'/);
  assert.match(route, /keyFile: path\.basename\(k\.file\)/);
  assert.doesNotMatch(route, /keyFile: k\.file\b/);
});

fs.rmSync(STATE_DIR, { recursive: true, force: true });
fs.rmSync(IDENTITY_DIR, { recursive: true, force: true });
