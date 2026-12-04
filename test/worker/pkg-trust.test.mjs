// R-05 / FIX-06（2.8.24，P2）：升级包 sha 信任。
// 显式传 trustedPackages：无白名单→pkg-untrusted；sha 不符→pkg-sha-mismatch；相符→放行。
// 不传（undefined）保持旧行为（host-pkgdir.test 依赖）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pickLatestTarball } from '../../lib/index.js';

test('R-05：trustedPackages 无白名单拒 / sha 不符拒 / sha 相符放行', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-trust-'));
  try {
    const name = 'wfcj-dsh-job-board-9.9.9.tgz';
    const content = Buffer.from('fake-tarball-content-v9.9.9');
    fs.writeFileSync(path.join(dir, name), content);
    const sha = crypto.createHash('sha256').update(content).digest('hex');

    let r = pickLatestTarball(dir, {});
    assert.equal(r.ok, false, '空白名单应拒绝');
    assert.equal(r.error, 'pkg-untrusted');

    r = pickLatestTarball(dir, { '9.9.9': 'deadbeef'.repeat(8) });
    assert.equal(r.ok, false, 'sha 不符应拒绝');
    assert.equal(r.error, 'pkg-sha-mismatch');

    r = pickLatestTarball(dir, { '9.9.9': sha });
    assert.equal(r.ok, true, 'sha 相符应放行');
    assert.equal(r.sha, sha);
    assert.equal(r.version, '9.9.9');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
