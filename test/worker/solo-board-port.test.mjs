// R-00（2.8.24，P1）：solo 板端口必须避开 undici/浏览器 blocked port。
// 复刻 safe-port 的列表（lib 不能依赖 test 目录），系统分配或显式指定命中都要自动改绑。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startSoloBoard } from '../../lib/solo-board.mjs';

const BLOCKED = new Set([6000, 6566, 6697, 10080]);
const isBlocked = (p) => !Number.isFinite(p) || p < 1024 || (p >= 6665 && p <= 6669) || BLOCKED.has(p);

test('R-00：连续起 20 次 solo 板，端口均不在 blocked 列表且 /api/health 200', async () => {
  for (let i = 0; i < 20; i += 1) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-port-'));
    const b = await startSoloBoard({ stateDir: dir, port: 0, token: 'p' + i + '-' + 'x'.repeat(8) });
    try {
      assert.equal(isBlocked(b.port), false, `第 ${i} 次分到 blocked 端口 ${b.port}`);
      const r = await fetch(b.url + '/api/health');
      assert.equal(r.status, 200, `第 ${i} 次 health 应 200，实得 ${r.status}`);
    } finally {
      await b.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('R-00：显式指定 blocked 端口(6566)会被自动改绑到非 blocked 端口', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-port-'));
  const b = await startSoloBoard({ stateDir: dir, port: 6566, token: 'blocked-' + 'y'.repeat(8) });
  try {
    assert.equal(isBlocked(b.port), false, `应改绑到非 blocked 端口，实得 ${b.port}`);
    const r = await fetch(b.url + '/api/health');
    assert.equal(r.status, 200);
  } finally {
    await b.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
