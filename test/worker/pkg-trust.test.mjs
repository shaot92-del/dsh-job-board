// R-05 / FIX-06（2.8.24，P2）：升级包 sha 信任。
// v2.10.0（外审 P0-02）：trustedPackages fail-closed。
// 未配置 trustedPackages（含空对象）→ pkg-trust-unset；无白名单命中→pkg-untrusted；
// sha 不符→pkg-sha-mismatch；相符→放行；显式 allowUntrustedPackages:true → 放行（兼容旧行为）。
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

    let r = pickLatestTarball(dir);
    assert.equal(r.ok, false, '不传 trustedPackages 应拒绝（fail-closed）');
    assert.equal(r.error, 'pkg-trust-unset');

    r = pickLatestTarball(dir, {});
    assert.equal(r.ok, false, '空白名单应拒绝');
    assert.equal(r.error, 'pkg-trust-unset');

    r = pickLatestTarball(dir, {}, { allowUntrustedPackages: true });
    assert.equal(r.ok, true, '显式 allowUntrustedPackages 才放行');

    r = pickLatestTarball(dir, null, { allowUntrustedPackages: true });
    assert.equal(r.ok, true, '显式 allowUntrustedPackages 才放行（null 白名单）');

    r = pickLatestTarball(dir, { '8.8.8': sha });
    assert.equal(r.ok, false, '白名单里没有该版本应拒绝');
    assert.equal(r.error, 'pkg-untrusted');

    r = pickLatestTarball(dir, {});
    assert.equal(r.ok, false, '空白名单应拒绝');
    assert.equal(r.error, 'pkg-trust-unset');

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
