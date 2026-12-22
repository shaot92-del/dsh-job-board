// 看板 HTTP 传输层契约测试。
// 用 node:http 起本地假看板，只测 createHttpTransport 的对外行为，不测
// 主循环。运行：node --test test/worker/transport.test.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import { test, after } from 'node:test';

import { createHttpTransport, BoardError } from '../../lib/worker/transport/index.js';
import { joinUrl } from '../../lib/worker/transport/http.js';
import { createBoardClient } from '../../lib/worker/board-client.js';
import { VERSION } from '../../lib/worker/version.js';
import { listenSafe, isBlockedPort } from './safe-port.mjs';

// 假看板必须无论如何都被关掉：断言失败会跳过测试末尾的 `await fb.close()`，
// 于是监听中的 server 一直握着事件循环，`node --test` 永远不退出
// （v2.6.11 的 gate 就是被这一条卡住的：测试挂了却表现为「卡住」）。
// 这里用 after 钩子兜底：任何一个测试抛错，跑完剩下的用例后统一关闭。
const openBoards = new Set();
after(async () => {
  for (const fb of openBoards) await fb.close();
});

function startFakeBoard(handler) {
  const last = { req: null };
  const server = http.createServer((req, res) => {
    res.on('error', () => {});
    const chunks = [];
    // v2.8.0：last.req 在请求一进来就记（body 后填）—— 原来放在 'end' 里，
    // 失败路径/慢机器上 fetch 先返回时 last.req 仍是 null，测试会假红。
    last.req = { method: req.method, url: req.url, headers: req.headers, body: '' };
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (last.req) last.req.body = body;
      try {
        handler(req, res, body);
      } catch {
        /* ignore */
      }
    });
    req.on('error', () => {});
  });
  return (async () => {
    let port;
    try {
      port = await listenSafe(server);
    } catch (e) {
      throw new Error(`startFakeBoard: listenSafe 未提供可用端口: ${e && e.message ? e.message : e}`, { cause: e });
    }
    if (!Number.isInteger(port) || isBlockedPort(port)) {
      await new Promise((r) => server.close(r));
      throw new Error(`startFakeBoard: listenSafe 返回了不可用端口 ${String(port)}`);
    }
    const board = {
      port,
      url: `http://127.0.0.1:${port}`,
      last,
      close: () => new Promise((r) => {
        openBoards.delete(board);
        server.closeAllConnections();
        server.close(r);
      }),
    };
    openBoards.add(board);
    return board;
  })();
}

// 本地假看板用真实 fetch 访问；snapshot 失败时把真实错误（端口/URL/status/error）带出来，
// 而不是让后续 `fb.last.req.headers` 落到 null 的 TypeError（v2.10.4 测试端口修复）。
async function snapshotOk(t, fb) {
  const r = await t.snapshot();
  assert.equal(r.ok, true, `snapshot 应成功（${fb.url}）：status=${r.status} error=${r.error}`);
  return r;
}

function requireLastReq(fb) {
  assert.ok(fb.last.req, `假看板必须已收到请求（${fb.url}）`);
  return fb.last.req;
}

function jsonRes(res, status, obj) {
  const body = JSON.stringify(obj);
  try {
    res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    res.end(body);
  } catch {
    /* socket closed */
  }
}

test('snapshot 成功：200 + JSON → ok:true, status:200, data 原样', async () => {
  const fb = await startFakeBoard((req, res) => jsonRes(res, 200, { tasks: { a: 1 } }));
  const t = createHttpTransport({ baseUrl: fb.url, token: '' });
  const r = await t.snapshot();
  assert.equal(r.ok, true);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { tasks: { a: 1 } });
  await fb.close();
});

test('有 token：请求头出现 x-board-token', async () => {
  const fb = await startFakeBoard((req, res) => jsonRes(res, 200, {}));
  const t = createHttpTransport({ baseUrl: fb.url, token: 'tok-abc' });
  await snapshotOk(t, fb);
  assert.equal(requireLastReq(fb).headers['x-board-token'], 'tok-abc');
  await fb.close();
});

test('无 token：请求头没有 x-board-token', async () => {
  const fb = await startFakeBoard((req, res) => jsonRes(res, 200, {}));
  const t = createHttpTransport({ baseUrl: fb.url });
  await snapshotOk(t, fb);
  assert.equal(requireLastReq(fb).headers['x-board-token'], undefined);
  await fb.close();
});

