// maintenance 只读通道（v2.6.12）：解析 / 脱敏 / 落盘 / 执行器 / 分流。
// 断言的重点不是「能跑」，而是它**不可能**变成第二条 exec 通路。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  MAINTENANCE_VERBS,
  MAX_LOG_LINES,
  DEFAULT_LOG_LINES,
  NOTE_MAX,
  parseMaintenanceGoal,
  redactConfig,
  sanitizeUrl,
  writePayload,
  createMaintenanceRunner,
} from '../../lib/worker/maintenance.js';
import { parseTaskSpec } from '../../lib/worker/task-spec.js';
import { createTaskExecutor } from '../../lib/worker/executor.js';

const quietLog = { info() {}, warn() {}, error() {}, debug() {}, tail: () => [] };

function makeRunner(overrides = {}, opts = {}) {
  return createMaintenanceRunner({
    config: { machine: 'worker-3', workerMode: 'on', ...overrides },
    log: quietLog,
    version: '2.6.12',
    statusFn: () => ({ mode: 'on', running: true, maxConcurrent: 1, stats: { claimed: 3, done: 2 }, jobs: [] }),
    ...opts,
  });
}

// ── 任务书解析 ──────────────────────────────────────────────────────────

test('parseMaintenanceGoal：裸动词与大小写归一', () => {
  assert.deepEqual(parseMaintenanceGoal('version').spec, { verb: 'version' });
  assert.deepEqual(parseMaintenanceGoal('  LOGS  ').spec, { verb: 'logs', lines: DEFAULT_LOG_LINES });
});

test('parseMaintenanceGoal：JSON 形态给 logs 带行数', () => {
  assert.deepEqual(parseMaintenanceGoal('{"verb":"logs","lines":80}').spec, { verb: 'logs', lines: 80 });  // 纯数字字符串是自然写法（工具参数常被序列化成字符串），照收
  assert.equal(parseMaintenanceGoal('{"verb":"logs","lines":"120"}').spec.lines, 120);
});

test('parseMaintenanceGoal：只认整数——数组/布尔/小数/十六进制都拒（README 说「纯数字」）', () => {
  // 审计 P3：`Number([50])`=50、`Number(true)`=1、`Number('0x10')`=16 会让
  // 「纯数字」这句承诺变成谎话，也会让日志行数凭空翻倍。
  for (const bad of [[50], true, 12.7, '0x10', '12.7', {}, ' 80x']) {
    const r = parseMaintenanceGoal(JSON.stringify({ verb: 'logs', lines: bad }));
    assert.equal(r.ok, false, `lines=${JSON.stringify(bad)} 应该被拒`);
    assert.match(r.error, /整数/);
  }
});

test('parseMaintenanceGoal：动词表外的输入一律拒绝', () => {
  assert.equal(parseMaintenanceGoal('').ok, false);
  assert.equal(parseMaintenanceGoal('reboot').ok, false);
  assert.equal(parseMaintenanceGoal('upgrade-2.6.12').ok, false);
  assert.equal(parseMaintenanceGoal('{"verb":"sh"}').ok, false);
  // 以 { 开头但不是 JSON：不能悄悄退回「当裸动词」再被拒成 verb-unknown
  assert.match(parseMaintenanceGoal('{"verb":').error, /不是合法 JSON/);
});

test('parseMaintenanceGoal：logs 行数越界即拒（不接受 0 / 负数 / 超大）', () => {
  for (const bad of [0, -1, MAX_LOG_LINES + 1, 'abc']) {
    const r = parseMaintenanceGoal(JSON.stringify({ verb: 'logs', lines: bad }));
    assert.equal(r.ok, false, `lines=${bad} 应该被拒`);
  }
});

test('parseMaintenanceGoal：动词表是冻结常量，不接受注入', () => {
  assert.deepEqual([...MAINTENANCE_VERBS], ['version', 'status', 'config', 'logs']);
  assert.throws(() => MAINTENANCE_VERBS.push('exec'), TypeError);
});

// ── 配置脱敏 ────────────────────────────────────────────────────────────

