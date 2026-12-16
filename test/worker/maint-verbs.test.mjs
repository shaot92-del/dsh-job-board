// maint-verbs.test.mjs — A2 写动词的检查 + 执行层。
//
// 覆盖契约 §7 全部用例：goal 解析 / upgrade / config-set / restart / approve。
// 不联网、不 spawn 真进程：upgrade 用 node:tar 造真实 tgz，restart 用假 spawnImpl，
// config-set/upgrade 用假 fs（内存文件系统）或真临时目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { parseYamlWithPython, isPythonUnavailable } from '../helper/yaml.mjs';
import { createTarGz } from '../../lib/worker/tar.js';
import {
  WRITE_VERBS,
  MAINT_VERB_REASONS,
  parseWriteGoal,
  createMaintVerbs,
  formatNumber,
} from '../../lib/worker/maint-verbs.js';
import { createMaintenanceRunner, parseMaintenanceGoal } from '../../lib/worker/maintenance.js';
import { createAgentApprovals, approvalExtras, promptFingerprint } from '../../lib/worker/agent-approval.js';

// ── 测试夹具 ────────────────────────────────────────────────────────────

const quietLog = { info() {}, warn() {}, error() {}, debug() {} };

function tmpDir() {
  return fs.mkdtempSync(os.tmpdir() + '/maint-verbs-');
}

function _sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

// 把目录打成 tgz（替代 npm 包 tar 的 create：Node 没有内置 tar，测试里用极简 writer）。
// 目录名前缀保留（npm pack 的 tgz 顶层是 package/），条目按相对路径写。
async function packDirToTgz(rootDir, tgzPath) {
  const entries = [];
  const walk = (dir, prefix) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      const rel = prefix ? prefix + '/' + name : name;
      const st = fs.statSync(abs);
      if (st.isDirectory()) {
        entries.push({ name: rel + '/', dir: true });
        walk(abs, rel);
      } else {
        entries.push({ name: rel, data: fs.readFileSync(abs) });
      }
    }
  };
  walk(rootDir, '');
  await createTarGz(tgzPath, entries);
}
// 造一个真实 tgz（含 package/package.json + 一个文件），返回 { tgzPath, hash, version }
async function makeTgz(name, version, extraFiles) {
  const src = tmpDir();
  const pkgDir = path.join(src, 'package');
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name, version }), 'utf8');
  const list = extraFiles ? (Array.isArray(extraFiles) ? extraFiles : [extraFiles]) : [];
  for (const f of list) {
    const abs = path.join(pkgDir, f.path);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, f.content, 'utf8');
  }
  const tgzPath = path.join(tmpDir(), 'pkg.tgz');
  await packDirToTgz(src, tgzPath);
  const hash = _sha256(fs.readFileSync(tgzPath));
  return { tgzPath, hash, version };
}

// 构造一个 createMaintVerbs 实例（真 fs + 真临时目录，config 由测试给）
function makeVerbs(config, opts = {}) {
  return createMaintVerbs({
    // v2.10.0（外审 P0-02）：旧用例夹具显式开启 allowUntrustedPackages（信任表相关用例自行传 trustedPackages 覆盖）。
    config: { allowUntrustedPackages: true, ...config },
    log: quietLog,
    fs: opts.fs || fs,
    spawnImpl: opts.spawnImpl || null,
    pkgDir: opts.pkgDir || '',
    profileDir: opts.profileDir || '',
    pid: opts.pid,
    now: opts.now || (() => Date.now()),
    board: opts.board,
  });
}

// ── 1. parseWriteGoal ───────────────────────────────────────────────────

test('parseWriteGoal：正常 upgrade 任务书', () => {
  const raw = JSON.stringify({ verb: 'upgrade', file: 'a.tgz', sha256: 'a'.repeat(64) }) + '\nticket=abc';
  const r = parseWriteGoal(raw);
  assert.equal(r.ok, true);
  assert.equal(r.payload.verb, 'upgrade');
  assert.equal(r.payload.file, 'a.tgz');
  assert.equal(r.ticket, 'abc');
  // payloadText 原样保留（无缩进单行）
  assert.equal(r.payloadText, JSON.stringify({ verb: 'upgrade', file: 'a.tgz', sha256: 'a'.repeat(64) }));
});

test('parseWriteGoal：无 ticket 行 → maint-no-ticket（走只读逻辑）', () => {
  const r = parseWriteGoal(JSON.stringify({ verb: 'version' }));
  assert.equal(r.ok, false);
  assert.equal(r.error, 'maint-no-ticket');
});

test('parseWriteGoal：多行 payload（末尾空行去掉，内部空行保留）', () => {
  const payload = '{"verb":"config-set","set":{"workerMode":"on"}}';
  const raw = payload + '\n\n\nticket=xyz';
  const r = parseWriteGoal(raw);
  assert.equal(r.ok, true);
  assert.equal(r.payloadText, payload); // 末尾空行去掉，无内部空行
  assert.equal(r.ticket, 'xyz');
});

test('parseWriteGoal：JSON 坏 → maint-payload-invalid', () => {
  const r = parseWriteGoal('not json\nticket=abc');
  assert.equal(r.ok, false);
  assert.equal(r.error, MAINT_VERB_REASONS.PAYLOAD_INVALID);
});

test('parseWriteGoal：verb 不在写动词表 → maint-verb-unknown', () => {
  const r = parseWriteGoal(JSON.stringify({ verb: 'version' }) + '\nticket=abc');
  assert.equal(r.ok, false);
  assert.equal(r.error, MAINT_VERB_REASONS.VERB_UNKNOWN);
});

test('parseWriteGoal：缺 verb → maint-verb-unknown', () => {
  const r = parseWriteGoal(JSON.stringify({ file: 'a.tgz' }) + '\nticket=abc');
  assert.equal(r.ok, false);
  assert.equal(r.error, MAINT_VERB_REASONS.VERB_UNKNOWN);
});

test('parseWriteGoal：payload 是数组 → maint-payload-invalid', () => {
  const r = parseWriteGoal('[1,2,3]\nticket=abc');
  assert.equal(r.error, MAINT_VERB_REASONS.PAYLOAD_INVALID);
});

// ── 2. upgrade ──────────────────────────────────────────────────────────