test('非 JSON 响应：ok:false, error 含「非 JSON 响应」', async () => {
  const fb = await startFakeBoard((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', connection: 'close' });
    res.end('not json');
  });
  const t = createHttpTransport({ baseUrl: fb.url });
  const r = await t.snapshot();
  assert.equal(r.ok, false);
  assert.match(r.error, /非 JSON 响应/);
  await fb.close();
});

// v2.6.28（安全审计 C-20）：joinUrl 用 new URL 规范化，正确处理 baseUrl 带路径前缀、
// 尾部斜杠、查询串。旧实现用字符串拼接，前缀被吃或双斜杠。
test('joinUrl：baseUrl 带路径前缀（v2.6.28 C-20）', () => {
  assert.equal(joinUrl('http://host/prefix', '/api/board'), 'http://host/prefix/api/board');
});

test('joinUrl：baseUrl 带尾部斜杠（v2.6.28 C-20）', () => {
  assert.equal(joinUrl('http://host/prefix/', '/api/board'), 'http://host/prefix/api/board');
});

test('joinUrl：保留查询串（v2.6.28 C-20）', () => {
  assert.equal(joinUrl('http://host/prefix', '/api/board?x=1'), 'http://host/prefix/api/board?x=1');
});

// v2.6.28（安全审计 C-21）：mark 的 result 透传无尺寸/键校验——只保留 ok/expected/actual/reasons，
// JSON 序列化后超 4 KiB 截断并标注 truncated: true。
test('mark：result 未知字段被丢（v2.6.28 C-21）', async () => {
  const fb = await startFakeBoard((req, res) => jsonRes(res, 200, {}));
  const t = createHttpTransport({ baseUrl: fb.url });
  const mr = await t.mark({ taskId: 't1', machine: 'm1', status: 'done', result: { ok: true, extra: 'drop-me', nested: { a: 1 } } });
  assert.equal(mr.ok, true, `mark 应成功（${fb.url}）：status=${mr.status} error=${mr.error}`);
  const body = JSON.parse(requireLastReq(fb).body);
  assert.deepEqual(Object.keys(body.result).sort(), ['ok']);
  assert.equal(body.result.ok, true);
  await fb.close();
});

test('mark：result 超长被截断且带标记（v2.6.28 C-21）', async () => {
  const fb = await startFakeBoard((req, res) => jsonRes(res, 200, {}));
  const t = createHttpTransport({ baseUrl: fb.url });
  const hugeReasons = Array.from({ length: 5 }, (_, i) => 'r' + i + '-'.repeat(1000));
  const mr = await t.mark({ taskId: 't1', machine: 'm1', status: 'done', result: { ok: false, reasons: hugeReasons } });
  assert.equal(mr.ok, true, `mark 应成功（${fb.url}）：status=${mr.status} error=${mr.error}`);
  const body = JSON.parse(requireLastReq(fb).body);
  assert.equal(body.result.truncated, true, '超长 result 应带 truncated 标记');
  const resultJson = JSON.stringify(body.result);
  assert.ok(
    Buffer.byteLength(resultJson, 'utf8') <= 4096,
    `result JSON 应 ≤ 4096 bytes，实际 ${Buffer.byteLength(resultJson, 'utf8')}`,
  );
  await fb.close();
});

// v2.6.28（安全审计 S-16）：readTextCapped 的 res.text() fallback 先读全量再判大小。
// 这里用注入的 fetchImpl 返回无 getReader 的 body 但有 asyncIterator 的响应，
// 验证 fallback 走流式分块读并判上限，不把整个正文读进内存。
test('响应过大（fallback 无 getReader、有 asyncIterator、流式超限）→ ok:false, error 含「响应过大」', async () => {
  const chunk = 'x'.repeat(256 * 1024);
  const totalBytes = 9 * 1024 * 1024;
  let produced = 0;
  const asyncIterableBody = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          if (produced >= totalBytes) return Promise.resolve({ done: true });
          const take = Math.min(chunk.length, totalBytes - produced);
          produced += take;
          return Promise.resolve({ done: false, value: chunk.slice(0, take) });
        },
      };
    },
  };
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: asyncIterableBody,
    text: async () => { throw new Error('text() should not be called when asyncIterator is available'); },
  });
  const t = createHttpTransport({ baseUrl: 'http://127.0.0.1:1', fetchImpl: fakeFetch });
  const r = await t.snapshot();
  assert.equal(r.ok, false);
  assert.match(r.error, /响应过大/);
});

