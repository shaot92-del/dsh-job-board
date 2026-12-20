// v2.10.3 外审最小集（P0-2 / P1-2 / P1-3 / P1-4）行为级回归测试。
// 所有测试凭证均在运行期动态拼接合成，源码不含真实或触发内置扫描的凭证字面量。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  loadIdentifierPatterns,
  scanTextWithPatterns,
} from '../../scripts/worker/internal-identifiers.mjs';
import { verifyUnpackedTarball } from '../../scripts/worker/pack-check.mjs';
import {
  createPairCode,
  probeBoard,
  runBoardPairCli,
} from '../../lib/board-pairing.js';
import { createLogger, maskText } from '../../lib/worker/log.js';
import {
  checkAgentPrompt,
  normalizeAgentPromptGate,
} from '../../lib/worker/agent-gate.js';
import { createWorker } from '../../lib/worker/worker.js';
import { createMaintVerbs } from '../../lib/worker/maint-verbs.js';
import { pickLatestTarball, sanitizeTraceLine } from '../../lib/index.js';

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-minset-${prefix}-`));
}

// 运行期合成凭证（避免静态扫描命中源码字面量）
function synthJwt() {
  return ['eyJ', 'hbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'].join('');
}
function synthAwsKey() {
  return ['AKIA', '0123456789ABCDEF'].join('');
}
function synthSlackToken() {
  return ['xoxb', '-123456789012-123456789012-abcdefghijklmnopqrstuvwx'].join('');
}
function synthSkPrefixed() {
  return ['sk', '-test-', 'AbCdEf1234567890'].join('');
}
function synthPem() {
  return ['-----BEGIN ', 'PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\n-----END ', 'PRIVATE KEY-----'].join('');
}
function synthAuthHeader() {
  return ['Authorization: ', 'Bearer ', 'TokEnValue9876543210ABCDEF'].join('');
}
function synthUrlWithCreds() {
  return ['http://', 'alice', ':', 'SuperSecret99', '@127.0.0.1:8965/?token=topSecretVal1234'].join('');
}

test('MINSET-P0-2a: 无外部规则时内置凭证规则默认生效，--require-rules 仍 fail-closed，且 pack-check 拦截未跟踪文件', () => {
  const dir = makeTmpDir('p02');
  try {
    // 1. 无外部规则时 loadIdentifierPatterns 返回非空内置规则并能检出合成 JWT 与 sk-test-
    const builtins = loadIdentifierPatterns({ root: dir, env: {}, requireRules: false });
    assert.ok(Array.isArray(builtins) && builtins.length >= 15, '内置凭证规则应非空');
    const sample = `line1 ${synthJwt()}\nline2 ${synthSkPrefixed()}\n`;
    const hits = scanTextWithPatterns(sample, builtins, 'sample.txt');
    assert.ok(hits.some((h) => h.includes('secret-jwt')), `应命中 secret-jwt，实得：${hits.join('; ')}`);
    assert.ok(hits.some((h) => h.includes('secret-sk-prefixed-key')), `应命中 secret-sk-prefixed-key，实得：${hits.join('; ')}`);

    // 2. --require-rules 在缺外部规则或外部规则为空数组时必须 fail-closed
    assert.throws(
      () => loadIdentifierPatterns({ root: dir, env: {}, requireRules: true }),
      /fail-closed|未配置内部标识扫描规则/,
    );
    assert.throws(
      () => loadIdentifierPatterns({ root: dir, env: { DSH_INTERNAL_IDENTIFIERS: '[]' }, requireRules: true }),
      /空数组|至少一条外部规则/,
    );

    // 3. pack-check verifyUnpackedTarball 必须拦截包内未跟踪文件
    const pkgDir = path.join(dir, 'package');
    fs.mkdirSync(path.join(pkgDir, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'package.json'), '{"name":"@wfcj/dsh-job-board","version":"2.10.3"}\n');
    fs.writeFileSync(path.join(pkgDir, 'lib', 'index.js'), 'export const ok = true;\n');
    fs.writeFileSync(path.join(pkgDir, 'lib', 'untracked-leak.js'), 'export const stray = 1;\n');
    const tracked = new Set(['package.json', 'lib/index.js']);
    const res = verifyUnpackedTarball({
      packageDir: pkgDir,
      pkg: { name: '@wfcj/dsh-job-board', version: '2.10.3' },
      expectedFiles: ['package.json', 'lib/index.js'],
      patterns: builtins,
      trackedFiles: tracked,
    });
    assert.equal(res.ok, false);
    assert.ok(
      res.problems.some((p) => p.includes('untracked-leak.js') && p.includes('未被 git 跟踪')),
      `应报未跟踪文件，实得：${res.problems.join('; ')}`,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MINSET-P1-2: board-pairing 拒绝 302 跳转（零请求到跳转目标）、拦截超 8 MiB 响应体且 LAN 探活不发 admin token', async () => {
  let leakHits = 0;
  let bigMode = false;
  const server = http.createServer((req, res) => {
    if (req.url === '/leak-target') {
      leakHits += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ leaked: true }));
      return;
    }
    if (req.url === '/api/pair/code' && bigMode) {
      res.writeHead(200, { 'content-type': 'application/json' });
      const chunk = Buffer.alloc(1024 * 1024, 0x61); // 1 MiB
      for (let i = 0; i < 9; i += 1) res.write(chunk);
      res.end();
      return;
    }
    if (req.url === '/api/pair/code' || req.url === '/api/health') {
      res.writeHead(302, { location: '/leak-target' });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. createPairCode 遇到 302 必须失败且绝不请求 /leak-target
    await assert.rejects(
      () => createPairCode({ boardUrl: baseUrl, token: 'admin-secret-demo', role: 'operator', timeoutMs: 2000 }),
      /redirect|fetch failed/i,
    );
    assert.equal(leakHits, 0, 'createPairCode 不得跟随 302 跳转');

    // 2. probeBoard 遇到 302 必须返回 ok=false 且绝不请求 /leak-target
    const pr = await probeBoard(baseUrl, { token: 'admin-secret-demo', timeoutMs: 2000 });
    assert.equal(pr.ok, false);
    assert.equal(leakHits, 0, 'probeBoard 不得跟随 302 跳转');

    // 3. 超 8 MiB 响应体被 readCapped 拒绝
    bigMode = true;
    await assert.rejects(
      () => createPairCode({ boardUrl: baseUrl, token: 'admin-secret-demo', role: 'operator', timeoutMs: 5000 }),
      /exceeds 8388608 bytes/i,
    );

    // 4. runBoardPairCli LAN 探活调用 probeBoard(candidate) 不传 token
    const probeCalls = [];
    const origLog = console.log;
    console.log = () => {};
    let cliCode;
    try {
      cliCode = await runBoardPairCli(['--json'], {
        boardUrl: 'http://127.0.0.1:8965',
        token: 'admin-secret-never-broadcast',
        solo: false,
        listLanAddresses: () => [{ ip: '198.51.100.10', iface: 'eth0', score: 100 }],
        probeBoard: async (url, extra) => {
          probeCalls.push({ url, extra });
          return { ok: true, status: 200, json: { ok: true } };
        },
        createPairCode: async () => ({
          code: '123456',
          role: 'operator',
          expiresAt: Math.floor(Date.now() / 1000) + 120,
          expiresInSec: 120,
        }),
      });
    } finally {
      console.log = origLog;
    }
    assert.equal(cliCode, 0);
    assert.equal(probeCalls.length, 1);
    assert.equal(probeCalls[0].url, 'http://198.51.100.10:8965');
    assert.equal(probeCalls[0].extra, undefined, 'LAN 候选探活不得透传 admin token');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('MINSET-P1-3a: maskText 与 sanitizeTraceLine 覆盖内置凭证规则、跨次调用无 lastIndex 残留，worker 启动日志与 status 脱敏 boardUrl', async () => {
  const jwt = synthJwt();
  const aws = synthAwsKey();
  const slack = synthSlackToken();
  const pem = synthPem();
  const auth = synthAuthHeader();
  const url = synthUrlWithCreds();

  // 1. maskText 在 secrets=[] 时覆盖全部合成凭证，且连续调用两次都生效（无 lastIndex 残留）
  for (let round = 0; round < 2; round += 1) {
    const line = `r=${round} ${auth} jwt=${jwt} aws=${aws} slack=${slack} url=${url}\n${pem}`;
    const masked = maskText(line, { secrets: [] });
    for (const leaked of [jwt, aws, slack, 'TokEnValue9876543210ABCDEF', 'SuperSecret99', 'MIIEvQIBADAN']) {
      assert.ok(!masked.includes(leaked), `maskText 第 ${round + 1} 次调用残留敏感片段：${leaked}`);
    }
  }

  // 2. sanitizeTraceLine 覆盖 Cookie + SECRET_PATTERNS + 短 Bearer
  const traceInput = `Cookie: sid=s1; auth=s2 | ${auth} | ${jwt} | ${aws} | ${url} | Bearer short123`;
  const traceOut = sanitizeTraceLine(traceInput);
  for (const leaked of ['sid=s1', 'auth=s2', 'TokEnValue9876543210ABCDEF', jwt, aws, 'SuperSecret99', 'short123']) {
    assert.ok(!traceOut.includes(leaked), `sanitizeTraceLine 残留敏感片段：${leaked}`);
  }

  // 3. createWorker 启动日志与 worker.status().boardUrl 均对 boardUrl 脱敏
  const sinkLines = [];
  const log = createLogger({ sink: (s) => sinkLines.push(s) });
  const fakeBoard = {
    async snapshot() { return { ok: true, tasks: {}, machines: {} }; },
    async reportCaps() {},
    async reportMetrics() {},
  };
  const worker = createWorker({
    config: {
      machine: 'test-worker',
      boardUrl: url,
      token: 'worker-tok-1',
      mode: 'exec',
      allowlist: [],
      pollMs: 60000,
      beatMs: 60000,
    },
    board: fakeBoard,
    log,
    executeTask: async () => ({ status: 'done', note: 'ok' }),
  });
  try {
    worker.start();
    const st = worker.status();
    assert.ok(!st.boardUrl.includes('SuperSecret99'), `status.boardUrl 泄露 userinfo: ${st.boardUrl}`);
    assert.ok(!st.boardUrl.includes('topSecretVal1234'), `status.boardUrl 泄露 query token: ${st.boardUrl}`);
    const joinedLog = sinkLines.join('\n');
    assert.ok(joinedLog.includes('worker 启动'), '应记录 worker 启动日志');
    assert.ok(!joinedLog.includes('SuperSecret99'), `启动日志泄露 userinfo: ${joinedLog}`);
    assert.ok(!joinedLog.includes('topSecretVal1234'), `启动日志泄露 query token: ${joinedLog}`);
  } finally {
    await worker.stop();
  }
});

test('MINSET-P1-3b: agent-gate 拦截新增合成凭证形态（AWS/Bearer/password/数据库连接串）且放行正常提示词', () => {
  const { gate } = normalizeAgentPromptGate({});
  const samples = [
    ['aws-key', `请检查配置 ${synthAwsKey()}`],
    ['bearer', `请求头带 ${synthAuthHeader()}`],
    ['password-kv', ['请用 pass', 'word=MyRealPass99 登录'].join('')],
    ['db-uri', ['连接 ', 'postgresql://', 'dbuser', ':', 'DbPass1234', '@db.local/app'].join('')],
  ];
  for (const [label, prompt] of samples) {
    const res = checkAgentPrompt(prompt, gate);
    assert.equal(res.ok, false, `应拦截 ${label}`);
    assert.equal(res.rule, 'token-in-prompt', `${label} 应命中 token-in-prompt，实得 ${res.rule}`);
  }

  const benign = checkAgentPrompt('请运行单元测试并汇总失败项的文件名与行号。', gate);
  assert.equal(benign.ok, true, `正常提示词不应被拦截：${JSON.stringify(benign)}`);
});

test('MINSET-P1-4: maint-verbs upgrade 与 pickLatestTarball 拦截超过 128 MiB 及非普通文件，不触发 readFileSync', async () => {
  const dir = makeTmpDir('p14');
  try {
    // 1. maint-verbs upgrade：stat.size > 128 MiB 或 !isFile() 时直接 blocked，且不调用 readFileSync
    const fileName = 'wfcj-dsh-job-board-2.10.3.tgz';
    const fakePkg = path.join(dir, fileName);
    fs.writeFileSync(fakePkg, 'placeholder');
    // 实现侧 realPath 用 realpathSync.native（Windows 会展开 8.3 短名 RUNNER~1 → 长名）；
    // 夹具也必须用同一 native 语义取规范路径，否则 mock 的路径相等判断在短路径 TEMP 下失配。
    const nativeReal = (p) => (fs.realpathSync.native || fs.realpathSync)(p);
    const realDir = nativeReal(dir);
    const realPkg = nativeReal(fakePkg);
    const isPkgPath = (p) => {
      if (p === realPkg || p === fakePkg) return true;
      try { return nativeReal(p) === realPkg; } catch { return false; }
    };
    const makeMockFs = (statObj) => ({
      ...fs,
      lstatSync: (p) => (isPkgPath(p) ? statObj : fs.lstatSync(p)),
      statSync: (p) => (isPkgPath(p) ? statObj : fs.statSync(p)),
      readFileSync: () => {
        throw new Error('BUG: readFileSync must not be called for oversized or non-regular file');
      },
    });

    for (const [label, statObj, expectMsg] of [
      ['oversized', { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, size: 129 * 1024 * 1024 }, /128 MiB/],
      ['not-file', { isFile: () => false, isDirectory: () => false, isSymbolicLink: () => false, size: 1024 }, /不是普通文件/],
    ]) {
      const verbs = createMaintVerbs({
        pluginDir: path.join(dir, 'plugin'),
        fs: makeMockFs(statObj),
        config: {
          maintenancePkgDir: dir,
          allowUntrustedPackages: true,
        },
      });
      const r = await verbs.run('upgrade', { file: fileName, sha256: 'a'.repeat(64) }, { taskId: `t-${label}` });
      assert.equal(r.status, 'blocked', `${label} 应返回 blocked`);
      assert.equal(r.reason, 'maint-install-failed', `${label} 应返回 maint-install-failed`);
      assert.match(r.note, expectMsg, `${label} note 不匹配：${r.note}`);
    }

    // 2. pickLatestTarball：同名目录（非普通文件）必须返回 pkg-not-file
    const dirPkgRoot = path.join(dir, 'not-file-root');
    fs.mkdirSync(path.join(dirPkgRoot, fileName), { recursive: true });
    const nfRes = pickLatestTarball(dirPkgRoot, {}, { allowUntrustedPackages: true });
    assert.equal(nfRes.ok, false);
    assert.equal(nfRes.error, 'pkg-not-file');

    // 3. pickLatestTarball：超过 128 MiB 的普通文件必须返回 pkg-too-large
    const bigPkgRoot = path.join(dir, 'big-file-root');
    fs.mkdirSync(bigPkgRoot, { recursive: true });
    const bigPath = path.join(bigPkgRoot, fileName);
    const fd = fs.openSync(bigPath, 'w');
    try {
      fs.ftruncateSync(fd, 128 * 1024 * 1024 + 1);
    } finally {
      fs.closeSync(fd);
    }
    const bigRes = pickLatestTarball(bigPkgRoot, {}, { allowUntrustedPackages: true });
    assert.equal(bigRes.ok, false);
    assert.equal(bigRes.error, 'pkg-too-large');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MINSET-P1-3c: 任意 Authorization scheme/裸值与 x-board-ui-session 在 maskText/sanitizeTraceLine/静态扫描三端全覆盖且不误伤普通文本', () => {
  const dir = makeTmpDir('p13c');
  try {
    const builtins = loadIdentifierPatterns({ root: dir, env: {}, requireRules: false });
    const hAuth = 'Author' + 'ization';
    const hUi = 'x-board-ui-' + 'session';
    const tok = 'SYNTHETIC' + 'VAL0123456789abcdef';
    const sess = 'SYNTHETIC' + 'SESS0123456789abcdef';
    const cases = [
      ['bearer', `${hAuth}: ${'Bea' + 'rer'} ${tok}`, 'secret-authorization', tok],
      ['api-key-scheme', `${hAuth}: ApiKey ${tok}`, 'secret-authorization', tok],
      ['custom-scheme', `${hAuth}: Custom ${tok}`, 'secret-authorization', tok],
      ['raw-authorization', `${hAuth.toLowerCase()}=${tok}`, 'secret-authorization', tok],
      ['ui-session', `${hUi}: ${sess}`, 'secret-board-session-header', sess],
    ];

    for (let round = 0; round < 2; round += 1) {
      for (const [label, line, expectRule, secretPart] of cases) {
        const masked = maskText(line, { secrets: [] });
        assert.ok(!masked.includes(secretPart), `maskText 第${round + 1}轮泄露 ${label}: ${masked}`);
        const traced = sanitizeTraceLine(line);
        assert.ok(!traced.includes(secretPart), `sanitizeTraceLine 第${round + 1}轮泄露 ${label}: ${traced}`);
        const hits = scanTextWithPatterns(line, builtins, `case-${label}.txt`);
        assert.ok(
          hits.some((h) => h.includes(expectRule)),
          `静态扫描第${round + 1}轮未命中 ${label} (${expectRule})，实得：${hits.join('; ')}`,
        );
      }
    }

    // 既有 Cookie 与短 password 形态保持脱敏
    const cookieLine = 'Cookie: sid=alpha99; theme=dark\nkeep=ok';
    const maskedCookie = maskText(cookieLine, { secrets: [] });
    assert.ok(!maskedCookie.includes('alpha99') && maskedCookie.includes('Cookie: <redacted>') && maskedCookie.includes('keep=ok'));
    const shortPwd = 'pass' + 'word=12345';
    assert.ok(!maskText(shortPwd, { secrets: [] }).includes('12345'));
    assert.ok(!sanitizeTraceLine(shortPwd).includes('12345'));

    // 普通不含敏感键的文本不被过度破坏，且静态扫描 0 命中
    const benign = 'worker status=ok author=alice session_count=3 retry=2 msg=done';
    assert.equal(maskText(benign, { secrets: [] }), benign);
    assert.equal(sanitizeTraceLine(benign), benign);
    assert.deepEqual(scanTextWithPatterns(benign, builtins, 'benign.txt'), []);
    assert.deepEqual(scanTextWithPatterns(`${hAuth}: <redacted>\n${hUi}: <redacted>`, builtins, 'placeholder.txt'), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