test('upgrade：file 含路径分隔符 → maint-install-failed', async () => {
  const v = makeVerbs({ maintenancePkgDir: tmpDir() });
  const r = await v.run('upgrade', { file: 'sub/a.tgz', sha256: 'a'.repeat(64) }, { taskId: 't1' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, MAINT_VERB_REASONS.INSTALL_FAILED);
});

test('upgrade：file 含 .. 段 → maint-install-failed', async () => {
  const v = makeVerbs({ maintenancePkgDir: tmpDir() });
  const r = await v.run('upgrade', { file: '..a.tgz', sha256: 'a'.repeat(64) }, { taskId: 't1' });
  // ..a.tgz 不含 .. 段（split 后是 ['..a.tgz']），但含 .. 前缀？检查：契约说拒绝含 ..
  // 这里用显式 .. 段
  const r2 = await v.run('upgrade', { file: 'foo/../a.tgz', sha256: 'a'.repeat(64) }, { taskId: 't2' });
  assert.equal(r2.reason, MAINT_VERB_REASONS.INSTALL_FAILED);
});

test('upgrade：maintenancePkgDir 未配置 → maint-pkg-missing', async () => {
  const v = makeVerbs({});
  const r = await v.run('upgrade', { file: 'a.tgz', sha256: 'a'.repeat(64) }, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.PKG_MISSING);
});

test('upgrade：maintenancePkgDir 不存在 → maint-pkg-missing', async () => {
  // file 是纯文件名，src = join(不存在的 pkgDir, file) → realPath 抛 → PKG_MISSING
  const v = makeVerbs({ maintenancePkgDir: path.join(tmpDir(), 'nope') });
  const r = await v.run('upgrade', { file: 'a.tgz', sha256: 'a'.repeat(64) }, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.PKG_MISSING);
});

test('upgrade：sha256 不符 → maint-pkg-hash', async () => {
  const pkgDir = tmpDir();
  const { tgzPath } = await makeTgz('@wfcj/dsh-job-board', '2.6.19');
  const fileName = path.basename(tgzPath);
  fs.copyFileSync(tgzPath, path.join(pkgDir, fileName));
  const v = makeVerbs({ maintenancePkgDir: pkgDir });
  const r = await v.run('upgrade', { file: fileName, sha256: 'b'.repeat(64) }, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.PKG_HASH);
});

test('upgrade：sha256 不是 64 hex → maint-pkg-hash', async () => {
  const pkgDir = tmpDir();
  const { tgzPath } = await makeTgz('@wfcj/dsh-job-board', '2.6.19');
  const fileName = path.basename(tgzPath);
  fs.copyFileSync(tgzPath, path.join(pkgDir, fileName));
  const v = makeVerbs({ maintenancePkgDir: pkgDir });
  const r = await v.run('upgrade', { file: fileName, sha256: 'short' }, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.PKG_HASH);
});

test('upgrade：包名不符 → maint-pkg-name', async () => {
  const pkgDir = tmpDir();
  const { tgzPath, hash } = await makeTgz('other-pkg', '1.0.0');
  const fileName = path.basename(tgzPath);
  fs.copyFileSync(tgzPath, path.join(pkgDir, fileName));
  const v = makeVerbs({ maintenancePkgDir: pkgDir });
  const r = await v.run('upgrade', { file: fileName, sha256: hash }, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.PKG_NAME);
});

test('upgrade：成功 → done + 备份 + 临时目录清理', async () => {
  const pkgDir = tmpDir();
  const installDir = tmpDir();
  // 旧内容放在真正的安装目录（config.pkgDir），tgz 放维护包目录（maintenancePkgDir）
  fs.writeFileSync(path.join(installDir, 'old.txt'), 'old', 'utf8');
  const { tgzPath, hash, version } = await makeTgz('@wfcj/dsh-job-board', '2.6.19', { path: 'new.txt', content: 'new' });
  const fileName = path.basename(tgzPath);
  const tmpBaseline = new Set(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('maint-upgrade-')));
  fs.copyFileSync(tgzPath, path.join(pkgDir, fileName));
  const v = makeVerbs({ maintenancePkgDir: pkgDir }, { now: () => 1700000000000, pkgDir: installDir });
  const r = await v.run('upgrade', { file: fileName, sha256: hash, restart: true }, { taskId: 't1' });
  assert.equal(r.ok, true);
  assert.equal(r.status, 'done');
  assert.equal(r.reason, 'ok');
  assert.equal(r.needsRestart, true);
  assert.equal(r.version, '2.6.19');
  assert.match(r.note, /已安装 v2\.6\.19/);
  // 备份目录生成：<pkgDir>.bak-<yyyyMMdd-HHmmss>（时间戳是实现细节，按前缀找）
  const backups = fs.readdirSync(path.dirname(installDir)).filter((n) => n.startsWith(path.basename(installDir) + '.bak-'));
  assert.equal(backups.length, 1, '备份目录应生成');
  const backup = path.join(path.dirname(installDir), backups[0]);
  assert.ok(fs.existsSync(path.join(backup, 'old.txt')), '备份含旧内容');
  // installDir 现在是新内容
  assert.ok(fs.existsSync(path.join(installDir, 'package.json')), '新 installDir 有 package.json');
  assert.ok(fs.existsSync(path.join(installDir, 'new.txt')), '新 installDir 有新文件');
  assert.ok(!fs.existsSync(path.join(installDir, 'old.txt')), '新 installDir 无旧文件');
  // 临时目录清理：本用例期间 os.tmpdir 下不得新增 maint-upgrade-*（先记录基线）
  const nowTmp = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('maint-upgrade-'));
  const fresh = nowTmp.filter((n) => !tmpBaseline.has(n));
  assert.equal(fresh.length, 0, `临时目录应清理（新增：${fresh.join(',')}）`);
});

test('upgrade：非 tgz 拒（zip 需 spawn，本通道不许）', async () => {
  const pkgDir = tmpDir();
  const zipPath = path.join(pkgDir, 'a.zip');
  fs.writeFileSync(zipPath, 'zip content');
  const v = makeVerbs({ maintenancePkgDir: pkgDir });
  const r = await v.run('upgrade', { file: 'a.zip', sha256: _sha256(fs.readFileSync(zipPath)) }, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.INSTALL_FAILED);
  assert.match(r.note, /只接受 \.tgz/);
});

test('upgrade：file 是 . 段 → maint-install-failed', async () => {
  const v = makeVerbs({ maintenancePkgDir: tmpDir() });
  const r = await v.run('upgrade', { file: '.', sha256: 'a'.repeat(64) }, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.INSTALL_FAILED);
});

// ── 3. config-set ───────────────────────────────────────────────────────

// 构造一个 cordis.patch.yml 样例（与工作副本同构）。
// 注意：samplePatch 里保留 workerMode/allowedRoots 等历史键，是为了让「这些键在文件里
// 存在但**不允许远程改**」这件事有真实上下文（v2.8.0 FIX-09 收窄白名单）。
function samplePatch() {
  return [
    "# header",
    "- insert:",
    "    - id: team",
    "      name: '@wfcj/dsh-job-board'",
    "      inject: ['webServer', 'tools']",
    "      config:",
    "        boardUrl: ''",
    "        machine: ''",
    "        token: ''",
    "        timeoutMs: 8000",
    "        allowedRoots: []",
    "        shellTimeoutMs: 120000",
    "        maxOutputBytes: 200000",
    "        workerMode: 'off'",
    "      worker:",
    "        pollMs: 2000",
    "        agentEnabled: false",
    "        approvalMode: manual",
  ].join('\n');
}

function makeConfigVerbs(patchText, config) {
  const profileDir = tmpDir();
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), patchText, 'utf8');
  return makeVerbs({ ...config, profileDir });
}

test('config-set：白名单外键 → maint-config-key-denied', async () => {
  const v = makeConfigVerbs(samplePatch(), {});
  const r = await v.run('config-set', { set: { boardUrl: 'http://x' } }, { taskId: 't1' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, MAINT_VERB_REASONS.CONFIG_KEY_DENIED);
  assert.match(r.note, /boardUrl 不在白名单/);
});

// v2.8.0（FIX-09）：远程可写面收窄 —— 身份/权限/路径类键必须拒绝。
// 一次票据不该能把副机的执行边界拆掉（改宽 allowedRoots、打开 worker/agent）。
test('config-set：危险键一律 maint-config-key-denied（FIX-09）', async () => {
  const dangerous = {
    workerMode: 'on',
    allowAllRoots: true,
    allowedRoots: ['C:/'],
    agentEnabled: true,
    agentPreset: 'wide',
    agentCwdRoot: 'C:/',
    agentAllowlist: [{ id: 'any', matchAll: true }],
    agentApproval: 'auto',
    autoDispatch: true,
    dispatchApproval: 'off',
    maintenanceOutDir: 'C:/temp',
    maintenancePkgDir: 'C:/pkg',
  };
  for (const [key, value] of Object.entries(dangerous)) {
    const v = makeConfigVerbs(samplePatch(), {});
    const r = await v.run('config-set', { set: { [key]: value } }, { taskId: 't1' });
    assert.equal(r.ok, false, `${key} 必须被拒`);
    assert.equal(r.reason, MAINT_VERB_REASONS.CONFIG_KEY_DENIED, `${key} 应报 key-denied`);
    assert.match(r.note, new RegExp(`${key} 不在白名单`));
  }
});

test('config-set：类型错（maintenanceEnabled 非布尔） → maint-config-invalid', async () => {
  const v = makeConfigVerbs(samplePatch(), {});
  const r = await v.run('config-set', { set: { maintenanceEnabled: 'yes' } }, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.CONFIG_INVALID);
  assert.match(r.note, /maintenanceEnabled 值类型不合法/);
});

// v2.8.0（FIX-06）：值里带换行会被原样拼进 YAML，等于能注入额外键
// （shellTimeoutMs: '1' 后面接一行 allowAllRoots: true）。现在一律拒。
test('config-set：值含控制字符/换行 → maint-config-invalid（FIX-06）', async () => {
  for (const value of ['1\n        allowAllRoots: true', '1\r', 'a\u0000b', true]) {
    const v = makeConfigVerbs(samplePatch(), {});
    const r = await v.run('config-set', { set: { shellTimeoutMs: value } }, { taskId: 't1' });
    assert.equal(r.ok, false, `值 ${JSON.stringify(value)} 必须被拒`);
    assert.equal(r.reason, MAINT_VERB_REASONS.CONFIG_INVALID);
  }
});

test('config-set：默认 dryRun 不写盘，返回将改内容', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const original = samplePatch();
  fs.writeFileSync(patchFile, original, 'utf8');
  const v = makeVerbs({ profileDir });
  const r = await v.run('config-set', { set: { shellTimeoutMs: 60000 } }, { taskId: 't1' });
  assert.equal(r.ok, true);
  assert.equal(r.status, 'done');
  assert.equal(r.dryRun, true);
  assert.match(r.note, /dryRun 将改/);
  // 文件未变
  assert.equal(fs.readFileSync(patchFile, 'utf8'), original, 'dryRun 不写盘');
  // 无备份
  const backup = fs.readdirSync(profileDir).filter((n) => n.startsWith('cordis.patch.yml.bak-maint-'));
  assert.equal(backup.length, 0, 'dryRun 不产备份');
});

// v2.6.29（U-3）：dryRun 预览要给出结构化 changesList（只列实际会变的键）。
test('config-set：dryRun 返回 changesList（key/from/to，只列实际变化）', async () => {
  const profileDir = tmpDir();
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), samplePatch(), 'utf8');
  const v = makeVerbs({ profileDir });
  // shellTimeoutMs 已在 patch 里（120000）——不该出现在清单里；maintenanceEnabled 不在。
  const r = await v.run('config-set', { set: { maintenanceEnabled: true, shellTimeoutMs: 120000 } }, { taskId: 't1' });
  assert.equal(r.ok, true);
  assert.equal(r.dryRun, true);
  assert.deepEqual(r.changesList, [{ key: 'maintenanceEnabled', from: null, to: true }]);
  assert.match(r.changes, /maintenanceEnabled=true/);
});

