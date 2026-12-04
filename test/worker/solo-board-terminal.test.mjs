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
    // R-12 对齐：先建单再 claim
    await call(b.url, '/api/create', 'solo-token-matrix', { task_id: 't1', goal: 'g1', machine: 'GT14' });
    let r = await call(b.url, '/api/claim', 'solo-token-matrix', { task_id: 't1', machine: 'GT14' });
    assert.equal(r.status, 200, 'claim 已建单任务应 200');

    // release 显式 failed
    r = await call(b.url, '/api/release', 'solo-token-matrix', { task_id: 't1', machine: 'GT14', status: 'failed' });
    assert.equal(r.status, 200, 'release failed 应 200');

    // 再 claim failed → 409 task-terminal（FIX-11）
    r = await call(b.url, '/api/claim', 'solo-token-matrix', { task_id: 't1', machine: 'GT14' });
    assert.equal(r.status, 409, 'claim failed 应 409');
    assert.equal(r.json.error, 'task-terminal');

    // release 不带 status → 默认 queued（FIX-11）
    await call(b.url, '/api/create', 'solo-token-matrix', { task_id: 't2', goal: 'g2', machine: 'GT14' });
    await call(b.url, '/api/claim', 'solo-token-matrix', { task_id: 't2', machine: 'GT14' });
    r = await call(b.url, '/api/release', 'solo-token-matrix', { task_id: 't2', machine: 'GT14' });
    assert.equal(r.status, 200, 'release 无 status 应 200');
    assert.equal(r.json.status, 'queued', `缺省应为 queued，实得 ${r.json.status}`);
  } finally {
    await b.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