test('204 空正文：snapshot 判失败，不再当「板子正常」（v2.6.13）', async () => {
  const fb = await startFakeBoard((req, res) => {
    res.writeHead(204, { connection: 'close' });
    res.end();
  });
  const t = createHttpTransport({ baseUrl: fb.url });
  // 并行跑全量时 undici 偶发 localhost connect 失败（fetch failed）——那不是本用例要测的语义。
  // 只对 network 层失败重试一次，拿到响应后仍必须判「快照为空」。
  let r = await t.snapshot();
  if (!r.ok && /fetch failed/i.test(String(r.error || ''))) r = await t.snapshot();
  assert.equal(r.ok, false);
  assert.match(r.error, /快照为空/);
  await fb.close();
});

test('默认 UA 带插件版本（v2.6.13 起不写死字面量）', async () => {
  const fb = await startFakeBoard((req, res) => jsonRes(res, 200, { tasks: [] }));
  const t = createHttpTransport({ baseUrl: fb.url });
  await snapshotOk(t, fb);
  assert.equal(requireLastReq(fb).headers['user-agent'], `dsh-job-board/${VERSION}`);
  await fb.close();
});

test('HTTP 401 + {error:unauthorized}：ok:false, status:401, error=unauthorized', async () => {
  const fb = await startFakeBoard((req, res) => jsonRes(res, 401, { error: 'unauthorized' }));
  const t = createHttpTransport({ baseUrl: fb.url });
  const r = await t.snapshot();
  assert.equal(r.ok, false);
  assert.equal(r.status, 401);
  assert.equal(r.error, 'unauthorized');
  await fb.close();
});

test('200 + {ok:false,error:nope}：ok:false, error=nope', async () => {
  const fb = await startFakeBoard((req, res) => jsonRes(res, 200, { ok: false, error: 'nope' }));
  const t = createHttpTransport({ baseUrl: fb.url });
  const r = await t.snapshot();
  assert.equal(r.ok, false);
  assert.equal(r.error, 'nope');
  await fb.close();
});

test('409 原样保留：ok:false, status:409, 不改写成网络错误', async () => {
  const fb = await startFakeBoard((req, res) => jsonRes(res, 409, { error: 'conflict' }));
  const t = createHttpTransport({ baseUrl: fb.url });
  const r = await t.claim({ taskId: 't1', machine: 'm1' });
  assert.equal(r.ok, false);
  assert.equal(r.status, 409);
  assert.equal(r.error, 'conflict');
  assert.notEqual(r.network, true);
  await fb.close();
});

test('超时：timeoutMs:50 + 不响应 → ok:false, network:true, error 含「请求超时」', async () => {
  const fb = await startFakeBoard((req, res) => {
    // 不响应，让客户端超时；closeAllConnections 会关掉这个连接。
  });
  const t = createHttpTransport({ baseUrl: fb.url, timeoutMs: 50 });
  const r = await t.snapshot();
  assert.equal(r.ok, false);
  assert.equal(r.network, true);
  assert.match(r.error, /请求超时/);
  await fb.close();
});

test('createBoardClient 与 createHttpTransport 公开方法集合一致（>=7 方法）', () => {
  const t = createHttpTransport({ baseUrl: 'http://127.0.0.1:1' });
  const c = createBoardClient({ baseUrl: 'http://127.0.0.1:1' });
  const tk = Object.keys(t).sort();
  const ck = Object.keys(c).sort();
  assert.deepEqual(tk, ck);
  assert.ok(tk.length >= 7, `方法数 ${tk.length} < 7`);
});

test('body 字段裁剪：claim note 200 / mark note 500 / mark artifact 300 / beat progress 200', async () => {
  const fb = await startFakeBoard((req, res) => jsonRes(res, 200, {}));
  const t = createHttpTransport({ baseUrl: fb.url });

  const rClaim = await t.claim({ taskId: 't', machine: 'm', note: 'x'.repeat(300) });
  assert.equal(rClaim.ok, true, `claim 应成功（${fb.url}）：status=${rClaim.status} error=${rClaim.error}`);
  assert.equal(JSON.parse(requireLastReq(fb).body).note.length, 200);

  const rMarkNote = await t.mark({ taskId: 't', machine: 'm', status: 'done', note: 'x'.repeat(600) });
  assert.equal(rMarkNote.ok, true, `mark(note) 应成功（${fb.url}）：status=${rMarkNote.status} error=${rMarkNote.error}`);
  assert.equal(JSON.parse(requireLastReq(fb).body).note.length, 500);

  const rMarkArtifact = await t.mark({ taskId: 't', machine: 'm', status: 'done', artifact: 'x'.repeat(400) });
  assert.equal(rMarkArtifact.ok, true, `mark(artifact) 应成功（${fb.url}）：status=${rMarkArtifact.status} error=${rMarkArtifact.error}`);
  assert.equal(JSON.parse(requireLastReq(fb).body).artifact.length, 300);

  const rBeat = await t.beat({ taskId: 't', machine: 'm', progress: 'x'.repeat(300) });
  assert.equal(rBeat.ok, true, `beat 应成功（${fb.url}）：status=${rBeat.status} error=${rBeat.error}`);
  assert.equal(JSON.parse(requireLastReq(fb).body).progress.length, 200);

  await fb.close();
});