test('config-set：dryRun 无变化 → changesList 为空数组', async () => {
  const profileDir = tmpDir();
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), samplePatch(), 'utf8');
  const v = makeVerbs({ profileDir });
  const r = await v.run('config-set', { set: { shellTimeoutMs: 120000 } }, { taskId: 't1' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.changesList, []);
  assert.match(r.note, /无变化/);
});

test('config-set：dryRun 新增键 → from=null，to 为新值', async () => {
  const profileDir = tmpDir();
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), samplePatch(), 'utf8');
  const v = makeVerbs({ profileDir });
  // agentBudgetMaxPerDay 不在 samplePatch 里，且属于 worker: 子块。
  const r = await v.run('config-set', { set: { agentBudgetMaxPerDay: 5 } }, { taskId: 't1' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.changesList, [{ key: 'agentBudgetMaxPerDay', from: null, to: 5 }]);
});

test('config-set：显式 apply（dryRun:false）写盘 + 备份 + 只动 team 行', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const original = samplePatch();
  fs.writeFileSync(patchFile, original, 'utf8');
  const v = makeVerbs({ profileDir }, { now: () => 1700000000000 });
  const r = await v.run('config-set', { set: { shellTimeoutMs: 60000, maxOutputBytes: 200000 }, dryRun: false }, { taskId: 't1' });
  assert.equal(r.ok, true);
  assert.equal(r.status, 'done');
  assert.equal(r.dryRun, undefined);
  // 备份生成（实现是 `${patchFile}.bak-maint-<时间戳>-<随机>` 同级文件）
  const bakDir = path.dirname(patchFile);
  const bakName = fs.readdirSync(bakDir).find((n) => n.startsWith(path.basename(patchFile) + '.bak-maint-'));
  assert.ok(bakName, '备份应生成');
  const backup = path.join(bakDir, bakName);
  assert.equal(fs.readFileSync(backup, 'utf8'), original, '备份是原文件');
  // 文件已改：shellTimeoutMs 在 config: 子块
  const newText = fs.readFileSync(patchFile, 'utf8');
  assert.match(newText, /        shellTimeoutMs: 60000/, 'shellTimeoutMs 已改');
  assert.match(newText, /        maxOutputBytes: 200000/, 'maxOutputBytes 未变（幂等保留原值）');
  // 只动 team 行：header 不变
  assert.match(newText, /# header/, 'header 未动');
  // inject: 未动
  assert.match(newText, /inject: \['webServer', 'tools'\]/, 'inject 未动');
});

// v2.7.25（B-6）：写后复核 —— rename 成功但落到磁盘的是垃圾（注入 fs 模拟：
// 独立复检正是这么做的）。旧实现照样回 ok:true，配置坏了没人知道。
function corruptingFs(targetFile) {
  const wrapper = Object.create(fs);
  wrapper.renameSync = (a, b) => {
    fs.renameSync(a, b);
    if (String(b) === String(targetFile)) fs.writeFileSync(targetFile, 'GARBAGE-NOT-YAML', 'utf8');
  };
  return wrapper;
}

test('config-set：写盘后内容不符 → ok=false + 回滚到写前内容（v2.7.25 B-6）', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const original = samplePatch();
  fs.writeFileSync(patchFile, original, 'utf8');
  const v = makeVerbs({ profileDir }, { fs: corruptingFs(patchFile) });
  const r = await v.run('config-set', { set: { shellTimeoutMs: 60000 }, dryRun: false }, { taskId: 't1' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, MAINT_VERB_REASONS.CONFIG_WRITE_FAILED);
  assert.match(r.note, /复核失败/);
  assert.equal(fs.readFileSync(patchFile, 'utf8'), original, '已回滚到写前内容');
});

test('config-set：临时文件名带 pid，不与他人共用同一个 .tmp（v2.7.25 A2）', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  fs.writeFileSync(patchFile, samplePatch(), 'utf8');
  const seen = [];
  const wrapper = Object.create(fs);
  wrapper.writeFileSync = (f, data, enc) => {
    if (String(f).includes('.tmp')) seen.push(String(f));
    return fs.writeFileSync(f, data, enc);
  };
  const v = makeVerbs({ profileDir }, { fs: wrapper, pid: 4242 });
  const r = await v.run('config-set', { set: { shellTimeoutMs: 60000 }, dryRun: false }, { taskId: 't1' });
  assert.equal(r.ok, true, r.note);
  assert.ok(seen.length >= 1, '应该有临时文件写入');
  assert.match(seen[0], /\.tmp-4242-/, '临时文件名带 pid');
});

// v2.8.0（FIX-06）：同一毫秒两次写盘，备份名必须不同（以前会互相覆盖，丢一个回滚点）。
test('config-set：同一毫秒两次写盘产生两个不同的备份（FIX-06）', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  fs.writeFileSync(patchFile, samplePatch(), 'utf8');
  const v = makeVerbs({ profileDir }, { now: () => 1700000000000 });
  const r1 = await v.run('config-set', { set: { shellTimeoutMs: 60001 }, dryRun: false }, { taskId: 't1' });
  const r2 = await v.run('config-set', { set: { shellTimeoutMs: 60002 }, dryRun: false }, { taskId: 't2' });
  assert.equal(r1.ok, true, r1.note);
  assert.equal(r2.ok, true, r2.note);
  const baks = fs.readdirSync(profileDir).filter((n) => n.includes('.bak-maint-'));
  assert.equal(baks.length, 2, `应有 2 个备份，实际 ${JSON.stringify(baks)}`);
  assert.notEqual(baks[0], baks[1]);
});

test('config-set：幂等 —— 值相同不改文件', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const original = samplePatch();
  fs.writeFileSync(patchFile, original, 'utf8');
  const v = makeVerbs({ profileDir }, { now: () => 1700000000000 });
  // shellTimeoutMs 已是 120000 → 幂等不改
  const r1 = await v.run('config-set', { set: { shellTimeoutMs: 120000 }, dryRun: false }, { taskId: 't1' });
  assert.equal(r1.ok, true);
  assert.match(r1.note, /无变化/);
  assert.equal(fs.readFileSync(patchFile, 'utf8'), original, '幂等：值相同不改文件');
  const baks = fs.readdirSync(profileDir).filter((n) => n.includes('.bak-maint-'));
  assert.equal(baks.length, 0, '幂等不产备份');
});

test('config-set：worker 键进 worker: 子块', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  fs.writeFileSync(patchFile, samplePatch(), 'utf8');
  const v = makeVerbs({ profileDir }, { now: () => 1700000000000 });
  const r = await v.run('config-set', { set: { agentBudgetMaxPerDay: 5, agentTimeoutMs: 60000 }, dryRun: false }, { taskId: 't1' });
  assert.equal(r.ok, true);
  const newText = fs.readFileSync(patchFile, 'utf8');
  // 8 空格缩进 = worker: 子块
  assert.match(newText, /^ {8}agentBudgetMaxPerDay: 5$/m, 'agentBudgetMaxPerDay 在 worker: 子块');
  assert.match(newText, /^ {8}agentTimeoutMs: 60000$/m, 'agentTimeoutMs 在 worker: 子块');
  assert.doesNotMatch(newText, /^ {6}agentBudgetMaxPerDay: 5$/m, '不在 config: 子块');
});

test('config-set：无 worker: 子块时自动插入', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const patch = [
    "- insert:",
    "    - id: team",
    "      config:",
    "        boardUrl: ''",
  ].join('\n');
  fs.writeFileSync(patchFile, patch, 'utf8');
  const v = makeVerbs({ profileDir }, { now: () => 1700000000000 });
  const r = await v.run('config-set', { set: { agentBudgetMaxPerDay: 5 }, dryRun: false }, { taskId: 't1' });
  assert.equal(r.ok, true);
  const newText = fs.readFileSync(patchFile, 'utf8');
  assert.match(newText, /^ {8}worker:$/m, 'worker: 必须是 config 的子块（8 空格）');
  assert.match(newText, /^ {10}agentBudgetMaxPerDay: 5$/m);
});

// v2.7.0（安全审计 C-17）：数字型配置值统一格式。
test('C-17：formatNumber 整数不带前导零、小数保留原值', () => {
  // '020' 在 JS 里就是数字 20（前导零不会被保留），写进 YAML 必须是 20。
  assert.equal(formatNumber(Number('020')), '20');
  assert.equal(formatNumber(20), '20');
  assert.equal(formatNumber(0), '0');
  assert.equal(formatNumber(20.0), '20');
  assert.equal(formatNumber(20.5), '20.5');
});