test('redactConfig：token 永不出现，白名单式重建', () => {
  const red = redactConfig({
    boardUrl: 'http://192.0.2.40:8965',
    machine: 'worker-3',
    token: 'super-secret-token',
    npmToken: 'npm_x',
    someFutureSecret: 'leak-me',
  });
  const json = JSON.stringify(red);
  assert.equal(json.includes('super-secret-token'), false);
  assert.equal(json.includes('npm_x'), false);
  // 白名单式重建：没写进 out 的键默认不出现（加字段时安全的失败方向）
  assert.equal(json.includes('leak-me'), false);
  assert.equal(red.boardUrl, 'http://192.0.2.40:8965');
});

test('redactConfig：boardUrl 里的 userinfo 与 query 凭证必须打码（板子的 redact 不管这些）', () => {
  // 审计 P1-#2：板子侧 redact() 只认 `x-board-token` / `token=` 之类，裸 userinfo 不管；
  // 而 config 动词是把 boardUrl 原样送上板子的 —— 不打码就等于把凭证写进 state 和面板。
  const red = redactConfig({ boardUrl: 'http://u:hunter2@10.0.0.5:8965/?token=abc123&machine=worker-3' });
  assert.equal(red.boardUrl.includes('hunter2'), false);
  assert.equal(red.boardUrl.includes('abc123'), false);
  assert.match(red.boardUrl, /machine=worker-3/, '非凭证的 query 要保住，排障要看');
  assert.equal(sanitizeUrl('not a url?a=1&token=zzz').includes('zzz'), false);
  assert.equal(sanitizeUrl(''), '');
});

