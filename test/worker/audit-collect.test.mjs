// scripts/audit-collect.mjs 行为级回归测试：
// 验证 >1 MiB 大 diff 不因默认 maxBuffer ENOBUFS 静默变空，且 git 失败一律 fail-closed 抛错。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GIT_MAX_BUFFER,
  collectScopeChangedFiles,
  collectScopeDiff,
  gitGit,
} from '../../scripts/audit-collect.mjs';

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-audit-collect-${prefix}-`));
}

function runGit(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function makeLargeDiffRepo() {
  const dir = makeTmpDir('bigdiff');
  runGit(dir, ['init']);
  runGit(dir, ['config', 'user.email', 'test@example.com']);
  runGit(dir, ['config', 'user.name', 'Test User']);
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  const bigFile = path.join(dir, 'lib', 'big-fixture.js');
  fs.writeFileSync(bigFile, '// base\n', 'utf8');
  runGit(dir, ['add', '.']);
  runGit(dir, ['commit', '-m', 'base']);

  // 生成 >1.3 MiB 的真实 diff（超过 Node execFileSync 默认 1 MiB maxBuffer）
  const lines = ['// SENTINEL_START_AUDIT_COLLECT'];
  for (let i = 0; i < 22000; i += 1) {
    lines.push(`export const line_${i} = '${String(i).padStart(6, '0')}_abcdefghijklmnopqrstuvwxyz0123456789';`);
  }
  lines.push('// SENTINEL_END_AUDIT_COLLECT');
  fs.writeFileSync(bigFile, `${lines.join('\n')}\n`, 'utf8');
  runGit(dir, ['add', '.']);
  runGit(dir, ['commit', '-m', 'large change']);
  return dir;
}

test('AUDIT-COLLECT-01: 大 diff（>1 MiB）下 collectScopeDiff/gitGit 不因 ENOBUFS 变空，超限时抛错而非吞成空串', () => {
  assert.ok(GIT_MAX_BUFFER >= 64 * 1024 * 1024, `GIT_MAX_BUFFER 应至少 64 MiB，实得 ${GIT_MAX_BUFFER}`);
  const repo = makeLargeDiffRepo();
  try {
    const files = collectScopeChangedFiles(repo, 'HEAD~1', ['lib']);
    assert.deepEqual(files, ['lib/big-fixture.js']);

    const diff = collectScopeDiff(repo, 'HEAD~1', ['lib']);
    assert.ok(Buffer.byteLength(diff, 'utf8') > 1200 * 1024, `大 diff 不得被截断或变空，实得 ${Buffer.byteLength(diff, 'utf8')} B`);
    assert.ok(diff.includes('SENTINEL_START_AUDIT_COLLECT'), '大 diff 应包含起始标记');
    assert.ok(diff.includes('SENTINEL_END_AUDIT_COLLECT'), '大 diff 应包含末尾标记');

    // 显式注入极小 maxBuffer，确认 ENOBUFS 会抛错而不是静默返回空串
    assert.throws(
      () => gitGit(['diff', '--unified=0', 'HEAD~1...HEAD', '--', 'lib'], { cwd: repo, maxBuffer: 1024 }),
      (err) => {
        assert.ok(err instanceof Error);
        assert.match(String(err.message || '') + ' ' + String(err.code || ''), /ENOBUFS|maxBuffer/i);
        return true;
      },
    );
  } finally {
    try { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* ignore Windows git handle delay */ }
  }
});

test('AUDIT-COLLECT-02: git 失败（非 git 目录 / 无效 ref / 非零退出）必须抛错并带诊断，不得静默返回空串', () => {
  const nonGit = makeTmpDir('nongit');
  const repo = makeTmpDir('badref');
  try {
    // 1. 非 git 目录执行 rev-parse 必须抛错
    assert.throws(
      () => gitGit(['rev-parse', 'HEAD'], { cwd: nonGit }),
      (err) => {
        assert.ok(err instanceof Error);
        assert.ok(err.message.includes('git rev-parse HEAD'), `错误消息应含命令名：${err.message}`);
        return true;
      },
    );

    // 2. 合法 git 仓但无效 ref，collectScopeDiff 必须抛错
    runGit(repo, ['init']);
    runGit(repo, ['config', 'user.email', 'test@example.com']);
    runGit(repo, ['config', 'user.name', 'Test User']);
    fs.writeFileSync(path.join(repo, 'README.md'), '# hi\n', 'utf8');
    runGit(repo, ['add', '.']);
    runGit(repo, ['commit', '-m', 'init']);

    assert.throws(
      () => collectScopeDiff(repo, 'nonexistent-base-ref-999', ['README.md']),
      /git diff .* 失败/,
    );
  } finally {
    try { fs.rmSync(nonGit, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* ignore Windows temp delay */ }
    try { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* ignore Windows git handle delay */ }
  }
});
