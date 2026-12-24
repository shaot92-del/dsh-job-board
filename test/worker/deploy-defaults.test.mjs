import test from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cmdByteProblems,
  cmdScriptReferences,
  checkDeployDir,
  checkShare,
  hardcodedPackageHits,
  DEFAULT_SHARE,
  MIRRORED_SCRIPTS,
  RESTART_SCRIPTS,
  stripComment,
} from '../../scripts/deploy/check-deploy-defaults.mjs';

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `deploy-check-${tag}-`));
}

// stripComment 是「按行」实现；整份文件直接传进去会在第一条注释处被截断。
const stripAll = (text) => String(text).split('\n').map(stripComment).join('\n');

test('stripComment：引号里的 # 不算注释，引号外才算', () => {
  assert.equal(stripComment('$a = "x#y" # tail'), '$a = "x#y" ');
  assert.equal(stripComment("Join-Path $HERE 'a#b.tgz'"), "Join-Path $HERE 'a#b.tgz'");
  assert.equal(stripComment('  # 整行注释'), '  ');
});

test('hardcodedPackageHits：代码里的硬编码被抓到，注释与块注释放过', () => {
  const text = [
    '# 以前这里硬编码 wfcj-dsh-job-board-2.7.14.tgz',
    '<#',
    '示例：-Tarball ...\\wfcj-dsh-job-board-2.7.19.tgz',
    '#>',
    "  $Tarball = Join-Path $HERE 'wfcj-dsh-job-board-2.7.19.tgz'",
    "  $Tarball = Join-Path $HERE 'wfcj-dsh-job-board-2.8.0.tgz'",
  ].join('\n');
  const hits = hardcodedPackageHits(text);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].line, 5);
  assert.equal(hits[0].match, 'wfcj-dsh-job-board-2.7.19.tgz');
  assert.equal(hits[1].line, 6);
});

test('cmdByteProblems：CRLF+ASCII 通过；bare-LF 与非 ASCII 都报错', () => {
  assert.deepEqual(cmdByteProblems(Buffer.from('@echo off\r\necho hi\r\n', 'latin1')), []);
  const lf = cmdByteProblems(Buffer.from('@echo off\necho hi\n', 'latin1'));
  assert.ok(lf.some((m) => m.includes('bare-LF')));
  const cn = cmdByteProblems(Buffer.from('@echo off\r\necho 中文\r\n', 'utf8'));
  assert.ok(cn.some((m) => m.includes('非 ASCII')));
});

test('cmdScriptReferences：字面量 .ps1 引用被提取（%PS1% 变量名不含 .ps1，不计）', () => {
  const refs = cmdScriptReferences('pwsh -File "%PS1%" -Yes\r\npowershell -File "rollback-worker-1.ps1"\r\n');
  assert.deepEqual(refs, ['rollback-worker-1.ps1']);
});

test('checkDeployDir：硬编码包名与 LF 版 cmd 都判失败，干净目录通过', () => {
  const dir = tmpDir('deploy');
  fs.writeFileSync(
    path.join(dir, 'upgrade-worker.ps1'),
    "if (-not $Tarball) { $Tarball = Join-Path $HERE 'wfcj-dsh-job-board-2.7.19.tgz' }\n",
    'utf8',
  );
  fs.writeFileSync(path.join(dir, 'bad.cmd'), '@echo off\necho hi\n', 'latin1');
  const bad = checkDeployDir(dir);
  assert.equal(bad.errors.length, 2, bad.errors.join(' | '));
  assert.ok(bad.errors.some((m) => m.includes('硬编码包名')));
  assert.ok(bad.errors.some((m) => m.includes('bare-LF')));

  const clean = tmpDir('deploy-clean');
  fs.writeFileSync(
    path.join(clean, 'upgrade-worker.ps1'),
    "$cands = Get-ChildItem -LiteralPath $HERE | Where-Object { $_.Name -match '^wfcj-dsh-job-board-\\d+\\.\\d+\\.\\d+\\.(tgz|zip)$' }\n",
    'utf8',
  );
  fs.writeFileSync(path.join(clean, 'ok.cmd'), '@echo off\r\necho ok\r\n', 'latin1');
  assert.deepEqual(checkDeployDir(clean).errors, []);
});