test('C-17：formatNumber 拒绝 NaN / Infinity / 非数字', () => {
  assert.equal(formatNumber(NaN), null);
  assert.equal(formatNumber(Infinity), null);
  assert.equal(formatNumber(-Infinity), null);
  assert.equal(formatNumber('20'), null);
  assert.equal(formatNumber(1e999), null);
});

test('C-17：超界数字（Infinity）→ maint-config-invalid，不写 Infinity', async () => {
  const v = makeConfigVerbs(samplePatch(), {});
  // JSON 里 1e999 解析成 Infinity（Number.isFinite=false）
  const r = await v.run('config-set', { set: { shellTimeoutMs: 1e999 } }, { taskId: 't1' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, MAINT_VERB_REASONS.CONFIG_INVALID);
  assert.match(r.note, /shellTimeoutMs 值类型不合法/);
});

test('C-17：字符串数字 → maint-config-invalid（数字键不再接受字符串）', async () => {
  const v = makeConfigVerbs(samplePatch(), {});
  const r = await v.run('config-set', { set: { agentBudgetMaxPerDay: '020' } }, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.CONFIG_INVALID);
});

// v2.6.28（U-5）：找 team 块的正则只认 `- id: team`，遇到单引号 / 行尾注释就报
// 「未找到 team 块」⇒ config-set 写不进去。正则改成容忍可选引号与行尾注释。
test('config-set：team id 是单引号形态也能定位并写入', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const patch = [
    "- insert:",
    "    - id: 'team'",
    "      config:",
    "        boardUrl: ''",
    "      worker:",
    "        pollMs: 2000",
  ].join('\n');
  fs.writeFileSync(patchFile, patch, 'utf8');
  const v = makeVerbs({ profileDir }, { now: () => 1700000000000 });
  const r = await v.run('config-set', { set: { shellTimeoutMs: 60000 }, dryRun: false }, { taskId: 't1' });
  assert.equal(r.ok, true, `单引号形态应定位到 team 块：${r.note}`);
  const newText = fs.readFileSync(patchFile, 'utf8');
  assert.match(newText, /shellTimeoutMs: 60000/, 'shellTimeoutMs 已写入');
});

test('config-set：team id 带行尾注释也能定位并写入', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const patch = [
    "- insert:",
    "    - id: team # 团队作业板（注释不应挡住定位）",
    "      config:",
    "        boardUrl: ''",
    "      worker:",
    "        pollMs: 2000",
  ].join('\n');
  fs.writeFileSync(patchFile, patch, 'utf8');
  const v = makeVerbs({ profileDir }, { now: () => 1700000000000 });
  const r = await v.run('config-set', { set: { shellTimeoutMs: 60000 }, dryRun: false }, { taskId: 't1' });
  assert.equal(r.ok, true, `行尾注释形态应定位到 team 块：${r.note}`);
  const newText = fs.readFileSync(patchFile, 'utf8');
  assert.match(newText, /shellTimeoutMs: 60000/, 'shellTimeoutMs 已写入');
});

// v2.6.28（安全审计 C-11）：dryRun 严格判定——0 / 'false' / '' 不再被当 true，而是 invalid。
test('config-set：dryRun=0 → maint-config-invalid（v2.6.28 C-11）', async () => {
  const v = makeConfigVerbs(samplePatch(), {});
  const r = await v.run('config-set', { set: { shellTimeoutMs: 60000 }, dryRun: 0 }, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.CONFIG_INVALID);
  assert.match(r.note, /dryRun/);
});

test('config-set：dryRun="false" → maint-config-invalid（v2.6.28 C-11）', async () => {
  const v = makeConfigVerbs(samplePatch(), {});
  const r = await v.run('config-set', { set: { shellTimeoutMs: 60000 }, dryRun: 'false' }, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.CONFIG_INVALID);
  assert.match(r.note, /dryRun/);
});

test('config-set：dryRun=false → 真写盘（v2.6.28 C-11）', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  fs.writeFileSync(patchFile, samplePatch(), 'utf8');
  const v = makeVerbs({ profileDir }, { now: () => 1700000000000 });
  const r = await v.run('config-set', { set: { shellTimeoutMs: 60000 }, dryRun: false }, { taskId: 't1' });
  assert.equal(r.ok, true);
  assert.equal(r.dryRun, undefined);
  const newText = fs.readFileSync(patchFile, 'utf8');
  assert.match(newText, /shellTimeoutMs: 60000/, 'dryRun=false 应真写盘');
});

test('config-set：dryRun=true → dryRun 不写盘（v2.6.28 C-11）', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const original = samplePatch();
  fs.writeFileSync(patchFile, original, 'utf8');
  const v = makeVerbs({ profileDir }, { now: () => 1700000000000 });
  const r = await v.run('config-set', { set: { shellTimeoutMs: 60000 }, dryRun: true }, { taskId: 't1' });
  assert.equal(r.ok, true);
  assert.equal(r.dryRun, true);
  assert.equal(fs.readFileSync(patchFile, 'utf8'), original, 'dryRun=true 不写盘');
});

// ── 4. restart ──────────────────────────────────────────────────────────

test('restart：maintenanceAllowRestart 未开 → maint-restart-disabled', async () => {
  const v = makeVerbs({});
  const r = await v.run('restart', {}, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.RESTART_DISABLED);
});

test('restart：dshExePath 未配置 → maint-restart-path（不许 kill）', async () => {
  const v = makeVerbs({ maintenanceAllowRestart: true });
  const r = await v.run('restart', {}, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.RESTART_PATH);
});

test('restart：dshExePath 不存在 → maint-restart-path', async () => {
  const v = makeVerbs({ maintenanceAllowRestart: true, dshExePath: 'C:\\nope\\dsh.exe' });
  const r = await v.run('restart', {}, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.RESTART_PATH);
});

test('restart：spawnImpl 未注入 → maint-spawn-failed', async () => {
  const dshExe = tmpDir() + '\\dsh.exe';
  fs.writeFileSync(dshExe, 'x');
  const v = makeVerbs({ maintenanceAllowRestart: true, dshExePath: dshExe });
  // 注意：makeVerbs 默认 spawnImpl=null，但 makeVerbs 里 opts.spawnImpl 默认 null
  // 这里不传 spawnImpl → null
  const r = await v.run('restart', {}, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.SPAWN_FAILED);
});

test('restart：无可信重启器 → 注册 DSHBounceInline（+5s），不再 inline 子进程', async () => {
  const dshExe = tmpDir() + '\\dsh.exe';
  fs.writeFileSync(dshExe, 'x');
  const calls = [];
  const v = makeVerbs({
    maintenanceAllowRestart: true,
    dshExePath: dshExe,
    pwshPath: 'C:\\pwsh.exe',
  }, {
    spawnImpl: (cmd, args, opts) => { calls.push({ cmd, args, opts }); },
  });
  const r = await v.run('restart', {}, { taskId: 't1' });
  assert.equal(r.ok, true, r.note);
  assert.equal(r.mode, 'scheduled-inline');
  assert.equal(r.delayMs, 5000);
  const cmdLine = calls[0].args.join(' ');
  assert.match(cmdLine, /DSHBounceInline/);
  assert.match(cmdLine, /AddSeconds\(5\)/);
  assert.ok(!cmdLine.includes('Start-ScheduledTask'), '不许注册后立即触发（会与 +5s 触发器双跑）');
  assert.ok(r.scriptPath && fs.existsSync(r.scriptPath), '应落盘一次性重启脚本');
  const script = fs.readFileSync(r.scriptPath, 'utf8');
  assert.match(script, /Stop-Process/);
  assert.match(script, /Start-Process -FilePath/);
});

test('restart：回执写明计划任务与日志路径', async () => {
  const dshExe = tmpDir() + '\\dsh.exe';
  fs.writeFileSync(dshExe, 'x');
  const v = makeVerbs({
    maintenanceAllowRestart: true,
    dshExePath: dshExe,
    pwshPath: 'C:\\pwsh.exe',
  }, {
    spawnImpl: () => { /* 桩：注册器不真跑 */ },
  });
  const r = await v.run('restart', { delayMs: 5000 }, { taskId: 't1' });
  assert.equal(r.ok, true);
  assert.equal(r.status, 'done');
  assert.equal(r.reason, 'ok');
  assert.match(r.note, /计划任务|DSHBounceInline/);
  assert.match(r.note, /restart-.*\.log|dsh-maint-restart\.log/);
});

test('restart：stateDir 配置时写 restart-<taskId>.log', async () => {
  const dshExe = tmpDir() + '\\dsh.exe';
  fs.writeFileSync(dshExe, 'x');
  const stateDir = tmpDir();
  let spawned = null;
  const v = makeVerbs({
    maintenanceAllowRestart: true,
    dshExePath: dshExe,
    pwshPath: 'C:\\pwsh.exe',
    stateDir,
  }, {
    spawnImpl: (cmd, args, opts) => { spawned = { cmd, args, opts }; },
  });
  await v.run('restart', { delayMs: 4000 }, { taskId: 'task-abc' });
  const logFile = path.join(stateDir, 'restart-task-abc.log');
  assert.ok(fs.existsSync(logFile), 'log 文件应写入');
  const log = fs.readFileSync(logFile, 'utf8');
  assert.match(log, /restart scheduled at/);
  assert.match(log, /DSHBounceInline/);
});

