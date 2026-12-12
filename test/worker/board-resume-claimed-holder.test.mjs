import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import * as indexMod from '../../lib/index.js';
import { listenSafe } from './safe-port.mjs';

const { apply } = indexMod;

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
  });
}

test('LOG-02：isResumeClaimOwner 仅认同一 INSTANCE_HOLDER，不把 worker 认领（taker 空、holder=worker）误当本机', () => {
  assert.equal(typeof indexMod.isResumeClaimOwner, 'function', 'lib/index.js 必须导出 isResumeClaimOwner');
  const fn = indexMod.isResumeClaimOwner;
  const alias = (s) => String(s || '').trim().toLowerCase();
  const me = 'host#1234-abc123';

  assert.equal(fn({ holder: me, taker: '' }, me, 'host', alias), true);
  assert.equal(fn({ holder: 'host/9999-worker01', taker: '' }, me, 'host', alias), false);
  assert.equal(fn({ holder: '', taker: '' }, me, 'host', alias), false);
  assert.equal(fn({ holder: '', taker: 'HOST' }, me, 'host', alias), true);
  assert.equal(fn({ holder: '', taker: 'GT14' }, me, 'host', alias), false);
});

test('LOG-02 端到端：journal=claimed 且板上由同机 worker 认领（taker 空、holder=worker）时，下一轮 dispatch 不补发', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-log02-state-'));
  const idDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-log02-id-'));
  const prevState = process.env.DSH_TEAM_STATE_DIR;
  const prevId = process.env.DSH_TEAM_IDENTITY_DIR;
  process.env.DSH_TEAM_STATE_DIR = stateDir;
  process.env.DSH_TEAM_IDENTITY_DIR = idDir;

  const dispatches = [];
  const takes = [];
  const boardSrv = http.createServer(async (req, res) => {
    const u = (req.url || '').split('?')[0];
    if (req.method === 'GET' && u === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'GET' && u === '/api/board') {
      const nowSec = Math.floor(Date.now() / 1000);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        now: nowSec,
        updated: nowSec,
        machines: { host: { online: true, last_seen: nowSec } },
        tasks: {
          't-log02-worker': {
            status: 'claimed',
            dispatch: 'auto',
            mode: 'agent',
            machine: 'host',
            goal: 'do work once',
            taker: '',
            holder: 'host/9999-worker01',
            remote_id: '',
            lease_until: nowSec + 600,
            updated_at: nowSec,
          },
        },
        events: [],
      }));
      return;
    }
    if (req.method === 'POST' && u === '/api/take') {
      takes.push(await readJsonBody(req));
      res.writeHead(409, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'already claimed by worker' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });

  const hubSrv = http.createServer(async (req, res) => {
    const u = (req.url || '').split('?')[0];
    if (req.method === 'GET' && u === '/api/remote-agent/ui/nodes') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        nodes: [{ nodeId: 'host', machine: 'host', online: true, caps: {} }],
      }));
      return;
    }
    if (req.method === 'GET' && u === '/api/remote-agent/ui/tasks') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, tasks: [] }));
      return;
    }
    if (req.method === 'POST' && u === '/api/remote-agent/ui/dispatch') {
      const body = await readJsonBody(req);
      dispatches.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, taskId: 'rem-dup-1' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });

  await listenSafe(boardSrv);
  await listenSafe(hubSrv);
  const boardUrl = `http://127.0.0.1:${boardSrv.address().port}`;
  const hubOrigin = `http://127.0.0.1:${hubSrv.address().port}`;
  const boardTag = crypto.createHash('sha1').update(boardUrl).digest('hex').slice(0, 8);
  const journalPath = path.join(stateDir, `dispatch-journal-host-${boardTag}.json`);
  fs.writeFileSync(journalPath, JSON.stringify([{
    taskId: 't-log02-worker',
    nodeId: 'host',
    machine: 'host',
    goal: 'do work once',
    mode: 'agent',
    workspace: '',
    phase: 'claimed',
    holder: '',
    attempts: 1,
    firstAt: Date.now(),
    at: Date.now(),
  }]), 'utf8');

  const ctx = {
    tools: { register: () => () => {} },
    webServer: {
      register: () => () => {},
      getOrigin: () => hubOrigin,
    },
    get: () => null,
    effect: () => {},
    logger: { info() {}, warn() {}, error() {} },
  };
  const cleanup = apply(ctx, {
    boardUrl,
    token: 'tok-log02',
    machine: 'host',
    dispatchRole: 'owner',
    autoDispatch: true,
    dispatchTickMs: 200,
    workerMode: 'off',
    timeoutMs: 2000,
    writeTimeoutMs: 2000,
    petImage: '',
  });

  try {
    await new Promise((r) => setTimeout(r, 550));
    assert.equal(dispatches.length, 0, `worker 已持有的任务不得补发重派，实得 dispatches=${JSON.stringify(dispatches)}`);
    assert.equal(takes.length, 0, `worker 已持有的任务也不应抢 take，实得 takes=${JSON.stringify(takes)}`);
  } finally {
    cleanup();
    boardSrv.close();
    hubSrv.close();
    if (prevState === undefined) delete process.env.DSH_TEAM_STATE_DIR;
    else process.env.DSH_TEAM_STATE_DIR = prevState;
    if (prevId === undefined) delete process.env.DSH_TEAM_IDENTITY_DIR;
    else process.env.DSH_TEAM_IDENTITY_DIR = prevId;
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(idDir, { recursive: true, force: true });
  }
});
