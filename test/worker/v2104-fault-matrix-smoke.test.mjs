// Issue #10-5 行为级回归：重写后的内置 Worker 故障矩阵已接入默认 smoke/CI，并真实跑通。
// 直接执行 scripts/dispatch-recovery-smoke.mjs（自包含：临时状态目录 + 本地回环 HTTP + 真实 tools/board_server.py），
// 验证退出码、关键矩阵项确实出现、无 FAIL/SKIP 伪装。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'dispatch-recovery-smoke.mjs');

function probePython(cmd, args = []) {
  try {
    const r = spawnSync(cmd, [...args, '-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 });
    return r.status === 0 && String(r.stdout || '').trim() === '3';
  } catch { return false; }
}
function findPython() {
  const custom = String(process.env.DSH_PYTHON || '').trim();
  if (custom) return probePython(custom);
  const cands = process.platform === 'win32'
    ? [['python', []], ['python3', []], ['py', ['-3']]]
    : [['python3', []], ['python', []]];
  return cands.some(([cmd, args]) => probePython(cmd, args));
}
const PY_OK = findPython();

test('FAULT-WIRING-01 smoke-all 默认列表包含 dispatch-recovery-smoke 且无 SKIP 项', () => {
  const r = spawnSync(process.execPath, ['scripts/smoke-all.mjs', '--list'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const out = String(r.stdout || '');
  assert.match(out, /^run\s+dispatch-recovery-smoke\s+node scripts\/dispatch-recovery-smoke\.mjs$/m, `--list 输出：\n${out}`);
  assert.doesNotMatch(out, /^skip\s+dispatch-recovery-smoke/m);
  const src = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'smoke-all.mjs'), 'utf8');
  assert.match(src, /const SKIP = \[\]/, 'smoke-all 不应再保留长期 SKIP 列表');
});

test('FAULT-WIRING-02 CI workflow 真实执行故障矩阵（不再是 echo SKIP 占位）', () => {
  const wf = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'plugcheck.yml'), 'utf8');
  assert.match(wf, /^\s*run: node scripts\/dispatch-recovery-smoke\.mjs\s*$/m, 'plugcheck.yml 必须真实运行 dispatch-recovery-smoke');
  assert.doesNotMatch(wf, /dispatch-recovery-smoke \(skipped/);
  assert.doesNotMatch(wf, /run:\s*echo\s+"SKIP dispatch-recovery-smoke/);
  const smokeSrc = fs.readFileSync(SCRIPT, 'utf8');
  // 去掉块注释/整行注释后检查可执行代码：不读取 GP_ACCEPT_FIXTURES、没有 SKIP 分支。
  const codeOnly = smokeSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
  assert.doesNotMatch(codeOnly, /GP_ACCEPT_FIXTURES/, '故障矩阵必须自包含，不依赖 GP_ACCEPT_FIXTURES');
  assert.doesNotMatch(codeOnly, /\bSKIP\b/, '故障矩阵不得以 SKIP 跳过必需项');
  for (const file of ['README.md', path.join('docs', 'operator-playbook.md')]) {
    const doc = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
    assert.ok(doc.includes('dispatch-recovery-smoke') || doc.includes('故障矩阵'), `${file} 应记录故障矩阵事实`);
  }
});

test('FAULT-MATRIX-01 故障矩阵真实运行：全部 PASS、0 FAIL、关键项齐全', { skip: !PY_OK && 'python 不可用' }, () => {
  const r = spawnSync(process.execPath, [SCRIPT], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 240000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GP_ACCEPT_FIXTURES: '' },
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  assert.equal(r.status, 0, `故障矩阵退出码 ${r.status}\n${out.split('\n').slice(-25).join('\n')}`);
  const m = out.match(/dispatch-recovery-smoke: (\d+)\/(\d+) PASS, (\d+) FAIL/);
  assert.ok(m, `缺少汇总行：\n${out.split('\n').slice(-15).join('\n')}`);
  const pass = Number(m[1]);
  const total = Number(m[2]);
  assert.equal(m[3], '0');
  assert.equal(pass, total);
  assert.ok(pass >= 100, `矩阵项不应萎缩（实际 ${pass}）`);
  assert.doesNotMatch(out, /^(?:FAIL|SKIP) /m);
  const requiredFragments = [
    '[solo] T1 claim 发放单调 lease_epoch',
    '[solo] T4 attach 后旧 Worker 无 epoch 延迟 mark 被拒',
    '[solo] T4 旧协议 caps 上报被记录',
    '[solo] S2 严格模式：旧协议（无 protocol）claim → 409 legacy-worker-disabled',
    '[solo] M4 过期旧 attempt 被新协议 Worker 接管',
    '[python] T1 旧 epoch 延迟 mark → 409 lease-epoch-stale',
    '[python] T2 attach 递增轮换 lease_epoch',
    '[python] S2 严格模式：旧协议（无 protocol）claim → 409 legacy-worker-disabled',
    '[python] M6 无 holder 的过期回收/延迟写',
    '[worker] W1 双 Worker 并发抢占只有一个赢得 claim',
    '[worker] W2 claim 响应丢失：对账发现板端已由本实例持有并立即恢复执行',
    '[worker] W3 attach 接管后旧 Worker 心跳被 409 拒绝并立即停止本地执行',
    '[worker] W4 板端不可达：结果先落持久 pending outbox',
    '[worker] W4 重启后新进程继续补写 pending outbox',
    '[worker] W5 ACK 丢失后重试拿到板端幂等确认',
    '[worker] W6 重启后保守标 blocked(agent-stale-unknown)',
    '[worker/python] 新协议 Worker 对 tools/board_server.py 完整交付',
    '[journal] J1 TTL 过期清理 claim+outbox 与 payload',
    '[journal] J2 payload 只含白名单字段',
    '[journal] J3 损坏 journal 隔离为 .corrupt-*',
    '[journal] J4 journal 路径不可写',
    '[solo] T5 双调度器并发 take 只有一个赢得占位',
    '[solo] T5 当前 epoch 交付 done 后 remote_id 绑定不丢失',
    '[python] T5 双调度器并发 take 只有一个赢得占位',
    '[python] T5 当前 epoch 交付 done 后 remote_id 绑定不丢失',
    '[worker] W7 暂停（#8 drain）生效：暂停期间不认领新排队任务',
    '[worker] W7 暂停期间已有 pending outbox 照常补写送达',
    '[worker] W7 resume 后恢复认领并交付剩余排队任务',
    '[journal] J5 同机不同 workerId 使用不同 journal 文件',
    '[journal] J6 #9 多身份持久化文件隔离',
  ];
  for (const frag of requiredFragments) {
    assert.ok(out.includes(frag), `矩阵缺少预期项：${frag}`);
  }
});