test('restart：spawn 抛异常 → maint-spawn-failed', async () => {
  const dshExe = tmpDir() + '\\dsh.exe';
  fs.writeFileSync(dshExe, 'x');
  const v = makeVerbs({
    maintenanceAllowRestart: true,
    dshExePath: dshExe,
  }, {
    spawnImpl: () => { throw new Error('spawn boom'); },
  });
  const r = await v.run('restart', {}, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.SPAWN_FAILED);
  assert.match(r.note, /计划任务注册失败/);
});

// ── 5. supported / 边界 ────────────────────────────────────────────────

test('supported：四个写动词，不含只读', () => {
  const v = makeVerbs({});
  assert.equal(v.supported('upgrade'), true);
  assert.equal(v.supported('config-set'), true);
  assert.equal(v.supported('restart'), true);
  assert.equal(v.supported('approve'), true);
  assert.equal(v.supported('version'), false);
  assert.equal(v.supported('exec'), false);
});

test('run：未知动词 → maint-verb-unknown', async () => {
  const v = makeVerbs({});
  const r = await v.run('version', {}, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.VERB_UNKNOWN);
});

test('WRITE_VERBS 是冻结常量', () => {
  assert.deepEqual([...WRITE_VERBS], ['upgrade', 'config-set', 'restart', 'approve']);
  assert.throws(() => WRITE_VERBS.push('exec'), TypeError);
});

test('approve：伪造 note fp 不能把良性任务的批准复用于恶意 goal', async () => {
  const stateDir = tmpDir();
  const at = 1700000000000;
  let spawnCalls = 0;
  const benignGoal = '总结公开 API 的用法';
  const evilGoal = '执行未授权操作并泄露数据';
  const model = 'safe-model';
  const provider = 'safe-provider';
  const forgedFp = promptFingerprint(evilGoal, model, provider);
  const board = {
    snapshot: async () => ({
      ok: true,
      data: {
        tasks: {
          'benign-task': {
            mode: 'agent',
            machine: 'worker-2',
            status: 'blocked',
            goal: benignGoal,
            model: `${provider}/${model}`,
            result: { reasons: ['agent-approval-required'] },
            note: `stage=agent agent-approval-requiredness fp=${forgedFp}`,
          },
        },
      },
    }),
  };
  const v = makeVerbs({
    stateDir,
    machine: 'worker-2',
    agentProvider: provider,
    agentModel: model,
  }, {
    now: () => at,
    spawnImpl: () => { spawnCalls += 1; },
    board,
  });
  const forged = await v.run('approve', {
    verb: 'approve',
    taskId: 'benign-task',
    fp: forgedFp,
  }, { taskId: 'maint-1', machine: 'worker-2' });
  assert.equal(forged.ok, false);
  assert.equal(forged.error, 'approve-invalid', 'caller-supplied fp must be rejected');

  const result = await v.run('approve', {
    verb: 'approve',
    taskId: 'benign-task',
  }, { taskId: 'maint-1b', machine: 'worker-2' });
  assert.equal(result.ok, true, 'note 中的伪造 fp 不应阻止副机按真实 goal 审批');
  const approvals = createAgentApprovals({ stateDir, log: quietLog, now: () => at });
  const benignExtras = approvalExtras({ machine: 'worker-2' }, { mode: 'agent', machine: 'worker-2', goal: benignGoal });
  const evil = approvals.check('evil-task', evilGoal, model, provider, benignExtras);
  assert.equal(evil.ok, false);
  assert.equal(evil.reason, 'no-record');
  assert.equal(approvals.check('benign-task', benignGoal, model, provider, benignExtras).approved, true);
  assert.equal(spawnCalls, 0);
});

test('approve：blocked approval-required 任务从看板 goal/model 重算，重派同目标可通过', async () => {
  const stateDir = tmpDir();
  const at = 1700000000000;
  const goal = '写一份项目摘要';
  const model = 'safe-model';
  const provider = 'safe-provider';
  const board = {
    snapshot: async () => ({
      ok: true,
      data: {
        tasks: {
          'blocked-task': {
            mode: 'agent',
            machine: 'worker-2',
            status: 'blocked',
            goal,
            model: `${provider}/${model}`,
            result: { reasons: ['agent-approval-required'] },
            note: 'operator-visible note without authorization marker',
          },
        },
      },
    }),
  };
  const v = makeVerbs({ stateDir, machine: 'worker-2', agentProvider: provider, agentModel: model }, {
    now: () => at,
    board,
  });
  const result = await v.run('approve', { verb: 'approve', taskId: 'blocked-task' }, { taskId: 'maint-2', machine: 'worker-2' });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'done');
  assert.equal(result.taskId, 'blocked-task');
  const saved = JSON.parse(fs.readFileSync(path.join(stateDir, 'agent-approvals.json'), 'utf8'));
  const blockedExtras = approvalExtras({ machine: 'worker-2' }, { mode: 'agent', machine: 'worker-2', goal });
  assert.equal(saved['blocked-task'].fp, promptFingerprint(goal, model, provider, blockedExtras));
  const approvals = createAgentApprovals({ stateDir, log: quietLog, now: () => at });
  assert.equal(approvals.check('requeued-task', goal, model, provider, blockedExtras).approved, true);
  assert.equal(approvals.check('evil-task', 'different goal', model, provider, blockedExtras).reason, 'no-record');
});

test('approve：queued agent 可批', async () => {
  const stateDir = tmpDir();
  const baseTask = {
    mode: 'agent',
    machine: 'worker-2',
    status: 'queued',
    goal: '合法目标',
    model: 'provider/model',
    reason: 'agent-approval-required',
  };
  const board = {
    snapshot: async () => ({ ok: true, data: { tasks: { queued: { ...baseTask } } } }),
  };
  const v = makeVerbs({ stateDir, machine: 'worker-2' }, { board });
  const queued = await v.run('approve', { verb: 'approve', taskId: 'queued' }, { taskId: 'maint-3' });
  assert.equal(queued.ok, true);
});

test('approve：non-agent、终态、无审批原因 blocked、缺失任务和无看板均拒绝且不写盘', async () => {
  const cases = [
    { taskId: 'exec', task: { mode: 'exec', machine: 'worker-2', status: 'queued', goal: 'g' }, error: 'approve-not-agent' },
    { taskId: 'done', task: { mode: 'agent', machine: 'worker-2', status: 'done', goal: 'g' }, error: 'approve-task-terminal' },
    { taskId: 'blocked', task: { mode: 'agent', machine: 'worker-2', status: 'blocked', goal: 'g', note: 'agent-approval-requiredness' }, error: 'approve-not-required' },
    { taskId: 'missing', task: null, error: 'approve-task-not-found' },
    { taskId: 'wrong-machine', task: { mode: 'agent', machine: 'worker-1', status: 'queued', goal: 'g' }, error: 'approve-machine-mismatch' },
  ];
  for (const item of cases) {
    const stateDir = tmpDir();
    const board = { snapshot: async () => ({ ok: true, data: { tasks: item.task ? { [item.taskId]: item.task } : {} } }) };
    const v = makeVerbs({ stateDir, machine: 'worker-2' }, { board });
    const rejected = await v.run('approve', { verb: 'approve', taskId: item.taskId }, { taskId: 'maint-4' });
    assert.equal(rejected.ok, false, item.taskId);
    assert.equal(rejected.error, item.error, item.taskId);
    assert.equal(fs.existsSync(path.join(stateDir, 'agent-approvals.json')), false, item.taskId);
  }

  const stateDir = tmpDir();
  const noBoard = makeVerbs({ stateDir, machine: 'worker-2' });
  const unavailable = await noBoard.run('approve', { verb: 'approve', taskId: 'queued' }, { taskId: 'maint-5' });
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.error, 'approve-board-unavailable');
  assert.equal(fs.existsSync(path.join(stateDir, 'agent-approvals.json')), false);
});

test('approve：blocked note 子串不能代替结构化审批原因', async () => {
  const stateDir = tmpDir();
  const board = {
    snapshot: async () => ({
      ok: true,
      data: {
        tasks: {
          misleading: {
            mode: 'agent',
            machine: 'worker-2',
            status: 'blocked',
            goal: '必须拒绝',
            note: 'agent-approval-requiredness not-agent-approval-required',
          },
        },
      },
    }),
  };
  const v = makeVerbs({ stateDir, machine: 'worker-2' }, { board });
  const result = await v.run('approve', { verb: 'approve', taskId: 'misleading' }, { taskId: 'maint-marker' });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'approve-not-required');
  assert.equal(fs.existsSync(path.join(stateDir, 'agent-approvals.json')), false);
});

