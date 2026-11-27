import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureManifest, verifyInstall, MANIFEST_NAME } from '../../lib/install-manifest.js';

function makeDir(version = '2.8.10') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb-em-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', version }), 'utf8');
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'lib/index.js'), 'export const x = 1;', 'utf8');
  return dir;
}

test('ensureManifest: 缺失 -> rebuilt', () => {
  const dir = makeDir('2.8.10');
  const r = ensureManifest({ dir, fsImpl: fs });
  assert.equal(r.ok, true);
  assert.equal(r.action, 'rebuilt');
  assert.equal(fs.existsSync(path.join(dir, MANIFEST_NAME)), true);
});

test('ensureManifest: 版本不符 -> kept，verifyInstall 仍报 ok:false', () => {
  const dir = makeDir('2.8.10');
  fs.writeFileSync(
    path.join(dir, MANIFEST_NAME),
    JSON.stringify({ version: '1.0.0', generatedAt: '2026-01-01T00:00:00.000Z', files: [] }),
    'utf8',
  );
  const r = ensureManifest({ dir, fsImpl: fs });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'manifest-version-mismatch');
  assert.equal(r.action, 'kept');
  const v = verifyInstall({ dir, fsImpl: fs });
  assert.equal(v.ok, false);
});

test('ensureManifest: 坏 JSON -> kept', () => {
  const dir = makeDir('2.8.10');
  fs.writeFileSync(path.join(dir, MANIFEST_NAME), '{not-valid-json', 'utf8');
  const r = ensureManifest({ dir, fsImpl: fs });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'manifest-invalid');
  assert.equal(r.action, 'kept');
});

test('ensureManifest: 写失败 -> 返回 ok:false，不抛异常', () => {
  const dir = makeDir('2.8.10');
  const badFs = {
    ...fs,
    existsSync: () => false,
    writeFileSync: () => {
      throw new Error('EACCES');
    },
  };
  const r = ensureManifest({ dir, fsImpl: badFs });
  assert.equal(r.ok, false);
  assert.equal(r.action, 'rebuild-failed', '重建写入失败必须与「既有清单保留」区分（外审 Gemini V2 P2-1）');
});
