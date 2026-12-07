// FIX-05（2.8.24，P2）：exec approvalMode=auto 只放行 execAutoAllowlist 内脚本；
// 以及 normalizeConfig 对 execAutoAllowlist 的归一化。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isAutoAllowlisted } from '../../lib/worker/exec-runner.js';
import { normalizeConfig } from '../../lib/worker/config.js';

test('FIX-05：execAutoAllowlist 前缀命中放行、表外拒绝、空表拒绝', () => {
  // GitHub runner 的 os.tmpdir() 可能是 8.3 短路径（C:\Users\RUNNER~1\...），而
  // isAutoAllowlisted() 对白名单项做 realpath；两侧必须同为长路径才能比较，否则
  // CI 上会误报“目录内脚本应命中”。生产路径由 checkScriptAccess() 先 realpath。
  // 必须用 realpathSync.native：Win32 才按 OS 语义展开 8.3 短名（CI runner 的
  // C:\Users\RUNNER~1\...）；JS 版 realpathSync 会把短名原样返回，与生产
  // checkScriptAccess() 内部使用的 native 结果不一致。
  const real = fs.realpathSync.native || fs.realpathSync;
  const dir = real(fs.mkdtempSync(path.join(os.tmpdir(), 'exec-auto-')));
  try {
    const rp = fs.realpathSync.native || fs.realpathSync;
    let re = '';
    try { re = rp(dir) || ''; } catch (e) { re = 'ERR ' + e.message; }
    console.log('DIAG ' + JSON.stringify({ node: process.version, platform: process.platform, tmp: os.tmpdir(), tmpReal: fs.realpathSync(os.tmpdir()), dir, re, enter: process.env.GITHUB_ACTIONS || '' }));
  } catch (e) { console.log('DIAGFAIL ' + e.message); }
  try {
    const inside = path.join(dir, 'job.ps1');
    assert.equal(isAutoAllowlisted(inside, [dir]), true, '目录内脚本应命中');
    assert.equal(isAutoAllowlisted(path.join(real(os.tmpdir()), 'outside-xyz.ps1'), [dir]), false, '目录外脚本不应命中');
    assert.equal(isAutoAllowlisted(inside, []), false, '空表必须拒绝（fail closed）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FIX-05：normalizeConfig 归一化 execAutoAllowlist（含嵌套 worker 块）', () => {
  const abs = path.join(os.tmpdir(), 'auto-root');
  const cfg = normalizeConfig({ worker: { approvalMode: 'auto', execAutoAllowlist: [abs] } }).config;
  assert.ok(Array.isArray(cfg.execAutoAllowlist), 'execAutoAllowlist 应为数组');
  assert.ok(cfg.execAutoAllowlist.length >= 1, '应保留绝对路径项');
});