test('sanitizeUrl：fragment / 复合键名 / 非 URL 串里的 userinfo 也必须关掉（审计二轮）', () => {
  // ① fragment：OAuth 隐式流把凭证放 `#access_token=…`，旧版只看 searchParams
  const frag = sanitizeUrl('http://h:8965/#access_token=frag-secret-1');
  assert.equal(frag.includes('frag-secret-1'), false, `fragment 里的 token 漏了：${frag}`);
  assert.equal(sanitizeUrl('http://h:8965/#/cb?access_token=at-secret-2').includes('at-secret-2'), false);
  // 裸票据（整段 hash 就是一张高熵串）
  assert.equal(sanitizeUrl('http://h:8965/#deadbeefcafe12345678').includes('deadbeefcafe12345678'), false);
  // 不带凭证的 hash 要保住（前端路由）
  assert.match(sanitizeUrl('http://h:8965/#/settings'), /#\/settings/);

  // ② 复合键名：锚死的 `^token$` 挡不住线上真实写法
  for (const url of [
    'http://h:8965/?x-board-token=bt-secret',
    'http://h:8965/?board_token=bt-secret',
    'http://h:8965/?X-Amz-Signature=sig-secret',
    'http://h:8965/?X-Amz-Security-Token=sts-secret',
  ]) {
    const out = sanitizeUrl(url);
    assert.equal(/bt-secret|sig-secret|sts-secret/.test(out), false, `复合键名漏了：${out}`);
  }

  // ③ 非 URL 串：`u:p@host` 被当成 scheme `u:` 时 userinfo 仍在字面里
  assert.equal(sanitizeUrl('u:hunter2@10.0.0.5:8965/x?token=1').includes('hunter2'), false);
  assert.equal(sanitizeUrl('//u:hunter2@host/x').includes('hunter2'), false);
  assert.equal(sanitizeUrl('not a url token=zzz').includes('zzz'), false);

  // 不带凭证的地址必须原样（排障时 config 输出要能和本机配置对上）
  assert.equal(sanitizeUrl('http://h:8965'), 'http://h:8965');
});

test('sanitizeUrl：分号分隔 / 百分号等号 / 空格键名 / JSON fragment 也要打码（审计三轮）', () => {
  // 这四类都不是 WHATWG 眼里的 `k=v`：`;` 被当成值的一部分、`%3D` 让等号变成键名的一部分、
  // 空格键名切断了前缀/后缀匹配、JSON 用的是 `:`。只有整串字面扫才抓得住。
  const cases = [
    ['http://h:8965/?a=1;token=semi-secret-1', 'semi-secret-1'],
    ['http://h:8965/?a=1;access_token=semi-secret-2', 'semi-secret-2'],
    ['http://h:8965/?token%3Dpct-secret-1', 'pct-secret-1'],
    ['http://h:8965/?sig%3Dpct-secret-2', 'pct-secret-2'],
    ['http://h:8965/?access%20token=sp-secret-1', 'sp-secret-1'],
    ['http://h:8965/?access+token=sp-secret-2', 'sp-secret-2'],
    ['http://h:8965/#{"token":"json-secret-1"}', 'json-secret-1'],
    ['http://h:8965/#{"api_key":"json-secret-2"}', 'json-secret-2'],
  ];
  for (const [url, secret] of cases) {
    const out = sanitizeUrl(url);
    assert.equal(out.includes(secret), false, `漏了 ${secret}：${out}`);
  }
  // 非凭证的部分要保住：排障时得看清是哪台机器、哪个地址
  assert.match(sanitizeUrl('http://h:8965/?machine=worker-3&token=zzz'), /machine=worker-3/);
  assert.equal(sanitizeUrl('http://h:8965/?machine=worker-3'), 'http://h:8965/?machine=worker-3');
});

test('sanitizeUrl：fragment 与「解析不了的整串」里未知键名也打码（三轮回退修复）', () => {
  // 键名门控是用来保住 `?machine=worker-3` 这类排障信息的；fragment 与非 URL 串没有 query 约定，
  // `#ticket=`/`#otp=`/`#code=` 都是凭证写法 ⇒ 那里必须全打，否则等于把凭证放出去。
  for (const [url, secret] of [
    ['http://h:8965/#ticket=tk-secret-1', 'tk-secret-1'],
    ['http://h:8965/#sessid=sess-secret-1', 'sess-secret-1'],
    ['http://h:8965/#otp=otp-secret-1', 'otp-secret-1'],
    ['not a url ticket=tk-secret-2', 'tk-secret-2'],
  ]) {
    assert.equal(sanitizeUrl(url).includes(secret), false, `漏了 ${secret}：${sanitizeUrl(url)}`);
  }
  // 普通前端路由 hash 不含键值对，必须原样
  assert.equal(sanitizeUrl('http://h:8965/#/settings'), 'http://h:8965/#/settings');
  assert.equal(sanitizeUrl('http://h:8965/#/cb?x=1'), 'http://h:8965/#/cb?x=***');
});

test('redactConfig：白名单原样给出（这正是远程被拒的答案）', () => {
  const red = redactConfig({ allowlist: ['C:\\tools\\a.ps1'], agentAllowlist: ['C:\\tools\\b.ps1'] });
  assert.deepEqual(red.allowlist, ['C:\\tools\\a.ps1']);
  assert.deepEqual(red.agentAllowlist, ['C:\\tools\\b.ps1']);
});

// ── payload 落盘 ────────────────────────────────────────────────────────

test('writePayload：没配目录就不写，配了相对路径就报错（不抛）', () => {
  assert.deepEqual(writePayload('', { a: 1 }), { path: '', error: '' });
  const rel = writePayload('relative\\dir', { a: 1 });
  assert.equal(rel.path, '');
  assert.match(rel.error, /不是绝对路径/);
});

test('writePayload：绝对路径 → <root>/<machine>/<task>-<verb>.json，UTF-8 无 BOM', () => {
  const writes = [];
  const fakeFs = {
    mkdirSync() {},
    writeFileSync(file, body) {
      writes.push({ file, body });
    },
  };
  const root = path.join(path.parse(process.cwd()).root, 'maint-out');
  const out = writePayload(root, { ok: true, verb: 'logs' }, { fs: fakeFs, machine: 'worker-3', taskId: 'bd-abc-123', verb: 'logs' });
  assert.equal(out.error, '');
  assert.equal(out.path, path.join(root, 'worker-3', 'bd-abc-123-logs.json'));
  assert.equal(writes.length, 1);
  const body = writes[0].body;
  assert.equal(body.charCodeAt(0), '{'.charCodeAt(0), '不许带 BOM');
  assert.equal(JSON.parse(body).verb, 'logs');
});

test('writePayload：盘根（`Z:\`）不能因为多拼一个分隔符就静默不落盘（审计二轮）', () => {
  // `path.resolve('Z:\\')` 已自带尾分隔符，旧代码再 + path.sep 得到 `Z:\\` ⇒ 任何文件都不匹配，
  // 配置成共享盘根（这功能的目标场景）就一条 payload 都不落，只留一句 warn。
  const writes = [];
  const fakeFs = { mkdirSync() {}, writeFileSync(file) { writes.push(file); } };
  const root = path.parse(process.cwd()).root; // 本机就是某个盘根，如 `C:\`
  assert.ok(root.endsWith(path.sep), '前提：盘根自带尾分隔符');
  const out = writePayload(root, { ok: true }, { fs: fakeFs, machine: 'worker-3', taskId: 'bd-9', verb: 'logs' });
  assert.equal(out.error, '');
  assert.equal(out.path, path.join(root, 'worker-3', 'bd-9-logs.json'));
  assert.equal(writes.length, 1, '盘根下必须真的写一次');
});

test('writePayload：`..` / 保留名 / 尾随点都不许把文件写出 maintenanceOutDir', () => {
  const root = path.join(path.parse(process.cwd()).root, 'maint-out');
  const cases = [
    { machine: '..', taskId: 'bd-1', verb: 'logs', expect: path.join(root, 'machine', 'bd-1-logs.json') },
    { machine: '....', taskId: 'bd-2', verb: 'logs', expect: path.join(root, 'machine', 'bd-2-logs.json') },
    { machine: 'CON', taskId: 'bd-3', verb: 'logs', expect: path.join(root, 'machine', 'bd-3-logs.json') },
    { machine: 'worker-3', taskId: '../../evil', verb: 'logs', expect: path.join(root, 'worker-3', 'evil-logs.json') },
    { machine: 'worker-3', taskId: 'bd-4', verb: '..', expect: path.join(root, 'worker-3', 'bd-4-payload.json') },
  ];
  for (const c of cases) {
    const fakeFs = { mkdirSync() {}, writeFileSync() {} };
    const out = writePayload(root, { ok: true }, { fs: fakeFs, machine: c.machine, taskId: c.taskId, verb: c.verb });
    assert.equal(out.error, '', `不应报错：${JSON.stringify(c)}`);
    assert.equal(out.path, c.expect);
    assert.ok(path.resolve(out.path).startsWith(path.resolve(root) + path.sep), '不许跑出 root');
  }
});

test('writePayload：写盘失败只回错误，不抛（盘没映射不该让整条任务失败）', () => {
  const fakeFs = {
    mkdirSync() {
      throw new Error('EPERM');
    },
  };
  const root = path.join(path.parse(process.cwd()).root, 'maint-out');
  const out = writePayload(root, { ok: true }, { fs: fakeFs, machine: 'worker-3', taskId: 't1', verb: 'logs' });
  assert.equal(out.path, '');
  assert.match(out.error, /EPERM/);
});

// ── 执行器 ──────────────────────────────────────────────────────────────

test('runner：开关关闭 → blocked/maint-disabled，不出任何数据', async () => {
  const r = makeRunner({ maintenanceEnabled: false });
  assert.equal(r.enabled, false);
  const out = await r.run({ verb: 'version' }, { taskId: 't1' });
  assert.equal(out.status, 'blocked');
  assert.equal(out.reason, 'maint-disabled');
  assert.equal(out.payload, undefined);
});

test('runner：version → 自报版本/平台/开关，artifact 为空（没配 outDir）', async () => {
  const out = await makeRunner().run({ verb: 'version' }, { taskId: 't1' });
  assert.equal(out.status, 'done');
  assert.equal(out.stage, 'maint');
  assert.equal(out.payload.data.plugin, '2.6.12');
  assert.equal(out.artifact, '');
  assert.match(out.note, /^stage=maint verb=version ok=1 plugin=2\.6\.12/);
  assert.ok(out.note.length <= NOTE_MAX);
});

test('runner：version 摘要必须带 inst=（v2.7.25 审计 B3-2，面板靠它自证重启）', async () => {
  const out = await makeRunner({}, { getInstanceId: () => 'worker-3-1-abc123' }).run({ verb: 'version' }, { taskId: 't1' });
  assert.equal(out.status, 'done');
  assert.equal(out.payload.data.inst, 'worker-3-1-abc123');
  assert.match(out.note, /inst=worker-3-1-abc123/);
  assert.ok(out.note.length <= NOTE_MAX);
});

test('runner：getInstanceId 抛错不让 version 整条失败（inst 退化成 ?）', async () => {
  const out = await makeRunner({}, { getInstanceId: () => { throw new Error('boom'); } }).run({ verb: 'version' }, { taskId: 't1' });
  assert.equal(out.status, 'done');
  assert.equal(out.payload.data.inst, '');
  assert.match(out.note, /inst=\?/);
});

test('runner：status 取自 statusFn（延迟绑定），并算 board 心跳年龄', async () => {
  const now = () => 10_000;
  const r = makeRunner({}, { now, statusFn: () => ({ mode: 'on', running: true, lastBoardOkAt: 4_000, stats: { claimed: 7 } }) });
  const out = await r.run({ verb: 'status' }, {});
  assert.equal(out.payload.data.running, true);
  assert.equal(out.payload.data.lastBoardOkAgeSec, 6);
  assert.equal(out.payload.data.stats.claimed, 7);
});

test('runner：config 的 reasons 必须包含 allowlist（取头部，不是尾部）', async () => {
  // 审计 P2：原来 slice(-5) 取尾部，而 allowlist 排在行序最前、尾部固定被
  // execCwd/pwshPath/orphanPolicy/warning 占满 ⇒ 默认配置下「为什么被拒」永远不回板子。
  const allow = ['C:\\a.ps1', 'C:\\b.ps1', 'C:\\c.ps1', 'C:\\d.ps1'];
  const out = await makeRunner({ allowlist: allow, token: 'secret-token' }, { statusFn: () => ({}) }).run({ verb: 'config' }, {});
  assert.equal(out.status, 'done');
  assert.equal(JSON.stringify(out.payload).includes('secret-token'), false);
  assert.deepEqual(out.payload.data.allowlist, allow);
  assert.ok(out.result.reasons.length <= 5);
  assert.ok(out.result.reasons.some((r) => r.includes('allowlist[0]=C:\\a.ps1')), 'allowlist 必须在 reasons 里');
});

test('runner：logs 的 reasons 取尾部（最新几行），config/version 取头部', async () => {
  const log = { ...quietLog, tail: (n) => Array.from({ length: n }, (_, i) => `line-${i + 1}`) };
  const r = makeRunner({}, { log });
  const out = await r.run({ verb: 'logs', lines: 20 }, {});
  assert.deepEqual(out.result.reasons, ['line-16', 'line-17', 'line-18', 'line-19', 'line-20']);
  assert.equal(out.payload.data.got, 20);
});

test('runner：logs 按请求行数向环形缓冲要，超长行被压成一行', async () => {
  const asked = [];
  const log = { ...quietLog, tail: (n) => (asked.push(n), ['line1', 'line2\nnext', 'x'.repeat(300)]) };
  const out = await makeRunner({}, { log }).run({ verb: 'logs', lines: 3 }, {});
  assert.deepEqual(asked, [3]);
  assert.equal(out.payload.data.lines.length, 3);
  assert.equal(out.payload.data.lines[1], 'line2 next');
  assert.ok(out.payload.data.lines[2].length <= 120);
});

test('runner：配了 outDir 时 artifact 指向落盘文件，payload 完整', async () => {
  const root = path.join(path.parse(process.cwd()).root, 'maint-out2');
  const writes = [];
  const fakeFs = {
    mkdirSync() {},
    writeFileSync(file, body) {
      writes.push({ file, body });
    },
  };
  const out = await makeRunner({ maintenanceOutDir: root }, { fs: fakeFs }).run({ verb: 'version' }, { taskId: 'bd-t-1' });
  assert.equal(out.artifact, path.join(root, 'worker-3', 'bd-t-1-version.json'));
  assert.equal(writes.length, 1);
});

test('runner：采集抛错 → failed/maint-internal（不让主循环崩）', async () => {
  const r = makeRunner({}, {
    statusFn: () => {
      throw new Error('boom');
    },
  });
  const out = await r.run({ verb: 'status' }, {});
  assert.equal(out.status, 'failed');
  assert.equal(out.reason, 'maint-internal');
  assert.match(out.note, /boom/);
});

test('runner：未知动词 → blocked/maint-verb-unknown', async () => {
  const out = await makeRunner().run({ verb: 'reboot' }, {});
  assert.equal(out.status, 'blocked');
  assert.equal(out.reason, 'maint-verb-unknown');
});

// ── 契约与分流 ──────────────────────────────────────────────────────────

test('parseTaskSpec：mode=maintenance → kind=maintenance（板子把 mode 截到 10 字符也能认）', () => {
  for (const mode of ['maintenance', 'maint', 'maintenanc', 'MAINT']) {
    const parsed = parseTaskSpec({ id: 'm1', mode, goal: 'version' });
    assert.equal(parsed.kind, 'maintenance', `mode=${mode}`);
    assert.deepEqual(parsed.spec, { verb: 'version' });
  }
});

test('parseTaskSpec：维护任务书非法 → invalid / maint-spec-invalid', () => {
  const parsed = parseTaskSpec({ id: 'm2', mode: 'maint', goal: 'reboot' });
  assert.equal(parsed.kind, 'invalid');
  assert.equal(parsed.reason, 'maint-spec-invalid');
});

test('executor：maintenance 任务交给 maintenanceRunner，不带 signal 之外的 exec 上下文', async () => {
  const seen = [];
  const maintenanceRunner = {
    async run(spec, ctx) {
      seen.push({ spec, taskId: ctx.taskId });
      return { status: 'done', stage: 'maint', reason: 'collected', note: 'ok', result: null, artifact: '', durationMs: 1 };
    },
  };
  const execute = createTaskExecutor({ config: {}, log: quietLog, execRunner: { run: async () => ({}) }, maintenanceRunner });
  const out = await execute({ id: 'm3', mode: 'maint', goal: JSON.stringify({ verb: 'logs', lines: 10 }) }, {});
  assert.equal(out.status, 'done');
  assert.deepEqual(seen[0].spec, { verb: 'logs', lines: 10 });
  assert.equal(seen[0].taskId, 'm3');
});

test('executor：没装配维护执行器 → blocked/maint-unavailable（不是 exec 的理由）', async () => {
  const execute = createTaskExecutor({ config: {}, log: quietLog, execRunner: { run: async () => ({}) } });
  const out = await execute({ id: 'm4', mode: 'maint', goal: 'version' }, {});
  assert.equal(out.status, 'blocked');
  assert.equal(out.reason, 'maint-unavailable');
  assert.equal(out.stage, 'maint');
});

// ── v2.7.17：logs 支持 file=restart（读重启助手日志，解决「回执说排入了、实际没重启」不可取证）──
test('parseMaintenanceGoal：logs 支持 file=restart / worker，其它值拒绝', () => {
  assert.deepEqual(parseMaintenanceGoal('{"verb":"logs","file":"restart"}').spec, { verb: 'logs', lines: DEFAULT_LOG_LINES, file: 'restart' });
  assert.deepEqual(parseMaintenanceGoal('{"verb":"logs","file":"WORKER","lines":5}').spec, { verb: 'logs', lines: 5, file: 'worker' });
  const bad = parseMaintenanceGoal('{"verb":"logs","file":"../etc/passwd"}');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /worker \/ restart/);
});