test('checkShare：镜像不一致 / TGZ 不存在 / PS1 与调用不一致都判失败', () => {
  const root = tmpDir('share');
  const repo = path.join(root, 'repo');
  const share = path.join(root, 'share');
  fs.mkdirSync(path.join(repo, 'scripts', 'deploy'), { recursive: true });
  fs.mkdirSync(share, { recursive: true });
  for (const name of MIRRORED_SCRIPTS) {
    fs.writeFileSync(path.join(repo, 'scripts', 'deploy', name), 'repo\n', 'utf8');
  }
  fs.writeFileSync(path.join(share, 'upgrade-worker.ps1'), 'share-different\n', 'utf8');
  fs.writeFileSync(path.join(share, 'install-agent-worker.ps1'), 'repo\n', 'utf8');
  fs.writeFileSync(path.join(share, 'wfcj-dsh-job-board-2.8.0.tgz'), 'tgz', 'latin1');
  fs.writeFileSync(
    path.join(share, 'prep-upgrade-280.cmd'),
    '@echo off\r\nset "TGZ=%HERE%missing-9.9.9.tgz"\r\nset "PS1=%HERE%upgrade-worker.ps1"\r\npwsh -File "%HERE%rollback-worker-1.ps1"\r\n',
    'latin1',
  );
  const res = checkShare(share, repo);
  assert.ok(res.errors.some((m) => m.includes('share 与仓库不一致：upgrade-worker.ps1')));
  assert.ok(res.errors.some((m) => m.includes('TGZ 指向不存在的文件')));
  assert.ok(res.errors.some((m) => m.includes('与 echo 的 PS1')));
});

test('checkShare：一致时通过，旧版本包给 warning；share 不存在时显式报错', () => {
  const root = tmpDir('share-ok');
  const repo = path.join(root, 'repo');
  const share = path.join(root, 'share');
  fs.mkdirSync(path.join(repo, 'scripts', 'deploy'), { recursive: true });
  fs.mkdirSync(share, { recursive: true });
  for (const name of MIRRORED_SCRIPTS) {
    const body = name === 'upgrade-worker.ps1' ? '# uses restart-dsh-once.ps1\n' : 'same\n';
    fs.writeFileSync(path.join(repo, 'scripts', 'deploy', name), body, 'utf8');
    fs.writeFileSync(path.join(share, name), body, 'utf8');
  }
  for (const name of RESTART_SCRIPTS) {
    fs.writeFileSync(path.join(repo, 'scripts', 'deploy', name), 'restarter\n', 'utf8');
    fs.writeFileSync(path.join(share, name), 'restarter\n', 'utf8');
  }
  fs.writeFileSync(path.join(share, 'wfcj-dsh-job-board-2.8.0.tgz'), 'tgz', 'latin1');
  fs.writeFileSync(path.join(share, 'wfcj-dsh-job-board-2.7.9.tgz'), 'old', 'latin1');
  fs.writeFileSync(
    path.join(share, 'prep-upgrade-280.cmd'),
    '@echo off\r\nset "TGZ=%HERE%wfcj-dsh-job-board-2.7.9.tgz"\r\nset "PS1=%HERE%upgrade-worker.ps1"\r\npwsh -File "%PS1%" -Tarball "%TGZ%"\r\n',
    'latin1',
  );
  const res = checkShare(share, repo);
  assert.deepEqual(res.errors, []);
  assert.ok(res.warnings.some((m) => m.includes('目录里最新是 wfcj-dsh-job-board-2.8.0.tgz')));

  const missing = checkShare(path.join(root, 'nope'), repo);
  assert.ok(missing.errors.some((message) => /共享目录不存在/.test(message)));
});

test('共享盘路径：默认不含机器路径；未设置只 SKIP，显式目录不存在才报错', () => {
  assert.equal(DEFAULT_SHARE, '');
  const unset = checkShare('');
  assert.deepEqual(unset.errors, []);
  assert.ok(unset.notes.some((message) => /SKIP DSH_SHARE_DIR 未设置/.test(message)));
  assert.ok(!unset.errors.some((message) => /L:\\/.test(message)));

  const explicitMissing = checkShare('D:\\definitely-not-exists-share');
  assert.ok(explicitMissing.errors.some((message) => /共享目录不存在/.test(message)));
});

test('PowerShell share defaults：使用 DSH_SHARE_DIR，unset 有独立错误码且报告只去 share env', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const install = fs.readFileSync(path.join(root, 'scripts', 'install-board.ps1'), 'utf8');
  assert.match(install, /\[string\]\$TargetRoot\s*=\s*\$env:DSH_SHARE_DIR/);
  assert.match(install, /DSH_SHARE_DIR is not set/);
  assert.match(install, /exit 6/);
  const allowlist = fs.readFileSync(path.join(root, 'scripts', 'deploy', 'enable-exec-allowlist.ps1'), 'utf8');
  assert.match(allowlist, /\$env:DSH_SHARE_DIR/);
  assert.match(allowlist, /\$report = Join-Path \$env:TEMP/);
  assert.match(allowlist, /\$diagDir = Join-Path \$shareDir '_diag'/);
  assert.match(allowlist, /report copy skipped: DSH_SHARE_DIR is not set/);
  assert.doesNotMatch(stripComment(allowlist), /[A-Za-z]:\\\\_diag/i);
});

