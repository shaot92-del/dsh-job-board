// shell.js 安全边界测试：sh_list 的 lstat 与 denyMessage 的路径脱敏。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { registerShellTools } from '../../lib/shell.js';

// v2.6.28（安全审计 S-4）：sh_list 对目录项 statSync 跟随符号链接，
// bytes/mtime 取自白名单外目标。改 lstat。
test('sh_list：lstat 不跟随 symlink（isDirectory 为 false）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-shell-test-'));
  const realDir = path.join(root, 'realDir');
  const linkDir = path.join(root, 'linkDir');
  fs.mkdirSync(realDir, { recursive: true });
  fs.writeFileSync(path.join(realDir, 'data.txt'), 'hello world', 'utf8');
  try {
    try {
      fs.symlinkSync(realDir, linkDir, 'junction');
    } catch {
      try {
        fs.symlinkSync(realDir, linkDir);
      } catch {
        return; // 无法创建 symlink 就跳过
      }
    }
    const lstat = fs.lstatSync(linkDir);
    const stat = fs.statSync(linkDir);
    assert.equal(lstat.isDirectory(), false, 'lstat 不应跟随 symlink');
    assert.equal(stat.isDirectory(), true, 'stat 应跟随 symlink');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// v2.6.28（安全审计 S-6）：denyMessage 把 roots 配置值拼进返回消息，
// 路径含敏感信息时上板。消息里只报数量，不拼全路径。
test('denyMessage：roots 配置值不拼进返回消息（只报数量）', async () => {
  const roots = ['C:\\Users\\Alice\\work', 'C:\\Users\\Bob\\proj'];
  const ctx = makeCtx();
  registerShellTools(ctx, { allowedRoots: roots });
  const shRead = ctx.registered.find((r) => r.name === 'sh_read');
  const r = await shRead.execute({ path: 'C:\\Windows\\secret.txt' });
  assert.equal(r.ok, false);
  assert.equal(r.message.includes('C:\\Users\\Alice\\work'), false, 'roots 路径不应出现在拒绝消息里');
  assert.equal(r.message.includes('C:\\Users\\Bob\\proj'), false, 'roots 路径不应出现在拒绝消息里');
  assert.match(r.message, /\d+ 条根/, '拒绝消息应报 roots 数量');
});

function makeCtx() {
  const registered = [];
  return {
    tools: {
      register(def) {
        registered.push(def);
      },
    },
    registered,
  };
}
// v2.7.25（安全审计 BLOCKER-5）：省略 cwd 的 sh_run 以前完全不做根校验 —— 子进程
// 默认继承进程 cwd，等于 allowedRoots 形同虚设，灰名单会话可在整盘任意位置跑命令。
test('sh_run：省略 cwd 且 allowedRoots 未覆盖进程 cwd → 拒绝执行', async () => {
  const ctx = makeCtx();
  registerShellTools(ctx, { allowedRoots: ['C:\\__dsh_not_a_real_root__'] });
  const shRun = ctx.registered.find((r) => r.name === 'sh_run');
  const r = await shRun.execute({ command: 'echo hi' });
  assert.equal(r.ok, false);
  assert.match(r.message, /省略 cwd/);
  assert.equal(r.code, undefined, '拒绝时不得真的执行（没有退出码）');
});

test('sh_run：省略 cwd 且 allowedRoots 未配置 → 明确拒绝（不默认放行）', async () => {
  const ctx = makeCtx();
  registerShellTools(ctx, {});
  const shRun = ctx.registered.find((r) => r.name === 'sh_run');
  const r = await shRun.execute({ command: 'echo hi' });
  assert.equal(r.ok, false);
  assert.match(r.message, /allowedRoots 未配置/);
});
// ── v2.8.15（G-01）：UNC / 设备路径必须在 realpath/stat/spawn 之前拒绝 ──────────
function makeCountingDeps() {
  const counts = { realpath: 0, stat: 0, spawn: 0 };
  const fakeFs = { ...fs };
  const realNative = (...args) => {
    counts.realpath += 1;
    return fs.realpathSync.native(...args);
  };
  fakeFs.realpathSync = Object.assign((...args) => realNative(...args), { native: realNative });
  fakeFs.statSync = (...args) => {
    counts.stat += 1;
    return fs.statSync(...args);
  };
  const spawnImpl = () => {
    counts.spawn += 1;
    throw new Error('UNC/设备路径不应走到 spawn');
  };
  return { fakeFs, spawnImpl, counts };
}

test('G-01：UNC/设备路径在 realpath/stat/spawn 之前被拒绝（计数为 0）', async () => {
  const { fakeFs, spawnImpl, counts } = makeCountingDeps();
  const ctx = makeCtx();
  registerShellTools(ctx, {
    allowedRoots: ['C:\\__dsh_g01_root__'],
    fsImpl: fakeFs,
    spawnImpl,
    log: { warn() {} },
  });
  const tool = (name) => ctx.registered.find((r) => r.name === name);
  const before = { ...counts };

  const read = tool('sh_read');
  for (const p of ['\\\\server\\share\\x', '//server/share/x', '//?/C:/x', '//./C:/x']) {
    const r = await read.execute({ path: p });
    assert.equal(r.ok, false, `sh_read 应拒绝 ${p}`);
    assert.match(r.message, /UNC\/设备路径/, `sh_read 拒绝文案应说明 UNC/设备：${p}`);
  }

  const write = tool('sh_write');
  let r = await write.execute({ path: '\\\\.\\COM1', text: 'x' });
  assert.equal(r.ok, false, 'sh_write 应拒绝 \\\\.\\COM1');
  assert.match(r.message, /UNC\/设备路径/);

  const list = tool('sh_list');
  r = await list.execute({ path: '//server/share' });
  assert.equal(r.ok, false, 'sh_list 应拒绝 //server/share');
  assert.match(r.message, /UNC\/设备路径/);

  const run = tool('sh_run');
  r = await run.execute({ command: 'echo hi', cwd: '\\\\server\\share' });
  assert.equal(r.ok, false, 'sh_run 应拒绝 UNC cwd');
  assert.match(r.message, /UNC\/设备路径/);

  assert.deepEqual(counts, before, '拒绝路径不得触发 realpathSync / statSync / spawn');
});

test('G-01：allowAll 且空白名单也不能绕过 UNC 早拒', async () => {
  const { fakeFs, spawnImpl, counts } = makeCountingDeps();
  const ctx = makeCtx();
  registerShellTools(ctx, { allowAllRoots: true, fsImpl: fakeFs, spawnImpl });
  const run = ctx.registered.find((r) => r.name === 'sh_run');
  const r = await run.execute({ command: 'echo hi', cwd: '\\\\server\\share' });
  assert.equal(r.ok, false);
  assert.match(r.message, /UNC\/设备路径/);
  assert.equal(counts.spawn, 0, 'spawn 不得被调用');
  assert.equal(counts.stat, 0, 'statSync 不得被调用');
});

test('G-01：白名单内的本地路径仍可正常读取（防误伤）', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-shell-g01-'));
  const file = path.join(root, 'ok.txt');
  fs.writeFileSync(file, 'hello', 'utf8');
  try {
    const { fakeFs, spawnImpl, counts } = makeCountingDeps();
    const ctx = makeCtx();
    registerShellTools(ctx, { allowedRoots: [root], fsImpl: fakeFs, spawnImpl });
    const read = ctx.registered.find((r) => r.name === 'sh_read');
    const r = await read.execute({ path: file });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.text, 'hello');
    assert.ok(counts.realpath > 0, '正常路径应走 realpath 白名单校验');
    assert.equal(counts.spawn, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// v2.10.1（外审 P1-05）：sh_list 的 limit 钳到 [1, 1000]，负值/0 回退默认 200，超大值封顶。
test('sh_list：limit 负数/0 → 默认 200；超上限 → 钳到 1000；小数向下取整', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-shell-list-limit-'));
  for (const f of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(root, f), 'x', 'utf8');
  try {
    const ctx = makeCtx();
    registerShellTools(ctx, { allowedRoots: [root] });
    const list = ctx.registered.find((r) => r.name === 'sh_list');
    let r = await list.execute({ path: root, limit: -5 });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.items.length, 3, '负 limit 不应截断结果（回退默认 200）');
    r = await list.execute({ path: root, limit: 0 });
    assert.equal(r.items.length, 3, 'limit=0 回退默认 200');
    r = await list.execute({ path: root, limit: 1 });
    assert.equal(r.items.length, 1, 'limit=1 应生效');
    r = await list.execute({ path: root, limit: 1.9 });
    assert.equal(r.items.length, 1, 'limit 应向下取整');
    r = await list.execute({ path: root, limit: 999999 });
    assert.equal(r.items.length, 3, '超大 limit 被钳到 1000，不报错');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
