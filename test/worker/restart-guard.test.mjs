import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const GUARD_PATH = path.join(REPO, 'scripts', 'deploy', 'restart-guard.ps1');
const HAS_PWSH = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], {
  windowsHide: true,
  timeout: 15000,
}).status === 0;
// v2.8.12（外审 A P3-2）：没有 pwsh 的机器（CI/精简容器）跳过而不是失败。
function it(name, fn) {
  test(name, (t) => (HAS_PWSH ? fn() : t.skip('pwsh not found')));
}

function evalGuard(mockCode) {
  const ps = [
    `. '${GUARD_PATH.replace(/'/g, "''")}'`,
    mockCode,
    '$r = Test-RestartInProgress',
    '[PSCustomObject]@{ InProgress = [bool]$r.InProgress; TaskName = $r.TaskName; State = $r.State; Reason = $r.Reason } | ConvertTo-Json -Compress',
  ].join('\n');
  // v2.10.0（外审 P1-10）：显式 -ExecutionPolicy Bypass，避免 Windows PowerShell
  // 默认 Restricted 策略把脚本执行拦成失败（盘古审计在受限环境下 5 例全败）。
  const out = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });
  return JSON.parse(out.trim());
}

it('restart-guard: State=Running -> true', () => {
  const res = evalGuard(`
    function Get-ScheduledTask { param($TaskName) if ($TaskName -eq 'DSHBounceNow') { [PSCustomObject]@{ TaskName = 'DSHBounceNow'; State = 'Running' } } }
    function Get-ScheduledTaskInfo { param($TaskName) $null }
  `);
  assert.equal(res.InProgress, true);
  assert.equal(res.TaskName, 'DSHBounceNow');
});

it('restart-guard: State=Ready, LastRunTime 10 min ago, no NextRunTime -> false', () => {
  const res = evalGuard(`
    function Get-ScheduledTask { param($TaskName) if ($TaskName -eq 'DSHUpgradeSwap') { [PSCustomObject]@{ TaskName = 'DSHUpgradeSwap'; State = 'Ready' } } }
    function Get-ScheduledTaskInfo {
      param($TaskName)
      if ($TaskName -eq 'DSHUpgradeSwap') {
        [PSCustomObject]@{ LastRunTime = (Get-Date).AddMinutes(-10); NextRunTime = $null }
      }
    }
  `);
  assert.equal(res.InProgress, false);
});

it('restart-guard: NextRunTime in 2 min -> true', () => {
  const res = evalGuard(`
    function Get-ScheduledTask { param($TaskName) if ($TaskName -eq 'DSHBounceInline') { [PSCustomObject]@{ TaskName = 'DSHBounceInline'; State = 'Ready' } } }
    function Get-ScheduledTaskInfo {
      param($TaskName)
      if ($TaskName -eq 'DSHBounceInline') {
        [PSCustomObject]@{ LastRunTime = (Get-Date).AddHours(-2); NextRunTime = (Get-Date).AddMinutes(2) }
      }
    }
  `);
  assert.equal(res.InProgress, true);
  assert.equal(res.TaskName, 'DSHBounceInline');
});

it('restart-guard: State=Ready, LastRunTime 3 min ago -> true（窗口内，外审 A P3-1）', () => {
  const res = evalGuard(`
    function Get-ScheduledTask { param($TaskName) if ($TaskName -eq 'DSHBounceNow') { [PSCustomObject]@{ TaskName = 'DSHBounceNow'; State = 'Ready' } } }
    function Get-ScheduledTaskInfo {
      param($TaskName)
      if ($TaskName -eq 'DSHBounceNow') {
        [PSCustomObject]@{ LastRunTime = (Get-Date).AddMinutes(-3); NextRunTime = $null }
      }
    }
  `);
  assert.equal(res.InProgress, true);
  assert.equal(res.TaskName, 'DSHBounceNow');
});

it('restart-guard: Task does not exist -> false', () => {
  const res = evalGuard(`
    function Get-ScheduledTask { param($TaskName) $null }
    function Get-ScheduledTaskInfo { param($TaskName) $null }
  `);
  assert.equal(res.InProgress, false);
});