// ── 2.8.0 自伤事故回归：干跑把自己 DSH 杀掉、重启不可预期 ─────────────────
test('升级脚本：DryRun 绝不停 DSH，默认用计划任务重启器自动拉起（2026-11-24 事故）', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const up = fs.readFileSync(path.join(here, '..', '..', 'scripts', 'deploy', 'upgrade-worker.ps1'), 'utf8');
  const ins = fs.readFileSync(path.join(here, '..', '..', 'scripts', 'deploy', 'install-agent-worker.ps1'), 'utf8');

  const insDry = ins.indexOf('if ($DryRun) {');
  const insStop = ins.indexOf('Stop-Process -Force');
  assert.ok(insDry > 0, 'installer 必须有 DryRun 分支');
  assert.ok(insStop > 0, 'installer 应只剩一处 Stop-Process（-StopDsh）');
  assert.ok(insDry < insStop, 'DryRun 的 return 必须早于 Stop-Process（否则干跑会杀 DSH）');
  assert.match(ins.slice(insDry, insDry + 500), /return/);

  assert.match(up, /if \(-not \$DryRun\) \{ \$instArgs \+= '-StopDsh' \}/);

  const step5 = up.indexOf("Step 5 '");
  assert.ok(step5 > 0);
  const tail = up.slice(step5);
  const dryAt = tail.indexOf('if ($DryRun)');
  assert.ok(dryAt >= 0, 'Step 5 必须先判 DryRun');
  assert.ok(dryAt < tail.indexOf('restart-dsh-once.ps1'), 'DryRun 守卫必须早于重启器调用');
  // v2.8.0 热修：恢复 2.6.x 的计划任务重启器；绝不再用「会随 DSH 一起死」的内联 helper 兜底
  assert.match(tail, /restart-dsh-once\.ps1/, 'Step 5 必须走 restart-dsh-once.ps1（计划任务）');
  assert.ok(!/jb-restart-/.test(tail), 'Step 5 不得再生成内联重启助手（会随 DSH 一起被杀）');
  assert.ok(!/if \(-not \$Restart\)/.test(tail), '-Restart 语义已改为默认自动重启');
  assert.match(tail, /-NoRestart/);

  for (const name of ['restart-dsh-once.ps1', 'restart-dsh-helper.ps1']) {
    assert.ok(fs.existsSync(path.join(here, '..', '..', 'scripts', 'deploy', name)), `${name} 必须随仓库分发`);
  }
});

test('安装脚本：包自动选择必须在 Die 定义之后，且 -SkipPackage 不需要包', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const ins = fs.readFileSync(path.join(here, '..', '..', 'scripts', 'deploy', 'install-agent-worker.ps1'), 'utf8');
  const dieAt = ins.indexOf('function Die(');
  const pickAt = ins.indexOf('if (-not $SkipPackage -and -not $Tarball)');
  assert.ok(dieAt > 0 && pickAt > dieAt, '默认选包块应在函数定义之后（否则报 Die is not recognized）');
  assert.match(ins, /-SkipPackage/);
});
test('checkShare：缺重启器或 upgrade-worker 未接重启器 → 必须报错（2026-11-24 事故防复发）', () => {
  const repo = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
  const share = tmpDir('share-norestart');
  // 照抄仓库里的两份镜像脚本，但故意不复制重启器
  for (const name of MIRRORED_SCRIPTS) {
    fs.copyFileSync(path.join(repo, 'scripts', 'deploy', name), path.join(share, name));
  }
  fs.writeFileSync(path.join(share, 'wfcj-dsh-job-board-2.8.0.tgz'), 'x');
  let res = checkShare(share, repo);
  assert.ok(res.errors.some((e) => /缺少重启器/.test(e)), '缺重启器必须报错');

  // 补上重启器后，再稿掉 upgrade-worker 里的重启器调用 → 仍必须报错
  for (const name of ['restart-dsh-once.ps1', 'restart-dsh-helper.ps1']) {
    fs.copyFileSync(path.join(repo, 'scripts', 'deploy', name), path.join(share, name));
  }
  const up = path.join(share, 'upgrade-worker.ps1');
  fs.writeFileSync(up, fs.readFileSync(up, 'utf8').replace(/restart-dsh-once\.ps1/g, 'restart-nope.ps1'));
  res = checkShare(share, repo);
  assert.ok(res.errors.some((e) => /未引用 restart-dsh-once\.ps1/.test(e)), '未接重启器必须报错');
});