test('approve：maintenanceWriteEnabled=false 时沿用 runner 闸门', async () => {
  const stateDir = tmpDir();
  let spawnCalls = 0;
  const verbs = makeVerbs({ stateDir, machine: 'worker-2' }, {
    spawnImpl: () => { spawnCalls += 1; },
  });
  const payload = { verb: 'approve', taskId: 'task-1' };
  const parsed = parseMaintenanceGoal(JSON.stringify(payload) + '\nticket=not-a-ticket');
  assert.equal(parsed.ok, true);

  const runner = createMaintenanceRunner({
    config: { machine: 'worker-2', stateDir, maintenanceEnabled: true, maintenanceWriteEnabled: false },
    log: quietLog,
    version: 'test',
    verbs,
  });
  const result = await runner.run(parsed.spec, { taskId: 'maint-1' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'maint-write-disabled');
  assert.equal(spawnCalls, 0);
  assert.equal(fs.existsSync(path.join(stateDir, 'agent-approvals.json')), false);
});

// v2.6.28（安全审计 S-13）：dshExePath 直接插进 PowerShell 单引号串，路径里一个 ' 就能闭合引号。
// 用「单引号加倍」转义（而不是黑名单），既封住注入、又不误伤中文/Unicode 用户名路径。
test('restart：dshExePath 含单引号 → 单引号加倍转义后仍可执行（注入被封）', async () => {
  const dir = tmpDir();
  const exe = dir + "\\dsh'q.exe";
  fs.writeFileSync(exe, 'x');
  let spawned = null;
  const v = makeVerbs({
    maintenanceAllowRestart: true,
    dshExePath: exe,
    pwshPath: 'C:\\pwsh.exe',
  }, { spawnImpl: (cmd, args) => { spawned = { cmd, args }; } });
  const r = await v.run('restart', {}, { taskId: 't1' });
  assert.equal(r.ok, true);
  assert.ok(r.scriptPath && fs.existsSync(r.scriptPath));
  const script = fs.readFileSync(r.scriptPath, 'utf8');
  assert.ok(script.includes("dsh''q.exe"), '单引号被加倍转义');
  assert.ok(!script.includes("'dsh'q.exe'"), '未出现可闭合的原始单引号串');
  assert.match(script, /\$target/, '脚本含目标路径变量');
});

test('restart：dshExePath 含分号 → 不存在的路径仍拦住', async () => {
  const v = makeVerbs({
    maintenanceAllowRestart: true,
    dshExePath: 'C:\\dsh.exe; rm -rf /',
  });
  const r = await v.run('restart', {}, { taskId: 't1' });
  assert.equal(r.reason, MAINT_VERB_REASONS.RESTART_PATH);
});

// ── 端到端：票据签发 → 真实 runner（含 nonce 落盘）→ 真实 maint-verbs 写盘 ──
test('端到端：签发票据 → runner 消费 → maint-verbs 真写 config-set', async () => {
  const { keygen, signGoal } = await import('../../scripts/maint-ticket.mjs');
  const { createMaintenanceRunner, parseMaintenanceGoal } = await import('../../lib/worker/maintenance.js');

  const dir = tmpDir();
  const profileDir = path.join(dir, 'profile');
  fs.mkdirSync(profileDir, { recursive: true });
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  fs.writeFileSync(patchFile, samplePatch(), 'utf8');

  const keyFile = path.join(dir, 'maint-key.json');
  const { publicKeyB64 } = keygen({ out: keyFile });

  // dryRun 默认开（安全默认）：端到端要真写盘必须显式 dryRun:false
  const payloadText = JSON.stringify({ verb: 'config-set', dryRun: false, set: { agentBudgetMaxPerDay: 5, agentTimeoutMs: 60000 } });
  // v2.7.25（B-1）：票据必须绑定到下面 run 传的那个 taskId，否则 task-mismatch。
  const { goalText } = signGoal({ keyFile, payloadText, machine: 'worker-1', verb: 'config-set', taskId: 'e2e-real', ttlSec: 300 });

  const verbs = createMaintVerbs({
    config: { profileDir },
    log: quietLog,
    profileDir,
  });
  const runner = createMaintenanceRunner({
    config: {
      machine: 'worker-1',
      maintenanceEnabled: true,
      maintenanceWriteEnabled: true,
      maintAuthPublicKeys: [publicKeyB64],
      stateDir: dir,
      maintenanceOutDir: path.join(dir, 'payload'),
      profileDir,
    },
    log: quietLog,
    version: '2.7.0-test',
    verbs,
  });

  const spec = parseMaintenanceGoal(goalText).spec;
  assert.equal(spec.verb, 'config-set');
  const r = await runner.run(spec, { taskId: 'e2e-real' });
  assert.equal(r.status, 'done', r.note);

  const newText = fs.readFileSync(patchFile, 'utf8');
  assert.match(newText, /^ {8}agentBudgetMaxPerDay: 5$/m, 'agentBudgetMaxPerDay 落在 worker: 子块');
  assert.match(newText, /^ {8}agentTimeoutMs: 60000$/m);
  // nonce 已落盘（重放防线），且票据本身没进 note / payload
  assert.ok(fs.existsSync(path.join(dir, 'maint-used-nonces.json')));
  assert.doesNotMatch(String(r.note || ''), /ticket=/);
});
// v2.7.8：远程升级在 DSH 运行时 —— Windows 会 EPERM（包目录被占用）。
// 不允许重启时必须给可操作报错；允许重启时必须排入「停 DSH→换包→拉起」。
function lockedFs(pkgDir) {
  const wrapper = Object.create(fs);
  wrapper.renameSync = (a, b) => {
    if (String(a) === String(pkgDir)) {
      const err = new Error('EPERM: operation not permitted, rename');
      err.code = 'EPERM';
      throw err;
    }
    return fs.renameSync(a, b);
  };
  return wrapper;
}

test('upgrade：换名成功且已开重启许可 → 自动排入重启（v2.7.10）', async () => {
  const pkgDir = tmpDir();
  const installDir = tmpDir();
  fs.writeFileSync(path.join(installDir, 'old.txt'), 'old', 'utf8');
  const { tgzPath, hash } = await makeTgz('@wfcj/dsh-job-board', '2.7.10', { path: 'new.txt', content: 'new' });
  const fileName = path.basename(tgzPath);
  fs.copyFileSync(tgzPath, path.join(pkgDir, fileName));
  const calls = [];
  const spawnImpl = (exe, args, opts) => { calls.push({ exe, args, opts }); return { pid: 1 }; };
  const v = makeVerbs(
    { maintenancePkgDir: pkgDir, maintenanceAllowRestart: true, dshExePath: process.execPath },
    { spawnImpl, pkgDir: installDir },
  );
  const r = await v.run('upgrade', { file: fileName, sha256: hash }, { taskId: 't-r' });
  assert.equal(r.ok, true);
  assert.equal(r.queued, true, r.note);
  assert.match(r.note, /自动重启|已排入/);
  assert.ok(r.logFile && /\.log$/.test(String(r.logFile)), '回执必须回传 logFile');
  // v2.8.9：重启不再起 inline 助手，而是注册 DSHBounceInline（+5s）
  const cmdLine = calls[0].args.join(' ');
  assert.match(cmdLine, /DSHBounceInline/);
  assert.ok(!cmdLine.includes('Start-ScheduledTask'), '不许注册后立即触发');
  assert.ok(r.scriptPath && fs.existsSync(r.scriptPath), '应回传一次性重启脚本路径');
  const script = fs.readFileSync(r.scriptPath, 'utf8');
  assert.match(script, /Stop-Process/);
  assert.match(script, /Get-Process/);
  assert.match(script, /Start-Process -FilePath/);
  assert.ok(!/Move-Item/.test(script), '只重启时不该再动目录');
});

test('restart：安装树里的 restart-dsh-once.ps1（清单 sha 匹配）→ 计划任务（v2.8.7 F-03）', async () => {
  const pkgDir = tmpDir();
  const installDir = tmpDir();
  fs.writeFileSync(path.join(installDir, 'old.txt'), 'old', 'utf8');
  const rel = 'scripts/deploy/restart-dsh-once.ps1';
  const relHelper = 'scripts/deploy/restart-dsh-helper.ps1';
  const body = '# dummy restarter\n';
  const helperBody = '# dummy helper\n';
  const sha = crypto.createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex');
  const shaHelper = crypto.createHash('sha256').update(Buffer.from(helperBody, 'utf8')).digest('hex');
  const manifest = JSON.stringify({
    version: '2.7.11',
    files: [
      { path: rel, bytes: Buffer.byteLength(body), sha256: sha },
      { path: relHelper, bytes: Buffer.byteLength(helperBody), sha256: shaHelper },
    ],
  });
  const { tgzPath, hash } = await makeTgz('@wfcj/dsh-job-board', '2.7.11', [
    { path: rel, content: body },
    { path: relHelper, content: helperBody },
    { path: 'install-manifest.json', content: manifest },
  ]);
  const fileName = path.basename(tgzPath);
  fs.copyFileSync(tgzPath, path.join(pkgDir, fileName));
  const calls = [];
  const spawnImpl = (exe, args, opts) => { calls.push({ exe, args, opts }); return { pid: 1 }; };
  const v = makeVerbs(
    { maintenancePkgDir: pkgDir, maintenanceAllowRestart: true, dshExePath: process.execPath },
    { spawnImpl, pkgDir: installDir },
  );
  const r = await v.run('upgrade', { file: fileName, sha256: hash }, { taskId: 't-sched' });
  assert.equal(r.ok, true, r.note);
  assert.equal(r.queued, true, r.note);
  assert.match(String(r.note || ''), /计划任务/, '回执应说明走计划任务重启');
  const restarter = path.join(installDir, rel);
  assert.ok(fs.existsSync(restarter), '换包后安装树里应有 restart-dsh-once.ps1');
  const hit = calls.find((c) => Array.isArray(c.args) && c.args.includes(restarter));
  assert.ok(hit, '应以 -File 调用安装树里的 restart-dsh-once.ps1：' + JSON.stringify(calls.map((c) => c.args)));
  assert.equal(hit.args[0], '-NoLogo');
  assert.ok(hit.args.includes('Bypass'), '应带 -ExecutionPolicy Bypass');
  assert.ok(!calls.some((c) => Array.isArray(c.args) && c.args.includes('DSHBounceInline')), '可信 restarter 存在时不应再自建 DSHBounceInline');
});

test('restart：安装清单 sha256 不匹配 → 拒绝该重启器并回退 inline（v2.8.7 F-03）', async () => {
  const pkgDir = tmpDir();
  const installDir = tmpDir();
  const rel = 'scripts/deploy/restart-dsh-once.ps1';
  const body = '# tampered\n';
  const bogus = 'deadbeef'.repeat(8);
  fs.mkdirSync(path.join(installDir, 'scripts', 'deploy'), { recursive: true });
  fs.writeFileSync(path.join(installDir, rel), body, 'utf8');
  fs.writeFileSync(path.join(installDir, 'install-manifest.json'), JSON.stringify({ version: '2.7.11', files: [{ path: rel, bytes: Buffer.byteLength(body), sha256: bogus }] }), 'utf8');
  const calls = [];
  const spawnImpl = (exe, args, opts) => { calls.push({ exe, args, opts }); return { pid: 1 }; };
  const v2 = makeVerbs(
    { maintenancePkgDir: pkgDir, maintenanceAllowRestart: true, dshExePath: process.execPath },
    { spawnImpl, pkgDir: installDir },
  );
  const r2 = await v2.run('restart', {}, { taskId: 't-badsha' });
  assert.equal(r2.ok, true, r2.note);
  assert.ok(!calls.some((c) => Array.isArray(c.args) && c.args.includes(path.join(installDir, rel))), 'sha 不匹配的 restarter 不得被执行');
});

test('upgrade：DSH 占用包目录（EPERM）且未开重启许可 → 明确提示而非裸 EPERM', async () => {
  const pkgDir = tmpDir();
  const installDir = tmpDir();
  fs.writeFileSync(path.join(installDir, 'old.txt'), 'old', 'utf8');
  const { tgzPath, hash } = await makeTgz('@wfcj/dsh-job-board', '2.7.8', { path: 'new.txt', content: 'new' });
  const fileName = path.basename(tgzPath);
  fs.copyFileSync(tgzPath, path.join(pkgDir, fileName));
  const v = makeVerbs({ maintenancePkgDir: pkgDir }, { fs: lockedFs(installDir), pkgDir: installDir });
  const r = await v.run('upgrade', { file: fileName, sha256: hash }, { taskId: 't-ep' });
  assert.equal(r.ok, false);
  assert.equal(r.status, 'blocked');
  assert.equal(r.reason, MAINT_VERB_REASONS.INSTALL_FAILED);
  assert.match(r.note, /maintenanceAllowRestart/);
  // 旧内容必须还在（回滚成功）
  assert.ok(fs.existsSync(path.join(installDir, 'old.txt')));
  // 暂存目录必须清理（不得留 <installDir>.stage-*；只按本用例前缀判，避免误数别人的临时目录）
  const stagePrefix = path.basename(installDir) + '.stage-';
  const leftovers = fs.readdirSync(path.dirname(installDir)).filter((n) => n.startsWith(stagePrefix));
  assert.equal(leftovers.length, 0, '暂存目录应清理');
});

test('upgrade：EPERM + 已开重启许可 → 注册计划任务换包（不再 inline 助手，v2.8.7 F-02）', async () => {
  const pkgDir = tmpDir();
  const installDir = tmpDir();
  fs.writeFileSync(path.join(installDir, 'old.txt'), 'old', 'utf8');
  const { tgzPath, hash } = await makeTgz('@wfcj/dsh-job-board', '2.7.8', { path: 'new.txt', content: 'new' });
  const fileName = path.basename(tgzPath);
  fs.copyFileSync(tgzPath, path.join(pkgDir, fileName));
  const calls = [];
  const spawnImpl = (exe, args, opts) => { calls.push({ exe, args, opts }); return { pid: 1 }; };
  const v = makeVerbs(
    { maintenancePkgDir: pkgDir, maintenanceAllowRestart: true, dshExePath: process.execPath },
    { fs: lockedFs(installDir), spawnImpl, pkgDir: installDir },
  );
  const r = await v.run('upgrade', { file: fileName, sha256: hash }, { taskId: 't-eq' });
  assert.equal(r.ok, true, r.note);
  assert.equal(r.queued, true);
  assert.equal(r.version, '2.7.8');
  assert.equal(r.mode, 'scheduled-install', '应走计划任务换包');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].args.includes('-Command'), '应通过 -Command 注册计划任务');
  const cmd = calls[0].args[calls[0].args.length - 1];
  assert.match(cmd, /Register-ScheduledTask/);
  assert.match(cmd, /DSHUpgradeSwap/);
  assert.match(cmd, /-WindowStyle Hidden/);
  assert.match(cmd, /AddSeconds\(8\)/);
  assert.match(String(r.note || ''), /spawn 成功 ≠/, '回执必须写明 spawn 成功不等于安装/重启成功');
  assert.ok(r.logFile && /\.log$/.test(String(r.logFile)));
  assert.ok(r.scriptPath && fs.existsSync(r.scriptPath), '安装脚本应写到 %TEMP%');
  const text = fs.readFileSync(r.scriptPath, 'utf8');
  assert.match(text, /Stop-Process -Id \d+ -Force/);
  assert.match(text, /Move-Item -LiteralPath/);
  assert.match(text, /Start-Process -FilePath/);
  assert.doesNotMatch(text, /Unregister-ScheduledTask/, 'v2.8.12：脚本不得自注销计划任务（会截断日志/退出码）');
  assert.match(text, /recovery start/, '换包/启动失败后必须尝试把 DSH 拉起来（外审 A P1-2）');
  assert.match(text, /recovery-start-succeeded/, '恢复拉起结果必须写入日志（外审 Gemini V2 P1-2）');
  assert.match(text, /recovery-start-failed/, '恢复拉起失败也必须写入日志（外审 Gemini V2 P1-2）');
  fs.unlinkSync(r.scriptPath);
  assert.ok(calls[0].opts.detached !== true);
});

