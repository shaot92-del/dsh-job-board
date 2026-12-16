// 维护通道票据 CLI（scripts/maint-ticket.mjs）的 --task-id 必填回归测试（REL-24-03）。
//
// 背景：CLI 以前未传 --task-id 时会用默认值 `maint-<base36>` 当 ticket.taskId，
// 而 lib/worker/maint-ticket.js 校验 ticket.taskId 必须严格等于板上任务 id（bd-xxxx）
// ⇒ 按文档不传 --task-id 签出的票永远被 maint-ticket-task-mismatch 拒绝（2.8.25 只改了 help）。
// 修法只在 CLI 层：不传就退出码 2，库层 signGoal 的默认值保持不动。
//
// 这里走真实 CLI 子进程（spawnSync），签名密钥在 os.tmpdir() 现场生成，不读真实私钥、不联网。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CLI = path.join(ROOT, 'scripts', 'maint-ticket.mjs');
const PAYLOAD = { verb: 'config-set', set: { shellTimeoutMs: 60000 } };

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  });
}

/** 临时目录 + 现场生成的密钥 + 合法 payload，返回后由各用例自行清理。 */
function prepare() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maint-cli-taskid-'));
  const keyFile = path.join(dir, 'maint-key.json');
  const payloadFile = path.join(dir, 'goal.json');
  fs.writeFileSync(payloadFile, JSON.stringify(PAYLOAD), 'utf8');
  const kg = runCli(['keygen', '--out', keyFile]);
  assert.equal(kg.status, 0, `keygen 必须成功，实际 ${kg.status}；stderr=${kg.stderr}`);
  return { dir, keyFile, payloadFile };
}

test('CLI sign：未传 --task-id → exit 2 且 stderr 要求显式 --task-id（REL-24-03）', () => {
  const { dir, keyFile, payloadFile } = prepare();
  try {
    const r = runCli(['sign', '--key', keyFile, '--payload', payloadFile, '--machine', 'worker-1']);
    assert.equal(r.status, 2, `未传 --task-id 必须 exit 2，实际 ${r.status}；stdout=${r.stdout}；stderr=${r.stderr}`);
    assert.ok(
      r.stderr.includes('必须显式 --task-id'),
      `stderr 必须包含「必须显式 --task-id」，实际：${r.stderr}`,
    );
    // 错误里要说明原因：默认自动生成的 taskId 与板上任务 id 不匹配 → 票据会被拒。
    assert.match(r.stderr, /自动生成的 taskId/);
    assert.match(r.stderr, /不匹配/);
    assert.match(r.stderr, /拒绝/);
    assert.equal(r.stdout.trim(), '', '拒绝签发时不应往 stdout 输出任务书');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI sign --task-id task-x → exit 0，verify --goal 通过（REL-24-03）', () => {
  const { dir, keyFile, payloadFile } = prepare();
  try {
    const goalFile = path.join(dir, 'signed.txt');
    const sign = runCli([
      'sign',
      '--key', keyFile,
      '--payload', payloadFile,
      '--machine', 'worker-1',
      '--task-id', 'task-x',
      '--out', goalFile,
    ]);
    assert.equal(sign.status, 0, `带 --task-id 必须 exit 0，实际 ${sign.status}；stderr=${sign.stderr}`);
    assert.ok(fs.existsSync(goalFile), '--out 应写出任务书文件');
    assert.ok(fs.readFileSync(goalFile, 'utf8').includes('ticket='), '任务书末行必须是 ticket=');

    // 按文档的验票方式：--goal 指向刚签出的任务书（verify 走真实 CLI，不带内存对象）。
    const verify = runCli(['verify', '--key', keyFile, '--goal', goalFile, '--machine', 'worker-1']);
    assert.equal(
      verify.status,
      0,
      `verify 必须 exit 0，实际 ${verify.status}；stdout=${verify.stdout}；stderr=${verify.stderr}`,
    );
    const parsed = JSON.parse(verify.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.ticket.taskId, 'task-x', '票据必须绑定显式给出的 taskId');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