test('repair-team-block：会补 team 块、绝不杀进程、重启只走计划任务（worker-1 事故防复发）', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dir = path.join(here, '..', '..', 'scripts', 'deploy');
  const ps = fs.readFileSync(path.join(dir, 'repair-team-block.ps1'), 'utf8');
  assert.match(ps, /- id: team/, '必须能生成 team 块');
  assert.match(ps, /workerMode: 'on'/, '默认开 workerMode（否则板子上任务永远 queued）');
  assert.match(ps, /dsh-team/, '从 ~/.dsh/dsh-team/config.json 取 token/boardUrl/machine');
  assert.ok(!/Stop-Process/.test(stripComment(ps)), '修复脚本不得自己 Stop-Process（DSH 会被自伤）');
  assert.match(ps, /restart-dsh-once\.ps1/, '重启只走计划任务重启器');
  const buf = fs.readFileSync(path.join(dir, 'repair-team-block.cmd'));
  assert.deepEqual(cmdByteProblems(buf), [], '.cmd 必须 CRLF + 纯 ASCII（cmd.exe 会吃 LF）');
  assert.match(buf.toString('ascii'), /set "PS=%~dp0repair-team-block\.ps1"/, '.cmd 的 PS 变量必须指向 repair-team-block.ps1');
  assert.match(buf.toString('ascii'), /-File "%PS%"/, '.cmd 必须把 PS 交给 pwsh/powershell -File');
  // -FixDep：本地没有对应版本包时，通过 DSH_SHARE_DIR 从共享盘复制。
  assert.match(ps, /Find-PackageCopy/, '-FixDep 要能在多个目录里找包');
  assert.match(ps, /\$env:DSH_SHARE_DIR/, '共享盘目录必须来自环境变量');
  // v2.8.9（外审 R-14）：默认不开 agent —— 只写 workerMode，agent 三键要 -OpenAgent
  assert.match(ps, /\[switch\]\$OpenAgent\b/, '要显式 -OpenAgent 才写 agent 三键');
  assert.ok(/if \(\$OpenAgent\)/.test(ps), 'New-TeamBlock 的 agent 三键必须在 $OpenAgent 分支里');
  const fixDep = fs.readFileSync(path.join(dir, 'fix-dep.cmd'));
  assert.deepEqual(cmdByteProblems(fixDep), [], 'fix-dep.cmd 必须 CRLF + 纯 ASCII');
  assert.match(fixDep.toString('ascii'), /-FixDep/, 'fix-dep.cmd 必须带 -FixDep');
  assert.ok(!/-Restart/.test(fixDep.toString('ascii')), 'fix-dep.cmd 不得重启 DSH（只改依赖）');
});
test('restart-dsh-once：计划任务动作必须 -WindowStyle Hidden（否则每次重启闪一个 pwsh 窗口）', () => {
  const ps = fs.readFileSync(new URL('../../scripts/deploy/restart-dsh-once.ps1', import.meta.url), 'utf8')
  const m = /New-ScheduledTaskAction[^\n]*/.exec(ps)
  assert.ok(m, '必须注册计划任务')
  assert.match(m[0], /-WindowStyle Hidden/, '动作里要关闭窗口')
})
test('deploy: 救援看门狗按板子心跳判定存活（不是进程名）', () => {
  const ps = fs.readFileSync(new URL('../../scripts/deploy/rescue-start-helper.ps1', import.meta.url), 'utf8')
  assert.match(ps, /Get-HeartbeatAge/)
  assert.match(ps, /api\/board/)
  assert.match(ps, /last_seen/)
  assert.match(ps, /heartbeat stale/)
  const killAt = ps.indexOf('Stop-Process')
  const ageAt = ps.indexOf('last_seen')
  assert.ok(ageAt > 0 && killAt > ageAt, '必须先读心跳、再决定是否杀进程')
  assert.match(ps, /confirmed dead/)
  const guardAt = ps.indexOf('Test-RestartInProgress')
  assert.ok(guardAt > 0, '必须先判断是否正在重启（DSHBounce/DSHBounceNow/DSHUpgradeSwap/DSHBounceInline）再杀进程')
  assert.ok(killAt > guardAt, '重启窗口判定必须早于 Stop-Process')
  assert.match(ps, /restart-guard\.ps1/, 'v2.8.10：看门狗应 dot-source restart-guard.ps1')
  assert.match(ps, /\.InProgress/, 'v2.8.10：判据是运行态 .InProgress，不是任务是否存在')
  // v2.8.12（外审 A P1-A）：看门狗在循环前注销自己所属任务会被 Task Scheduler 终止，
  // 60 秒复查永远到不了 —— 2.8.10 的 guard 修复在生产路径上不可达。
  assert.doesNotMatch(ps, /Unregister-ScheduledTask -TaskName 'DSHRescueStart'/, '看门狗不得注销自己所属的计划任务')
  assert.match(ps, /GuardMissing/, '缺 restart-guard 时必须 fail-closed（Reason=GuardMissing）')
  assert.ok(MIRRORED_SCRIPTS.includes('restart-guard.ps1'), 'restart-guard.ps1 必须参与共享盘同步比对')
  const guard = fs.readFileSync(new URL('../../scripts/deploy/restart-guard.ps1', import.meta.url), 'utf8')
  for (const name of ['DSHBounceNow', 'DSHBounce', 'DSHUpgradeSwap', 'DSHBounceInline']) {
    assert.match(guard, new RegExp(name), `restart-guard 必须覆盖 ${name}`)
  }
  assert.match(guard, /stateStr\s+-eq\s+'Running'/, '运行态必须是 Running 才算在重启')
  assert.match(guard, /LastRunTime/, '刚跑完的窗口也要算在重启')
  assert.match(guard, /NextRunTime/, '即将触发的窗口也要算在重启')
  const arm = fs.readFileSync(new URL('../../scripts/deploy/arm-rescue.ps1', import.meta.url), 'utf8')
  assert.match(arm, /DSHRescueStart/)
  assert.match(arm, /RESCUE-ARMED/)
  assert.match(arm, /-WindowStyle Hidden/, '计划任务里的看门狗必须隐藏窗口（用户报过黑窗）')
  assert.doesNotMatch(stripAll(arm), /Start-ScheduledTask/)
})
test('restart-dsh-once：不再立即 Start，只保留 2 分钟触发器（F-10）', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const ps = stripAll(fs.readFileSync(path.join(root, 'scripts', 'deploy', 'restart-dsh-once.ps1'), 'utf8'));
  assert.match(ps, /AddMinutes\(2\)/);
  assert.doesNotMatch(ps, /Start-ScheduledTask/);
});