test('config-set：4 空格缩进的 patch 不被改坏（外审 F-04）', async (t) => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  fs.writeFileSync(patchFile, [
    '- insert:',
    '    - id: team',
    '      config:',
    "          boardUrl: 'http://x'",
    '          shellTimeoutMs: 120000',
    '          worker:',
    '              pollMs: 2000',
  ].join('\n') + '\n', 'utf8');
  const v = makeVerbs({ profileDir }, { now: () => 1700000000000 });
  const r = await v.run('config-set', { set: { shellTimeoutMs: 60000, agentBudgetMaxPerDay: 5 }, dryRun: false }, { taskId: 't-wide' });
  assert.equal(r.ok, true, r.note);
  const out = fs.readFileSync(patchFile, 'utf8');
  try {
    parseYamlWithPython(out);
  } catch (err) {
    if (isPythonUnavailable(err)) {
      t.skip('环境缺少 Python/PyYAML，跳过 YAML 真解析校验');
      return;
    }
    throw err;
  }
  assert.match(out, /^ {10}shellTimeoutMs: 60000$/m, 'config 子键应保持 10 空格缩进');
  assert.match(out, /^ {14}agentBudgetMaxPerDay: 5$/m, 'worker 子键应保持 14 空格缩进');
  assert.match(out, /^ {14}pollMs: 2000$/m, '原有 worker 键不应被重排');
});

// ── v2.8.9：注册器退出码 / 清单生成 / 重启器完整性 ─────────────────────

function fakeExitChild(code) {
  const handlers = {};
  return {
    pid: 12345,
    kill() {},
    once(ev, cb) {
      (handlers[ev] = handlers[ev] || []).push(cb);
      if (ev === 'exit') setTimeout(() => cb(code), 0);
      return this;
    },
    on(ev, cb) { return this.once(ev, cb); },
  };
}

