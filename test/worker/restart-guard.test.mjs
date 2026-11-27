import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const GUARD_PATH = path.join(REPO, 'scripts', 'deploy', 'restart-guard.ps1');

function evalGuard(mockCode) {
  const ps = [
    `. '${GUARD_PATH.replace(/'/g, "''")}'`,
    mockCode,
    '$r = Test-RestartInProgress',
    '[PSCustomObject]@{ InProgress = [bool]$r.InProgress; TaskName = $r.TaskName; State = $r.State; Reason = $r.Reason } | ConvertTo-Json -Compress',
  ].join('\n');
  const out = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });
  return JSON.parse(out.trim());
}

test('restart-guard: State=Running -> true', () => {
  const res = evalGuard(`
    function Get-ScheduledTask { param($TaskName) if ($TaskName -eq 'DSHBounceNow') { [PSCustomObject]@{ TaskName = 'DSHBounceNow'; State = 'Running' } } }
    function Get-ScheduledTaskInfo { param($TaskName) $null }
  `);
  assert.equal(res.InProgress, true);
  assert.equal(res.TaskName, 'DSHBounceNow');
});

test('restart-guard: State=Ready, LastRunTime 10 min ago, no NextRunTime -> false', () => {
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

test('restart-guard: NextRunTime in 2 min -> true', () => {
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

test('restart-guard: Task does not exist -> false', () => {
  const res = evalGuard(`
    function Get-ScheduledTask { param($TaskName) $null }
    function Get-ScheduledTaskInfo { param($TaskName) $null }
  `);
  assert.equal(res.InProgress, false);
});