test('BoardError：空 baseUrl 抛 BoardError', () => {
  assert.throws(() => createHttpTransport({ baseUrl: '' }), BoardError);
  assert.throws(() => createBoardClient({ baseUrl: '' }), BoardError);
});

test("redirect: 'error'：令牌不跟 302 走（审计 P1-1 回归）", async () => {
  // 用注入的 fetchImpl 断言选项：真 server 上无法观察到「fetch 是否跟随」。
  let seen = null;
  const fakeFetch = async (url, opts) => {
    seen = opts;
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => '{"ok":true}',
    };
  };
  const t = createHttpTransport({ baseUrl: 'http://127.0.0.1:9', token: 'tok-secret', fetchImpl: fakeFetch });
  const r = await t.snapshot();
  assert.equal(r.ok, true);
  assert.equal(seen.redirect, 'error', '必须显式禁止跟随重定向');
  assert.equal(seen.headers['x-board-token'], 'tok-secret');
});

test('响应过大（content-length 声明超限）→ ok:false, error 含「响应过大」', async () => {
  const fb = await startFakeBoard((req, res) => {
    try {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(9000000), connection: 'close' });
      // v2.8.8：真发 9MB —— 只声明长度但只写 '{}' 时 undici 会以 content-length 不符中断，
      // fetch 直接 reject 成「fetch failed」，测试就会偶发红（本轮 gate 撞到）。
      res.end(Buffer.alloc(9000000, 0x78));
    } catch {
      /* socket closed */
    }
  });
  const t = createHttpTransport({ baseUrl: fb.url });
  let r = await t.snapshot();
  // v2.8.22：9MB 正文 + 客户端主动 abort 在 Windows 上偶发 ECONNRESET（fetch failed），
  // 这不是本用例要测的语义；网络层失败重试一次，拿到响应后仍必须判「响应过大」。
  if (!r.ok && /fetch failed/i.test(String(r.error || ''))) r = await t.snapshot();
  assert.equal(r.ok, false);
  assert.match(r.error, /响应过大/);
  await fb.close();
});

test('响应过大（无 content-length、流式超限）→ ok:false, 不把正文整个读进来', async () => {
  const fb = await startFakeBoard((req, res) => {
    try {
      res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
      const chunk = 'x'.repeat(256 * 1024);
      let sent = 0;
      const pump = () => {
        while (sent < 9 * 1024 * 1024) {
          sent += chunk.length;
          if (!res.write(chunk)) {
            res.once('drain', pump);
            return;
          }
        }
        res.end();
      };
      pump();
    } catch {
      /* socket closed */
    }
  });
  const t = createHttpTransport({ baseUrl: fb.url });
  let r = await t.snapshot();
  // v2.8.22：流式大正文里客户端读够就 abort，Windows 上偶发 fetch failed；重试一次再判。
  if (!r.ok && /fetch failed/i.test(String(r.error || ''))) r = await t.snapshot();
  assert.equal(r.ok, false);
  assert.match(r.error, /响应过大/);
  await fb.close();
});
// v2.7.25（安全审计 B-1）：maint_ticket 是 bearer 凭据。快照以前整份原样给所有
// 读者（面板「复制 JSON」、board_list、HTML 页）⇒ 任何拿 board token 的人都能
// 读到有效写授权。板子现在只把「本机任务的票」还给带 ?machine= 的请求。
test('snapshot 带 machine：请求 URL 追加 ?machine=（B-1 票据只发给本机）', async () => {
  const fb = await startFakeBoard((req, res) => jsonRes(res, 200, { tasks: {} }));
  const t = createHttpTransport({ baseUrl: fb.url, machine: 'worker-1' });
  await snapshotOk(t, fb);
  assert.match(requireLastReq(fb).url, /\?machine=worker-1/);
});

test('snapshot 不带 machine：URL 保持 /api/board（宿主侧不需要票）', async () => {
  const fb = await startFakeBoard((req, res) => jsonRes(res, 200, { tasks: {} }));
  const t = createHttpTransport({ baseUrl: fb.url });
  await snapshotOk(t, fb);
  assert.equal(requireLastReq(fb).url, '/api/board');
});
