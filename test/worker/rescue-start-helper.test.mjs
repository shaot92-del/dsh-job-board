import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { listenSafe } from './safe-port.mjs';
import { stripComment } from '../../scripts/deploy/check-deploy-defaults.mjs';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const HELPER_PATH = path.join(REPO, 'scripts', 'deploy', 'rescue-start-helper.ps1');
const SMOKE_PATH = path.join(REPO, 'scripts', 'rescue-lifecycle-smoke.mjs');
const HAS_PWSH = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], {
  windowsHide: true,
  timeout: 15000,
}).status === 0;

function it(name, fn) {
  test(name, (t) => (HAS_PWSH ? fn(t) : t.skip('pwsh not found')));
}

function psSingleQuote(s) {
  return String(s).replace(/'/g, "''");
}

function runPwshAsync(args, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const child = spawn('pwsh', args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch {}
      reject(new Error(`pwsh timed out after ${timeoutMs}ms: ${stderr || stdout}`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (status) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

async function queryHeartbeatAge({
  status = 200,
  contentType = 'application/json; charset=utf-8',
  body = '',
  machine = 'worker-1',
  host = 'HOST-1',
} = {}) {
  const server = http.createServer((req, res) => {
    if (String(req.url || '').startsWith('/api/board')) {
      res.writeHead(status, {
        'content-type': contentType,
        connection: 'close',
      });
      res.end(body);
      return;
    }
    res.writeHead(404, { connection: 'close' });
    res.end('not found');
  });
  const port = await listenSafe(server);
  try {
    const ps = [
      `. '${psSingleQuote(HELPER_PATH)}' -NoRun`,
      `$age = Get-HeartbeatAge -BoardUrlOverride 'http://127.0.0.1:${port}' -TokenOverride 'unit-test-token' -MachineNameOverride '${psSingleQuote(machine)}' -HostNameOverride '${psSingleQuote(host)}'`,
      '[PSCustomObject]@{ isNull = ($null -eq $age); value = $age } | ConvertTo-Json -Compress',
    ].join('\n');
    const r = await runPwshAsync(
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      20000,
    );
    assert.equal(r.status, 0, `pwsh exited ${r.status}: ${r.stderr || r.stdout}`);
    return JSON.parse(String(r.stdout || '').trim());
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

it('rescue-helper: 静态契约 — 使用 Invoke-WebRequest + JsonDocument，绝不返回 99999，支持 DryRun 隔离', async () => {
  const src = fs.readFileSync(HELPER_PATH, 'utf8');
  assert.match(src, /Invoke-WebRequest/);
  assert.match(src, /System\.Text\.Json\.JsonDocument/);
  const codeOnly = src.split('\n').map(stripComment).join('\n');
  assert.doesNotMatch(codeOnly, /Invoke-RestMethod/);
  assert.doesNotMatch(codeOnly, /\breturn\s+99999\b/);
  assert.doesNotMatch(codeOnly, /\b99999\b/);
  const dryIdx = src.indexOf('if ($DryRun)');
  const stopIdx = src.indexOf('Stop-Process');
  assert.ok(dryIdx > 0 && stopIdx > dryIdx, 'Stop-Process 前必须有 if ($DryRun) 保护');

  const ast = await runPwshAsync([
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    `$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${psSingleQuote(HELPER_PATH)}', [ref]$null, [ref]$e); if ($e.Count -gt 0) { $e | ForEach-Object { Write-Error $_.Message }; exit 1 }`,
  ], 15000);
  assert.equal(ast.status, 0, `pwsh AST parse failed: ${ast.stderr || ast.stdout}`);
});

it('rescue-helper: 大小写重复键容错并取最新 last_seen（不因首条陈旧 break）', async () => {
  const nowSec = Math.floor(Date.now() / 1000);

  // Case A: 无关大小写重复键 + 目标机先旧后新
  const bodyA = `{"machines":{"maint-up-NODE1":{"last_seen":10},"maint-up-node1":{"last_seen":20},"WORKER-1":{"last_seen":100},"worker-1":{"last_seen":${nowSec - 5}}}}`;
  const resA = await queryHeartbeatAge({ body: bodyA, machine: 'worker-1', host: 'HOST-A' });
  assert.equal(resA.isNull, false, JSON.stringify(resA));
  assert.notEqual(resA.value, 99999);
  assert.ok(resA.value >= 0 && resA.value <= 30, `expected fresh age, got ${JSON.stringify(resA)}`);

  // Case B: 先新后旧 + 第三条 last_seen 为 null
  const bodyB = `{"machines":{"worker-1":{"last_seen":${nowSec - 4}},"WORKER-1":{"last_seen":100},"Worker-1":{"last_seen":null}}}`;
  const resB = await queryHeartbeatAge({ body: bodyB, machine: 'worker-1', host: 'HOST-B' });
  assert.equal(resB.isNull, false, JSON.stringify(resB));
  assert.notEqual(resB.value, 99999);
  assert.ok(resB.value >= 0 && resB.value <= 30, `expected fresh age, got ${JSON.stringify(resB)}`);

  // Case C: 浮点时间戳 last_seen
  const bodyC = `{"machines":{"WORKER-1":{"last_seen":${nowSec - 12.75}}}}`;
  const resC = await queryHeartbeatAge({ body: bodyC, machine: 'worker-1', host: 'HOST-C' });
  assert.equal(resC.isNull, false, JSON.stringify(resC));
  assert.notEqual(resC.value, 99999);
  assert.ok(resC.value >= 10 && resC.value <= 35, `expected float age ~12..35, got ${JSON.stringify(resC)}`);
});

it('rescue-helper: 缺失目标机或 machines 缺失/非对象一律 fail-closed 返回 null（绝不返回 99999）', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const cases = [
    ['target missing', `{"machines":{"other-node":{"last_seen":${nowSec}}}}`],
    ['machines empty', '{"machines":{}}'],
    ['machines key missing', '{}'],
    ['machines null', '{"machines":null}'],
    ['machines array', '{"machines":[]}'],
    ['machines string', '{"machines":"bad"}'],
    ['last_seen zero', '{"machines":{"worker-1":{"last_seen":0}}}'],
    ['last_seen string', '{"machines":{"worker-1":{"last_seen":"invalid"}}}'],
  ];
  for (const [label, body] of cases) {
    const res = await queryHeartbeatAge({ body, machine: 'worker-1', host: 'HOST-MISS' });
    assert.equal(res.isNull, true, `${label}: expected null, got ${JSON.stringify(res)}`);
    assert.notEqual(res.value, 99999, `${label}: must never return 99999`);
  }
});

it('rescue-helper: 非法 JSON / HTML / HTTP 500 响应一律 fail-closed 返回 null（绝不返回 99999）', async () => {
  const cases = [
    ['truncated json', 200, 'application/json', '{"machines":{"worker-1":'],
    ['html body', 200, 'text/html', '<html>502 Bad Gateway</html>'],
    ['empty body', 200, 'application/json', ''],
    ['top-level array', 200, 'application/json', '[]'],
    ['http 500', 500, 'application/json', '{"error":"boom"}'],
  ];
  for (const [label, status, contentType, body] of cases) {
    const res = await queryHeartbeatAge({ status, contentType, body, machine: 'worker-1', host: 'HOST-BAD' });
    assert.equal(res.isNull, true, `${label}: expected null, got ${JSON.stringify(res)}`);
    assert.notEqual(res.value, 99999, `${label}: must never return 99999`);
  }
});

it('rescue-helper: 目标机真实陈旧时仍返回准确过期秒数（>= 180）', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const body = `{"machines":{"worker-1":{"last_seen":${nowSec - 300}}}}`;
  const res = await queryHeartbeatAge({ body, machine: 'worker-1', host: 'HOST-STALE' });
  assert.equal(res.isNull, false, JSON.stringify(res));
  assert.ok(res.value >= 290 && res.value <= 330, `expected age in [290, 330], got ${JSON.stringify(res)}`);
});

test('rescue-lifecycle-smoke: 强制 DryRun 与隔离目标配置保护（绝不指向真实 DeepSeek Harness）', () => {
  const src = fs.readFileSync(SMOKE_PATH, 'utf8');
  for (const required of ['-DryRun', '-TargetProcessName', '-ConfigPath', '-LogDir', 'verifyHelperIsolation', 'beforePids', 'afterPids']) {
    assert.ok(src.includes(required), `rescue-lifecycle-smoke.mjs 缺少隔离保护项：${required}`);
  }
  const guardIdx = src.indexOf('verifyHelperIsolation(');
  const regIdx = src.indexOf('Register-ScheduledTask');
  assert.ok(guardIdx > 0 && regIdx > guardIdx, 'fail-closed 隔离预检必须早于 Register-ScheduledTask');
  assert.match(src, /dsh-rescue-smoke-dummy-/);
});
