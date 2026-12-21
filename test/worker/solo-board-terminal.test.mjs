// FIX-11（2.8.24，P2）：solo 板与 Python 板行为对齐 ——
// claim 拦 failed/blocked；release 缺省 queued。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freeSafePort } from './safe-port.mjs';
import { startSoloBoard } from '../../lib/solo-board.mjs';

async function call(url, p, token, body) {
  const headers = { 'x-board-token': token };
  const init = { method: body === undefined ? 'GET' : 'POST', headers };
  if (body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const r = await fetch(url + p, init);
  let json = null; try { json = await r.json(); } catch { /* ignore */ }
  return { status: r.status, json };
}

test('FIX-11：solo claim 拦 failed 终态 + release 缺省 queued', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-terminal-'));
  const port = await freeSafePort();
  const b = await startSoloBoard({ stateDir: dir, port, token: 'solo-token-matrix' });
  try {
    // Phase B 起 solo /api/create 与 uiCreateTask 共用已知机器校验：先上报身份再建单。
    await call(b.url, '/api/seen', 'solo-token-matrix', { machine: 'worker-1' });
    // R-12 对齐：先建单再 claim
    await call(b.url, '/api/create', 'solo-token-matrix', { task_id: 't1', goal: 'g1', machine: 'worker-1' });
    let r = await call(b.url, '/api/claim', 'solo-token-matrix', { task_id: 't1', machine: 'worker-1' });
    assert.equal(r.status, 200, 'claim 已建单任务应 200');

    // release 显式 failed
    r = await call(b.url, '/api/release', 'solo-token-matrix', { task_id: 't1', machine: 'worker-1', status: 'failed' });
    assert.equal(r.status, 200, 'release failed 应 200');

    // 再 claim failed → 409 task-terminal（FIX-11）
    r = await call(b.url, '/api/claim', 'solo-token-matrix', { task_id: 't1', machine: 'worker-1' });
    assert.equal(r.status, 409, 'claim failed 应 409');
    assert.equal(r.json.error, 'task-terminal');

    // release 不带 status → 默认 queued（FIX-11）
    await call(b.url, '/api/create', 'solo-token-matrix', { task_id: 't2', goal: 'g2', machine: 'worker-1' });
    await call(b.url, '/api/claim', 'solo-token-matrix', { task_id: 't2', machine: 'worker-1' });
    r = await call(b.url, '/api/release', 'solo-token-matrix', { task_id: 't2', machine: 'worker-1' });
    assert.equal(r.status, 200, 'release 无 status 应 200');
    assert.equal(r.json.status, 'queued', `缺省应为 queued，实得 ${r.json.status}`);
  } finally {
    await b.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T9：POST /api/<原型键> 返回 404，且 stderr 不出现 ERR_HTTP_INVALID_STATUS_CODE', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-proto-'));
  const port = await freeSafePort();
  const board = await startSoloBoard({ stateDir: dir, port, token: 'solo-proto-token' });
  const errors = [];
  const origError = console.error;
  console.error = (...args) => errors.push(args.map((x) => String(x)).join(' '));
  try {
    for (const name of ['toString', 'valueOf', 'constructor']) {
      const r = await fetch(`${board.url}/api/${name}`, {
        method: 'POST',
        headers: { 'x-board-token': 'solo-proto-token', 'content-type': 'application/json' },
        body: '{}',
      });
      const json = await r.json();
      assert.equal(r.status, 404, `POST /api/${name} 应为 404，实得 ${r.status}`);
      assert.deepEqual(json, { error: 'not found' }, `POST /api/${name} 响应体应为 not found`);
    }
    assert.equal(
      errors.some((line) => line.includes('ERR_HTTP_INVALID_STATUS_CODE')),
      false,
      '不应写入 ERR_HTTP_INVALID_STATUS_CODE：' + errors.join(' | '),
    );
    assert.equal(
      errors.some((line) => line.includes('[solo-board] internal error')),
      false,
      '不应出现内部错误日志：' + errors.join(' | '),
    );
  } finally {
    console.error = origError;
    await board.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('外审 P1-03：solo untake 不得把终态任务（done/superseded）回滚为 queued', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-untake-'));
  const port = await freeSafePort();
  const b = await startSoloBoard({ stateDir: dir, port, token: 'solo-token-matrix' });
  try {
    await call(b.url, '/api/seen', 'solo-token-matrix', { machine: 'worker-1' });
    await call(b.url, '/api/create', 'solo-token-matrix', { task_id: 't3', goal: 'g3', machine: 'worker-1', dispatch: 'auto' });
    let r = await call(b.url, '/api/take', 'solo-token-matrix', { task_id: 't3', machine: 'worker-1' });
    assert.equal(r.status, 200, 'take 应 200: ' + JSON.stringify(r.json));
    r = await call(b.url, '/api/release', 'solo-token-matrix', { task_id: 't3', machine: 'worker-1', status: 'done' });
    assert.equal(r.status, 200, 'release done 应 200: ' + JSON.stringify(r.json));

    r = await call(b.url, '/api/untake', 'solo-token-matrix', { task_id: 't3', machine: 'worker-1' });
    assert.equal(r.status, 409, '终态任务 untake 应 409，实得 ' + r.status + ' ' + JSON.stringify(r.json));
    assert.match(String(r.json.error), /终态/);

    const board = await call(b.url, '/api/board', 'solo-token-matrix');
    assert.equal(board.json.tasks.t3.status, 'done', '终态不应被 untake 回滚');
  } finally {
    await b.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