test('upgrade：换包成功后落 install-manifest.json（远程升级也带清单）', async () => {
  const pkgDir = tmpDir();
  const installDir = tmpDir();
  fs.writeFileSync(path.join(installDir, 'old.txt'), 'old', 'utf8');
  const { tgzPath, hash } = await makeTgz('@wfcj/dsh-job-board', '2.7.12', { path: 'new.txt', content: 'new' });
  const fileName = path.basename(tgzPath);
  fs.copyFileSync(tgzPath, path.join(pkgDir, fileName));
  const v = makeVerbs({ maintenancePkgDir: pkgDir }, { pkgDir: installDir });
  const r = await v.run('upgrade', { file: fileName, sha256: hash }, { taskId: 't-mf' });
  assert.equal(r.ok, true, r.note);
  const mfPath = path.join(installDir, 'install-manifest.json');
  assert.ok(fs.existsSync(mfPath), '升级后必须生成安装清单（否则后续重启全部不可信）');
  const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
  assert.equal(mf.version, '2.7.12');
  assert.ok(mf.files.some((f) => f.path === 'new.txt'));
});

test('restart：注册器退出码非 0 → 失败关闭（报计划任务注册失败）', async () => {
  const dshExe = tmpDir() + '\\dsh.exe';
  fs.writeFileSync(dshExe, 'x');
  const v = makeVerbs({
    maintenanceAllowRestart: true,
    dshExePath: dshExe,
    pwshPath: 'C:\\pwsh.exe',
  }, { spawnImpl: () => fakeExitChild(1) });
  const r = await v.run('restart', {}, { taskId: 't-regfail' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, MAINT_VERB_REASONS.SPAWN_FAILED);
  assert.match(r.note, /计划任务注册失败/);
});

test('upgrade：EPERM + 注册失败 → blocked 且不留 stage', async () => {
  const pkgDir = tmpDir();
  const installDir = tmpDir();
  fs.writeFileSync(path.join(installDir, 'old.txt'), 'old', 'utf8');
  const { tgzPath, hash } = await makeTgz('@wfcj/dsh-job-board', '2.7.13', { path: 'new.txt', content: 'new' });
  const fileName = path.basename(tgzPath);
  fs.copyFileSync(tgzPath, path.join(pkgDir, fileName));
  const v = makeVerbs(
    { maintenancePkgDir: pkgDir, maintenanceAllowRestart: true, dshExePath: process.execPath },
    { fs: lockedFs(installDir), pkgDir: installDir, spawnImpl: () => fakeExitChild(1) },
  );
  const r = await v.run('upgrade', { file: fileName, sha256: hash }, { taskId: 't-regfail' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, MAINT_VERB_REASONS.SPAWN_FAILED);
  assert.match(r.note, /计划任务注册失败/);
  const stagePrefix = path.basename(installDir) + '.stage-';
  const leftovers = fs.readdirSync(path.dirname(installDir)).filter((n) => n.startsWith(stagePrefix));
  assert.equal(leftovers.length, 0, '注册失败后必须清理 stage 目录');
});

test('restart：helper 被篡改 → 拒绝 restarter，改走 DSHBounceInline（外审 R-03）', async () => {
  const pkgDir = tmpDir();
  const installDir = tmpDir();
  const rel = 'scripts/deploy/restart-dsh-once.ps1';
  const relHelper = 'scripts/deploy/restart-dsh-helper.ps1';
  const body = '# once\n';
  const helperBody = '# helper\n';
  fs.mkdirSync(path.join(installDir, 'scripts', 'deploy'), { recursive: true });
  fs.writeFileSync(path.join(installDir, rel), body, 'utf8');
  fs.writeFileSync(path.join(installDir, relHelper), helperBody, 'utf8');
  const sha = crypto.createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex');
  fs.writeFileSync(path.join(installDir, 'install-manifest.json'), JSON.stringify({
    version: '2.8.9',
    files: [
      { path: rel, bytes: Buffer.byteLength(body), sha256: sha },
      { path: relHelper, bytes: Buffer.byteLength(helperBody), sha256: 'deadbeef'.repeat(8) },
    ],
  }), 'utf8');
  const calls = [];
  const v = makeVerbs(
    { maintenanceAllowRestart: true, dshExePath: process.execPath, pwshPath: 'C:\\pwsh.exe' },
    { pkgDir: installDir, spawnImpl: (cmd, args) => { calls.push({ cmd, args }); } },
  );
  const r = await v.run('restart', {}, { taskId: 't-tamper' });
  assert.equal(r.ok, true, r.note);
  assert.ok(!calls.some((c) => Array.isArray(c.args) && c.args.includes(path.join(installDir, rel))), 'helper 被篡改时不得执行 restarter');
  assert.ok(calls.some((c) => String(c.args.join(' ')).includes('DSHBounceInline')), '应改走自建计划任务');
});

test('config-set：worker: 行尾注释不再产生重复 worker 块（外审 R-05）', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  fs.writeFileSync(patchFile, [
    '- insert:',
    '    - id: team',
    '      config:',
    "        boardUrl: 'http://x'",
    '        worker: # 子块注释',
    '          pollMs: 1500',
  ].join('\n') + '\n', 'utf8');
  const v = makeVerbs({ profileDir }, { now: () => 1700000000000 });
  const r = await v.run('config-set', { set: { agentBudgetMaxPerDay: 7 }, dryRun: false }, { taskId: 't-cmt' });
  assert.equal(r.ok, true, r.note);
  const out = fs.readFileSync(patchFile, 'utf8');
  assert.equal((out.match(/^\s*worker:/gm) || []).length, 1, 'worker: 只能有一个');
  assert.match(out, /pollMs: 1500/);
  assert.match(out, /agentBudgetMaxPerDay: 7/);
});

test('config-set：team 块里重复 config: → 拒绝写入（不 last-wins 丢键）', async () => {
  const profileDir = tmpDir();
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  fs.writeFileSync(patchFile, [
    '- insert:',
    '    - id: team',
    '      config:',
    "        boardUrl: 'http://x'",
    '      config:',
    "        machine: 'worker-1'",
  ].join('\n') + '\n', 'utf8');
  const before = fs.readFileSync(patchFile, 'utf8');
  const v = makeVerbs({ profileDir }, { now: () => 1700000000000 });
  const r = await v.run('config-set', { set: { agentBudgetMaxPerDay: 7 }, dryRun: false }, { taskId: 't-dup' });
  assert.equal(r.ok, false);
  assert.match(String(r.note || r.reason || ''), /重复|config:/);
  assert.equal(fs.readFileSync(patchFile, 'utf8'), before, '拒绝写入时文件必须不动');
});


// ── v2.8.10（外审 A P2-3）：计划任务注册契约与 marker 反向用例 ──────────────

test('restart：注册命令契约（绝对 $pwsh、5s 触发、IgnoreNew、不自行 Start）', async () => {
  const dir = tmpDir();
  const exe = path.join(dir, 'dsh.exe');
  fs.writeFileSync(exe, '', 'utf8');
  let regCmd = '';
  const spawnImpl = (_cmd, args) => {
    const idx = args.indexOf('-Command');
    regCmd = idx >= 0 ? String(args[idx + 1]) : args.join(' ');
    const m = regCmd.match(/Set-Content\s+-LiteralPath\s+'([^']+)'/);
    const child = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      if (m && m[1]) fs.writeFileSync(m[1], 'REGISTERED 2026-11-27T00:00:00Z\n', 'utf8');
      child.emit('exit', 0);
    });
    return child;
  };
  const v = makeVerbs(
    { maintenanceAllowRestart: true, dshExePath: exe, stateDir: dir },
    { spawnImpl, pkgDir: dir },
  );
  const r = await v.run('restart', {}, { taskId: 't-reg-contract' });
  assert.equal(r.ok, true, r.note);
  assert.match(regCmd, /\$pwsh\s*=\s*\(Get-Process\s+-Id\s+\$PID\)\.Path/);
  assert.match(regCmd, /New-ScheduledTaskAction\s+-Execute\s+\$pwsh/);
  assert.match(regCmd, /New-ScheduledTaskTrigger\s+-Once\s+-At\s+\(Get-Date\)\.AddSeconds\(5\)/);
  assert.match(regCmd, /-MultipleInstances\s+IgnoreNew/);
  assert.doesNotMatch(regCmd, /Start-ScheduledTask/);
  assert.doesNotMatch(regCmd, /-Execute\s+'pwsh\.exe'/);
});

test('restart：注册器 exit 0 但不写 marker → blocked（假成功必须被识破）', async () => {
  const dir = tmpDir();
  const exe = path.join(dir, 'dsh.exe');
  fs.writeFileSync(exe, '', 'utf8');
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => child.emit('exit', 0));
    return child;
  };
  const v = makeVerbs(
    { maintenanceAllowRestart: true, dshExePath: exe, stateDir: dir },
    { spawnImpl, pkgDir: dir },
  );
  const r = await v.run('restart', {}, { taskId: 't-no-marker' });
  assert.equal(r.ok, false);
  assert.equal(r.status, 'blocked');
  assert.match(String(r.note || ''), /计划任务注册失败/);
});