test('repair/fix-allowlist：默认保留人工审批，-OpenAgentAuto 才放 auto（F-11）', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const repair = fs.readFileSync(path.join(root, 'scripts', 'deploy', 'repair-team-block.ps1'), 'utf8');
  assert.match(repair, /\[switch\]\$OpenAgentAuto/);
  assert.match(repair, /if \(\$OpenAgentAuto\) \{ 'auto' \} else \{ 'manual' \}/);
  const fix = fs.readFileSync(path.join(root, 'scripts', 'deploy', 'fix-allowlist.ps1'), 'utf8');
  assert.match(fix, /\[switch\]\$OpenAgentAuto/);
  assert.match(fix, /else \{ 'manual' \}/);
});

test('fix-allowlist：子缩进从实际子行推导，4 空格 YAML 不再删键（外审 A P2-A）', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const fix = fs.readFileSync(path.join(root, 'scripts', 'deploy', 'fix-allowlist.ps1'), 'utf8');
  assert.match(fix, /\$cfgChildIndent/, 'config 子缩进必须推导');
  assert.match(fix, /\$wChildIndent/, 'worker 子缩进必须推导');
  assert.match(fix, /\$wStep/, '重建 worker 时必须用推导出的步长');
  assert.doesNotMatch(fix, /Get-Children \$lines \(\$cfgIdx \+ 1\) \$end \(\$cfgIndent \+ 2\)/, '不得写死 cfgIndent+2');
});


test('arm-rescue：注册后自检契约（VerifySeconds / VERIFIED / UNVERIFIED / exit 3）', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const arm = stripAll(fs.readFileSync(path.join(root, 'scripts', 'deploy', 'arm-rescue.ps1'), 'utf8'));
  assert.match(arm, /\[int\]\$VerifySeconds = 20/, '必须有 -VerifySeconds 参数');
  assert.match(arm, /RESCUE-VERIFIED/);
  assert.match(arm, /RESCUE-UNVERIFIED/);
  assert.match(arm, /exit 3/, '自检失败必须用退出码 3');
  assert.doesNotMatch(arm, /Unregister-ScheduledTask -TaskName 'DSHRescueStart'/, 'P1-A 不得回归：helper 不得自注销任务');
});

