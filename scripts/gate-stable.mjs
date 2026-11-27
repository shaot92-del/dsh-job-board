#!/usr/bin/env node
// gate:stable — 连续跑 N 次 `npm run gate`，任何一次非 0 即失败。
//
// 为什么需要它：flaky 测试的定义就是「单次必过、并发多次才暴露」。把单次 634/634
// 当放行标准，和 flaky 的性质天然不相容。这个脚本把「可重复性」变成可执行检查。
//
// 用法：
//   npm run gate:stable            # 默认 3 次
//   GATE_STABLE_RUNS=5 npm run gate:stable
// 日志落在系统临时目录，失败时打印尾部，成功时只打印摘要。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const runs = Math.max(1, Number(process.env.GATE_STABLE_RUNS || 3));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = path.join(os.tmpdir(), `dsh-gate-stable-${stamp}`);
fs.mkdirSync(outDir, { recursive: true });

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const results = [];

for (let i = 1; i <= runs; i++) {
  const logPath = path.join(outDir, `gate-${i}.log`);
  const started = Date.now();
  process.stdout.write(`[gate:stable] run ${i}/${runs} ... `);
  const r = spawnSync(npm, ['run', 'gate'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${r.stdout || ''}${r.stderr || ''}`;
  fs.writeFileSync(logPath, output, 'utf8');
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const ok = r.status === 0;
  results.push({ i, ok, code: r.status, seconds, logPath });
  process.stdout.write(`${ok ? 'ok' : `FAIL (exit ${r.status})`} ${seconds}s\n`);
  if (!ok) {
    const tail = output.trim().split('\n').slice(-30).join('\n');
    process.stderr.write(`\n--- gate run ${i} tail ---\n${tail}\n--- log: ${logPath} ---\n`);
    break;
  }
}

const failed = results.find((x) => !x.ok);
const summary = {
  runs: results.length,
  ok: !failed,
  logs: outDir,
  results: results.map(({ i, ok, code, seconds }) => ({ run: i, ok, code, seconds })),
};
process.stdout.write(`[gate:stable] ${JSON.stringify(summary)}\n`);
if (failed) {
  process.stderr.write(`[gate:stable] FAILED at run ${failed.i}; logs: ${outDir}\n`);
  process.exit(1);
}