test('logs file=restart：读 stateDir 下的 restart-*.log（不读任意路径）', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-restart-log-'));
  try {
    fs.writeFileSync(path.join(dir, 'restart-a.log'), 'helper start task=m-log-r pid=1 delay=0\nkill path pid=1\nrestart-succeeded\n', 'utf8');
    const runner = makeRunner({ stateDir: dir });
    const out = await runner.run({ verb: 'logs', file: 'restart', lines: 10 }, { taskId: 'm-log-r' });
    const text = out.payload.data.lines.join('\n');
    assert.match(text, /restart-a\.log/);
    assert.match(text, /restart-succeeded/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// v2.8.0（FIX-08）：日志读取硬化 —— 符号链接 / 硬链接 / 首行不像我们自己的日志，一律拒读。
test('logs file=restart：硬链接与符号链接都拒读（FIX-08）', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-restart-hard-'));
  const outside = path.join(dir, '..', `secret-${Date.now()}.txt`);
  try {
    fs.writeFileSync(outside, 'TOP SECRET should not be readable via maint logs\n', 'utf8');
    fs.linkSync(outside, path.join(dir, 'restart-hard.log'));
    let linkMade = false;
    try {
      fs.symlinkSync(outside, path.join(dir, 'restart-sym.log'));
      linkMade = true;
    } catch { /* Windows 无权限建符号链接时跳过这一半 */ }
    const runner = makeRunner({ stateDir: dir });
    const out = await runner.run({ verb: 'logs', file: 'restart', lines: 10 }, { taskId: 'm-log-hard' });
    const text = out.payload.data.lines.join('\n');
    assert.match(text, /\[skip\] restart-hard\.log/);
    assert.doesNotMatch(text, /TOP SECRET/);
    if (linkMade) {
      assert.match(text, /\[skip\] restart-sym\.log/);
      assert.doesNotMatch(text, /TOP SECRET/);
    }
  } finally {
    try { fs.rmSync(outside, { force: true }); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('logs file=restart：首行不是重启/升级日志格式 → 拒读（FIX-08）', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-restart-hdr-'));
  try {
    fs.writeFileSync(path.join(dir, 'restart-x.log'), 'CONFIDENTIAL: not our log\nline2\n', 'utf8');
    const runner = makeRunner({ stateDir: dir });
    const out = await runner.run({ verb: 'logs', file: 'restart', lines: 10 }, { taskId: 'm-log-hdr' });
    const text = out.payload.data.lines.join('\n');
    assert.match(text, /\[skip\] restart-x\.log/);
    assert.doesNotMatch(text, /CONFIDENTIAL/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
// v2.7.25（BLOCKER-6）：落盘 payload 以前是原样 JSON.stringify —— 盘上（共享盘！）
// 会留着 token / 维护公钥。现在写盘前统一过 maskAll。
test('runner：配 outDir 时写盘的 payload 已脱敏（token 与维护公钥不落盘）', async () => {
  const root = path.join(path.parse(process.cwd()).root, 'maint-out3');
  const writes = [];
  const fakeFs = { mkdirSync() {}, writeFileSync(file, body) { writes.push(String(body)); } };
  const token = 'tok_abcdef1234567890';
  const pub = 'PUBKEY_abcdef0123456789';
  const log = { ...quietLog, tail: () => [`request failed: Authorization=Bearer ${token} key=${pub}`] };
  const out = await makeRunner({ maintenanceOutDir: root, token, maintAuthPublicKeys: [pub] }, { fs: fakeFs, log })
    .run({ verb: 'logs', lines: 1 }, { taskId: 'bd-t-2' });
  assert.equal(out.status, 'done', out.note);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].includes(token), false, 'token 不得落盘');
  assert.equal(writes[0].includes(pub), false, '维护公钥不得落盘');
  assert.match(writes[0], /\*\*\*|<redacted>/, '应当留下打码痕迹（*** 或 <redacted>）');
});

// v2.7.25（BLOCKER-6）：脱敏与截断的顺序反了 —— 先 oneLine(l, 120) 再交上层 mask，
// 跨 120 字边界的 secret 只剩残片，匹配不上，于是残片随 note 上板。
test('runner：secret 跨 120 字截断线也不漏码（先脱敏再截断）', async () => {
  const token = 'tok_' + 'A'.repeat(28);
  // secret 从第 106 列开始：截到 120 只剩前 14 个字符 —— 旧实现会把这段残片留下。
  const line = 'x'.repeat(105) + ' ' + token;
  const log = { ...quietLog, tail: () => [line] };
  const out = await makeRunner({ token }, { log }).run({ verb: 'logs', lines: 1 }, {});
  const note = String(out.note || '');
  assert.equal(note.includes('tok_AAAAAAAAAAAA'), false, '不许留下 secret 残片');
  assert.equal(note.includes(token), false, '完整 secret 更不许出现');
  assert.match(note, /\*\*\*/);
});