test('F-01：四个预览脚本对 YAML 凭据统一脱敏，fix-allowlist 日志先脱敏再落盘', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const files = [
    'scripts/deploy/fix-allowlist.ps1',
    'scripts/deploy/repair-team-block.ps1',
    'scripts/deploy/install-agent-worker.ps1',
    'scripts/set-team-config.ps1',
  ];
  for (const rel of files) {
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.match(source, /function Redact-YamlLine/ , `${rel} 必须提供 YAML 脱敏函数`);
    assert.match(source, /privateKeyB64/ , `${rel} 必须覆盖私钥字段`);
    // v2.8.15（G-02）：多行块标量 / 列表项必须有 Redact-YamlText
    assert.match(source, /function Redact-YamlText\(\[string\[\]\]\$lines\)/, `${rel} 必须提供多行脱敏函数`);
  }
  const fix = fs.readFileSync(path.join(root, files[0]), 'utf8');
  assert.match(fix, /function Say\(\[string\]\$m\) \{ \$m = Redact-Text \$m; Write-Host \$m; \$log\.Add\(\$m\) \}/);
  assert.match(fix, /\[IO\.File\]::WriteAllText\(\$report, \$text/);
  assert.match(fs.readFileSync(path.join(root, files[1]), 'utf8'), /foreach \(\$line in \(Redact-YamlText @\(\$block -split '[^']+'\)\)\) \{ Say \$line \}/);
  assert.match(fs.readFileSync(path.join(root, files[2]), 'utf8'), /foreach \(\$line in \(Redact-YamlText @\(\$r\.Lines\)\)\) \{ Say \('\s*' \+ \$line\) \}/);
  assert.match(fs.readFileSync(path.join(root, files[3]), 'utf8'), /Redact-YamlText \$last/);
  // v2.8.15（G-02）：Warn/Die 也必须走脱敏，不能只盖 Say
  const install = fs.readFileSync(path.join(root, files[2]), 'utf8');
  assert.match(install, /function Warn\(\$msg\) \{ Write-Host \(Redact-Text \(\[string\]\$msg\)\) -ForegroundColor Yellow \}/);
  assert.match(install, /function Die\(\$msg\) \{ Write-Host \("ERROR: " \+ \(Redact-Text \(\[string\]\$msg\)\)\) -ForegroundColor Red; exit 1 \}/);
  // v2.8.15（G-02）：repair 的 Problems 报告也必须整体脱敏
  const repair = fs.readFileSync(path.join(root, files[1]), 'utf8');
  assert.match(repair, /\$safeLines = Redact-YamlText \$flat/);
  assert.match(repair, /\$script:Problems\.Add\(\$safe\)/);
  const installBoard = fs.readFileSync(path.join(root, 'scripts', 'install-board.ps1'), 'utf8');
  assert.match(installBoard, /token: \{0\} 枚/);
  assert.doesNotMatch(installBoard, /首枚前缀|Substring\(0,\s*6/);
});

test('F-01：fix-allowlist DryRun stdout 与报告均不含 token 明文', (t) => {
  const probe = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return t.skip('pwsh 不可用');
  const root = path.resolve(import.meta.dirname, '..', '..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-allow-redact-'));
  const profile = path.join(temp, 'profile');
  fs.mkdirSync(profile);
  const secret = '0123456789abcdef0123456789abcdef01234567';
  fs.writeFileSync(path.join(profile, 'cordis.patch.yml'), [
    'plugins:',
    '  - id: team',
    '    config:',
    `      token: '${secret}'`,
    "      boardUrl: 'http://127.0.0.1:8965'",
    "      machine: 'test-machine'",
    '      worker:',
    '        agentEnabled: true',
    '        agentAllowlist:',
    '          - id: old',
    "            titlePrefix: 'old'",
    '',
  ].join('\n'), 'utf8');
  const script = path.join(root, 'scripts', 'deploy', 'fix-allowlist.ps1');
  const run = spawnSync('pwsh', ['-NoProfile', '-File', script, '-DryRun', '-ProfileDir', profile], {
    encoding: 'utf8', env: { ...process.env, TEMP: temp, TMP: temp }, timeout: 20000,
  });
  assert.equal(run.status, 1, `${run.stderr}\n${run.stdout}`); // 默认预览不算修复成功，仍以 1 退出
  const reports = fs.readdirSync(temp).filter((name) => /^fix-allowlist-.*\.txt$/.test(name)).sort();
  assert.ok(reports.length, '必须生成 dry-run 报告');
  const report = fs.readFileSync(path.join(temp, reports.at(-1)), 'utf8');
  assert.ok(!run.stdout.includes(secret), 'stdout 泄漏明文 token');
  assert.ok(!report.includes(secret), '报告泄漏明文 token');
  assert.ok(run.stdout.includes('<redacted>') && report.includes('<redacted>'));
});
// v2.8.15（G-02）：`token: |` 的后续缩进行、`- token: SECRET` 以前只被单行规则漏过。
test('G-02：fix-allowlist 多行 token 块在 DryRun stdout 与报告均打码', (t) => {
  const probe = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return t.skip('pwsh 不可用');
  const root = path.resolve(import.meta.dirname, '..', '..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-allow-multiline-'));
  const profile = path.join(temp, 'profile');
  fs.mkdirSync(profile);
  const secret = 'BLOCK_SECRET_4f9c2b7e';
  fs.writeFileSync(path.join(profile, 'cordis.patch.yml'), [
    'plugins:',
    '  - id: team',
    '    config:',
    '      token: |',
    `        ${secret}`,
    "      boardUrl: 'http://127.0.0.1:8965'",
    "      machine: 'test-machine'",
    '      worker:',
    '        agentEnabled: true',
    '        agentAllowlist:',
    '          - id: old',
    "            titlePrefix: 'old'",
    '',
  ].join('\n'), 'utf8');
  const script = path.join(root, 'scripts', 'deploy', 'fix-allowlist.ps1');
  const run = spawnSync('pwsh', ['-NoProfile', '-File', script, '-DryRun', '-ProfileDir', profile], {
    encoding: 'utf8', env: { ...process.env, TEMP: temp, TMP: temp }, timeout: 20000,
  });
  assert.equal(run.status, 1, `${run.stderr}\n${run.stdout}`);
  const reports = fs.readdirSync(temp).filter((name) => /^fix-allowlist-.*\.txt$/.test(name)).sort();
  assert.ok(reports.length, '必须生成 dry-run 报告');
  const report = fs.readFileSync(path.join(temp, reports.at(-1)), 'utf8');
  assert.ok(!run.stdout.includes(secret), '多行 token 块从 stdout 泄漏');
  assert.ok(!report.includes(secret), '多行 token 块从报告泄漏');
  assert.ok(run.stdout.includes('<redacted>') && report.includes('<redacted>'));
});

test('G-03：块标量与列表项凭据在预览/报告/worker 键列表脱敏，写盘原值保留', (t) => {
  const probe = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return t.skip('pwsh 不可用');
  const root = path.resolve(import.meta.dirname, '..', '..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-allow-block-scalar-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const profile = path.join(temp, 'profile');
  fs.mkdirSync(profile);
  const secrets = [
    'SECRET-BLOCK-A',
    'SECRET-BLOCK-B',
    'SECRET-BLOCK-C',
    'SECRET-BLOCK-D',
    'SECRET-BLOCK-E',
  ];
  const patch = path.join(profile, 'cordis.patch.yml');
  fs.writeFileSync(patch, [
    'plugins:',
    '  - id: team',
    '    config:',
    "      token: 'profile-token'",
    "      boardUrl: 'http://127.0.0.1:8965'",
    "      machine: 'test-machine'",
    '      worker:',
    '        env:',
    '          - token: |',
    `              ${secrets[0]}`,
    '          - token: |-',
    `              ${secrets[1]}`,
    '          - token: |2-',
    `                ${secrets[2]}`,
    '          - password: >-',
    `              ${secrets[3]}`,
    '          - secret: >2',
    `                ${secrets[4]}`,
    '        agentEnabled: true',
    '        agentAllowlist:',
    '          - id: old',
    "            titlePrefix: 'old'",
    '',
  ].join('\n'), 'utf8');
  const script = path.join(root, 'scripts', 'deploy', 'fix-allowlist.ps1');
  const dry = spawnSync('pwsh', ['-NoProfile', '-File', script, '-DryRun', '-ProfileDir', profile], {
    encoding: 'utf8', env: { ...process.env, TEMP: temp, TMP: temp }, timeout: 20000,
  });
  assert.equal(dry.status, 1, `${dry.stderr}\n${dry.stdout}`);
  const readLatestReport = () => {
    const reports = fs.readdirSync(temp).filter((name) => /^fix-allowlist-.*\.txt$/.test(name)).sort();
    assert.ok(reports.length, '必须生成报告');
    return fs.readFileSync(path.join(temp, reports.at(-1)), 'utf8');
  };
  const dryReport = readLatestReport();
  for (const secret of secrets) {
    assert.ok(!dry.stdout.includes(secret), `DryRun stdout 泄漏 ${secret}:\n${dry.stdout}`);
    assert.ok(!dryReport.includes(secret), `DryRun 报告泄漏 ${secret}`);
  }
  assert.match(dry.stdout, /worker children:/);
  assert.match(dry.stdout, /preserved worker keys:/);

  const force = spawnSync('pwsh', ['-NoProfile', '-File', script, '-Force', '-ProfileDir', profile], {
    encoding: 'utf8', env: { ...process.env, TEMP: temp, TMP: temp }, timeout: 20000,
  });
  assert.equal(force.status, 0, `${force.stderr}\n${force.stdout}`);
  const forcedReport = readLatestReport();
  for (const secret of secrets) {
    assert.ok(!force.stdout.includes(secret), `Force stdout 泄漏 ${secret}`);
    assert.ok(!forcedReport.includes(secret), `Force 报告泄漏 ${secret}`);
    assert.ok(fs.readFileSync(patch, 'utf8').includes(secret), `写盘配置丢失原始值 ${secret}`);
  }
});

test('G-02：set-team-config 多行 token 异常不回显；DryRun 打码且写盘保留真实值', (t) => {
  const probe = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return t.skip('pwsh 不可用');
  const root = path.resolve(import.meta.dirname, '..', '..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'set-team-redact-'));
  const home = path.join(temp, 'home');
  const profile = path.join(home, '.dsh', 'profiles', 'desktop');
  fs.mkdirSync(profile, { recursive: true });
  const patch = path.join(profile, 'cordis.patch.yml');
  fs.writeFileSync(patch, [
    '- id: team',
    '  config:',
    "    boardUrl: 'http://127.0.0.1:8965'",
    "    machine: 'm1'",
    "    token: 'OLD'",
    '',
  ].join('\n'), 'utf8');
  const script = path.join(root, 'scripts', 'set-team-config.ps1');
  const env = { ...process.env, USERPROFILE: home };
  const multiline = 'MULTILINE_SECRET_9f3a';
  const bad = spawnSync('pwsh', ['-NoProfile', '-File', script, '-Profile', 'desktop', '-Token', `line1\n${multiline}`, '-DryRun'], {
    encoding: 'utf8', env, timeout: 20000,
  });
  assert.notEqual(bad.status, 0, '多行 token 应触发异常');
  const badOut = `${bad.stdout || ''}${bad.stderr || ''}`;
  assert.ok(!badOut.includes(multiline), '异常输出泄漏多行 token 原文');
  assert.ok(!badOut.includes('line1\n'), '异常输出不应回显参数原文');

  const single = 'SINGLE_SECRET_abc';
  const dry = spawnSync('pwsh', ['-NoProfile', '-File', script, '-Profile', 'desktop', '-Token', single, '-DryRun'], {
    encoding: 'utf8', env, timeout: 20000,
  });
  assert.equal(dry.status, 0, `${dry.stderr}\n${dry.stdout}`);
  assert.ok(!dry.stdout.includes(single), 'DryRun 预览泄漏单行 token');
  assert.ok(dry.stdout.includes('<redacted>'), 'DryRun 预览应出现 <redacted>');

  const write = spawnSync('pwsh', ['-NoProfile', '-File', script, '-Profile', 'desktop', '-Token', single], {
    encoding: 'utf8', env, timeout: 20000,
  });
  assert.equal(write.status, 0, `${write.stderr}\n${write.stdout}`);
  assert.ok(!write.stdout.includes(single), '写盘输出泄漏 token');
  assert.ok(fs.readFileSync(patch, 'utf8').includes(`token: '${single}'`), '写盘必须仍用原始值');
});

test('P2-3: check-deploy-defaults 三态 fail-closed（未设 share 默认 exit 1、显式豁免 INCOMPLETE、严格模式优先）', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const script = path.join(root, 'scripts', 'deploy', 'check-deploy-defaults.mjs');
  const baseEnv = { ...process.env };
  delete baseEnv.DSH_SHARE_DIR;
  delete baseEnv.DSH_ALLOW_SHARE_SKIP;
  delete baseEnv.DSH_REQUIRE_SHARE;
  delete baseEnv.npm_lifecycle_event;

  // 1. 默认未设 DSH_SHARE_DIR 且无豁免 → exit 1，输出 FAILED，不含 PASSED
  const rDefault = spawnSync(process.execPath, [script], { encoding: 'utf8', env: baseEnv });
  assert.equal(rDefault.status, 1, `${rDefault.stdout}\n${rDefault.stderr}`);
  assert.match(rDefault.stdout, /FAILED/);
  assert.doesNotMatch(rDefault.stdout, /PASSED/);

  // 2. 显式 DSH_ALLOW_SHARE_SKIP=1（非严格）→ exit 0，输出 INCOMPLETE 与 SKIPPED，不含 PASSED
  const rWaived = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...baseEnv, DSH_ALLOW_SHARE_SKIP: '1' },
  });
  assert.equal(rWaived.status, 0, `${rWaived.stdout}\n${rWaived.stderr}`);
  assert.match(rWaived.stdout, /INCOMPLETE/);
  assert.match(rWaived.stdout, /SKIPPED/);
  assert.doesNotMatch(rWaived.stdout, /PASSED/);

  // 3. 严格模式（--require-share）优先于 DSH_ALLOW_SHARE_SKIP=1 → exit 1
  const rStrict = spawnSync(process.execPath, [script, '--require-share'], {
    encoding: 'utf8',
    env: { ...baseEnv, DSH_ALLOW_SHARE_SKIP: '1' },
  });
  assert.equal(rStrict.status, 1, `${rStrict.stdout}\n${rStrict.stderr}`);
  assert.match(rStrict.stdout, /FAILED/);
  assert.match(rStrict.stdout, /严格模式优先/);

  // 4. 显式指定不存在目录即使带豁免仍 exit 1
  const rMissing = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...baseEnv, DSH_SHARE_DIR: 'D:\\definitely-not-exists-share-p23', DSH_ALLOW_SHARE_SKIP: '1' },
  });
  assert.equal(rMissing.status, 1, `${rMissing.stdout}\n${rMissing.stderr}`);
  assert.match(rMissing.stdout, /共享目录不存在/);

  // 5. checkShare 三态返回值兼容
  const skipRes = checkShare('');
  assert.equal(skipRes.status, 'skip');
  assert.equal(skipRes.skipped, true);
  const failRes = checkShare('D:\\definitely-not-exists-share-p23');
  assert.equal(failRes.status, 'fail');
  assert.equal(failRes.skipped, false);
});

test('MR-02: deploy 脚本注释与用法中引用的 .cmd/.ps1/.bat 入口必须真实存在', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const deployDir = path.join(root, 'scripts', 'deploy');
  const files = fs.readdirSync(deployDir).filter((f) => /\.(ps1|cmd)$/i.test(f)).sort();
  const refRe = /(?:(?:scripts[\\/])?[A-Za-z0-9_.-]+[\\/])?[A-Za-z0-9_.-]+\.(?:cmd|ps1|bat)\b/gi;
  const missing = [];
  for (const file of files) {
    const lines = fs.readFileSync(path.join(deployDir, file), 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const m of line.replace(/%~dp0/gi, '').matchAll(refRe)) {
        const raw = m[0].replace(/\\/g, '/');
        const base = path.posix.basename(raw);
        const exists = raw.startsWith('scripts/')
          ? fs.existsSync(path.join(root, raw))
          : (fs.existsSync(path.join(deployDir, base)) || fs.existsSync(path.join(root, raw)));
        if (!exists) missing.push(`scripts/deploy/${file}:${idx + 1}: ${m[0]}`);
      }
    });
  }
  assert.deepEqual(missing, [], `deploy 脚本包含不存在的幽灵入口引用：\n${missing.join('\n')}`);
});
