import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { maskText } from '../../lib/worker/log.js';
import { startSoloBoard } from '../../lib/solo-board.mjs';
import { PYTHON_EXE } from '../helper/python.mjs';
import { freeSafePort } from './safe-port.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const BOARD_SERVER = path.join(ROOT, 'tools', 'board_server.py');

/**
 * 构造同一批 ≥35 类合成凭证（共 50 条），用于三端（log.js / solo-board.mjs / board_server.py）
 * 行为一致性测试。所有敏感片段在运行期拼接，避免仓库源码出现完整凭证字面量。
 */
function buildCrossEndFixtures() {
  const hAuth = ['Author', 'ization'].join('');
  const b64Pad2 = Buffer.from('alice:pw99').toString('base64'); // ends with ==
  const b64Pad1 = Buffer.from('alice:pw991').toString('base64'); // ends with =
  return [
    // 1. Authorization 常见与短/长 Bearer / Basic / ApiKey / Custom
    { id: 'auth-bearer-8', text: `${hAuth}: ${'Bea' + 'rer'} ${'XeB8Tk91'}`, forbidden: ['XeB8Tk91'] },
    { id: 'auth-bearer-12', text: `${hAuth}: ${'Bea' + 'rer'} ${'XeB12Tok9876'}`, forbidden: ['XeB12Tok9876'] },
    { id: 'auth-bearer-long', text: `${hAuth}: ${'Bea' + 'rer'} ${'XeLongBearerVal1234567890abcd'}`, forbidden: ['XeLongBearerVal1234567890abcd', 'XeLongBearer'] },
    { id: 'auth-basic-pad2', text: `${hAuth}: Basic ${b64Pad2}`, forbidden: [b64Pad2] },
    { id: 'auth-basic-pad1-trail', text: `${hAuth}: Basic ${b64Pad1} KEEP_BASIC_PAD1_OK`, forbidden: [b64Pad1], expectKeep: ['KEEP_BASIC_PAD1_OK'] },
    { id: 'auth-apikey', text: `${hAuth}: ApiKey ${'XeApiKeyVal9876543210'}`, forbidden: ['XeApiKeyVal9876543210'] },
    { id: 'auth-custom-plain', text: `${hAuth}: CustomScheme ${'XeCustomPlain98765432'}`, forbidden: ['XeCustomPlain98765432'] },
    // 2. TR-04 P3 Authorization 方言回归（word=val / word:val / unquoted OAuth）
    { id: 'auth-custom-eq', text: `${hAuth}: CustomScheme abc=${'defGhCrossEq123456'}`, forbidden: ['defGhCrossEq123456', 'abc=defGh'] },
    { id: 'auth-custom-colon', text: `${hAuth}: CustomScheme abc:${'defGhCrossCol123456'}`, forbidden: ['defGhCrossCol123456', 'abc:defGh'] },
    { id: 'auth-sharedkey-colon', text: `${hAuth}: SharedKey acct01:${'SigCrossVal9876543210'}`, forbidden: ['SigCrossVal9876543210', 'acct01:SigCross'] },
    { id: 'auth-oauth-unquoted', text: `${hAuth}: OAuth ${'oauth_' + 'token'}=${'XeOauthTok9876543210'}`, forbidden: ['XeOauthTok9876543210'] },
    // 3. TR-04 相邻敏感头（同行与换行，不能吞头名导致值泄露）
    {
      id: 'auth-bare-sameline-ui-session',
      text: `${hAuth}: ${'XeBareCred11223344'} ${'x-board-ui-' + 'session'}: ${'XeUiSessSameline9988'}`,
      forbidden: ['XeBareCred11223344', 'XeUiSessSameline9988'],
    },
    {
      id: 'auth-bare-sameline-board-token',
      text: `${hAuth}: ${'XeBareCred22334455'} ${'x-board-' + 'token'}: ${'XeBoardTokSameline7766'}`,
      forbidden: ['XeBareCred22334455', 'XeBoardTokSameline7766'],
    },
    {
      id: 'auth-bare-newline-ui-session',
      text: `${hAuth}: ${'XeBareCred33445566'}\n${'x-board-ui-' + 'session'}: ${'XeUiSessNewline5544'}`,
      forbidden: ['XeBareCred33445566', 'XeUiSessNewline5544'],
    },
    {
      id: 'auth-bare-newline-board-token',
      text: `${hAuth}: ${'XeBareCred44556677'}\n${'x-board-' + 'token'}: ${'XeBoardTokNewline3322'}`,
      forbidden: ['XeBareCred44556677', 'XeBoardTokNewline3322'],
    },
    // 4. 独立 Bearer / JWT / nt_ / GitHub / OpenAI / AQ / Ed25519
    { id: 'bearer-standalone-8', text: `hdr ${'bea' + 'rer'} ${'XeBr8xyz'}`, forbidden: ['XeBr8xyz'] },
    { id: 'jwt-three-part', text: `${'ey' + 'JhbGciOiJIUzI1NiJ9'}.${'eyJzdWIiOiJ4ZSJ9'}.${'XeJwtSigSecret987654'}`, forbidden: ['XeJwtSigSecret987654', 'eyJhbGciOi'] },
    { id: 'nt-32hex', text: ['nt', '_'].join('') + 'a1b2c3d4e5f60718293a4b5c6d7e8f90', forbidden: ['a1b2c3d4e5f60718293a4b5c6d7e8f90'] },
    { id: 'ghp-classic', text: ['gh', 'p_'].join('') + 'XeClassic1234567890AbCdEf', forbidden: ['XeClassic1234567890AbCdEf', 'ghp_XeCl'] },
    { id: 'gho-oauth', text: ['gh', 'o_'].join('') + 'XeOauth1234567890AbCdEfGh', forbidden: ['XeOauth1234567890AbCdEfGh', 'gho_XeOa'] },
    { id: 'ghu-user', text: ['gh', 'u_'].join('') + 'XeUser1234567890AbCdEfGhI', forbidden: ['XeUser1234567890AbCdEfGhI'] },
    { id: 'ghs-server', text: ['gh', 's_'].join('') + 'XeServer1234567890AbCdEfG', forbidden: ['XeServer1234567890AbCdEfG'] },
    { id: 'ghr-refresh', text: ['gh', 'r_'].join('') + 'XeRefresh1234567890AbCdEf', forbidden: ['XeRefresh1234567890AbCdEf'] },
    { id: 'ghp-glued-no-boundary', text: 'prefixT' + ['gh', 'p_'].join('') + 'XeGlued1234567890AbCdEfGh', forbidden: ['XeGlued1234567890AbCdEfGh', 'ghp_XeGl'] },
    { id: 'github-pat', text: ['github', '_pat_'].join('') + 'XePat1234567890AbCdEfGhIj', forbidden: ['XePat1234567890AbCdEfGhIj'] },
    { id: 'sk-openai', text: ['sk', '-'].join('') + 'XeOpenAiSecret1234567890ab', forbidden: ['XeOpenAiSecret1234567890ab'] },
    { id: 'aq-token', text: ['AQ', '.'].join('') + 'XeAqSecret1234567890AbCdEfGhIjKlMn', forbidden: ['XeAqSecret1234567890AbCdEfGhIjKlMn'] },
    { id: 'ed25519-der', text: ['MC4CAQAw', 'BQYDK2Vw'].join('') + 'XeDerSecret1234567890AbCdEfGhIjKlMnOpQrStUvWx', forbidden: ['XeDerSecret1234567890'] },
    // 5. CLI --token / -token / --token=
    { id: 'cli-double-token', text: `pwsh run.ps1 --token ${'XeCliTok12345678'}; echo ok`, forbidden: ['XeCliTok12345678'], expectKeep: ['echo ok'] },
    { id: 'cli-single-token', text: `pwsh run.ps1 -token "${'XeCliTokSingle99'}"`, forbidden: ['XeCliTokSingle99'] },
    { id: 'cli-token-eq', text: `pwsh run.ps1 --token=${'XeCliTokEq887766'}`, forbidden: ['XeCliTokEq887766'] },
    // 6. 通用 header/key 与云厂商/包管理/支付凭证
    { id: 'hdr-x-board-token', text: `${'x-board-' + 'token'}: ${'XeHdrBoardTok1234'}`, forbidden: ['XeHdrBoardTok1234'] },
    { id: 'hdr-x-board-ui-session', text: `${'x-board-ui-' + 'session'}: ${'XeHdrUiSess5678'}`, forbidden: ['XeHdrUiSess5678'] },
    { id: 'kv-session-token', text: `${'session_' + 'token'}=${'XeSessTokVal9012'}`, forbidden: ['XeSessTokVal9012'] },
    { id: 'aws-akia', text: ['AK', 'IA'].join('') + 'XECROSS07EXAMPLE', forbidden: ['XECROSS07EXAMPLE'] },
    { id: 'aws-asia', text: ['AS', 'IA'].join('') + 'XECROSS07EXAMPLE', forbidden: ['XECROSS07EXAMPLE'] },
    { id: 'aws-secret', text: `${'aws_secret_' + 'access_key'}=${'XeAwsSecretVal987654'}`, forbidden: ['XeAwsSecretVal987654'] },
    { id: 'slack-xoxb', text: ['xox', 'b-'].join('') + '1122334455-xeSlackSec99', forbidden: ['xeSlackSec99'] },
    { id: 'gitlab-glpat', text: ['glp', 'at-'].join('') + 'XeGitlabSecret12345678', forbidden: ['XeGitlabSecret12345678'] },
    { id: 'npm-token', text: ['np', 'm_'].join('') + 'XeNpmSecret1234567890AbCdEf123456789', forbidden: ['XeNpmSecret1234567890'] },
    { id: 'stripe-sk', text: ['sk', '_live_'].join('') + 'XeStripeSk1234567890', forbidden: ['XeStripeSk1234567890'] },
    { id: 'stripe-rk', text: ['rk', '_live_'].join('') + 'XeStripeRk1234567890', forbidden: ['XeStripeRk1234567890'] },
    // 7. URL userinfo / Cookie / Set-Cookie / PEM
    { id: 'url-userinfo', text: ['https', '://', 'bob', ':', 'XeUrlPassSecret77', '@', 'example.invalid/r'].join(''), forbidden: ['XeUrlPassSecret77'] },
    { id: 'cookie-header', text: `${'Coo' + 'kie'}: sid=${'XeCookieVal112233'}; theme=dark`, forbidden: ['XeCookieVal112233'], expectKeep: ['Cookie:'] },
    { id: 'set-cookie-header', text: `${'Set-Coo' + 'kie'}: sid=${'XeSetCookieVal445566'}; HttpOnly`, forbidden: ['XeSetCookieVal445566'], expectKeep: ['Set-Cookie:'] },
    {
      id: 'pem-private-key',
      text: ['-----BEGIN ', 'PRIVATE KEY-----\n', 'XePemBodyLine1234567890AbCdEf\n', '-----END ', 'PRIVATE KEY-----'].join(''),
      forbidden: ['XePemBodyLine1234567890AbCdEf'],
    },
    // 8. TR-01 收口：弱规则同步（passwd= / pwd= / access_key= / 无引号 oauth_token=）
    { id: 'weak-passwd', text: `${'pass' + 'wd'}=${'XePasswdSecret1234'}`, forbidden: ['XePasswdSecret1234'] },
    { id: 'weak-pwd', text: `${'pw' + 'd'}=${'XePwdSecret567890'}`, forbidden: ['XePwdSecret567890'] },
    { id: 'weak-access-key', text: `${'access_' + 'key'}=${'XeAccessKeySecret99'}`, forbidden: ['XeAccessKeySecret99'] },
    { id: 'weak-oauth-token', text: `${'oauth_' + 'token'}=${'XeOauthWeakSecret88'}`, forbidden: ['XeOauthWeakSecret88'] },
  ];
}

test('EXT-R2B-CROSS: 同批 >=35 类合成凭证在 log.js / solo-board.mjs / board_server.py 三端行为一致脱敏（含 P3 方言与弱规则）', async () => {
  const fixtures = buildCrossEndFixtures();
  assert.ok(fixtures.length >= 35, `至少需要 35 类合成凭证，当前=${fixtures.length}`);

  // 确认 Python 真实可用（不得 skip）
  const pyCheck = spawnSync(PYTHON_EXE, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' });
  assert.equal(pyCheck.status, 0, `PYTHON_EXE (${PYTHON_EXE}) 必须真实可用: ${pyCheck.stderr || pyCheck.stdout}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cross-end-redact-'));
  const soloDir = path.join(tmpDir, 'solo');
  const pyState = path.join(tmpDir, 'py-state.json');
  fs.mkdirSync(soloDir, { recursive: true });

  const solo = await startSoloBoard({ stateDir: soloDir, port: 0, host: '127.0.0.1' });
  const pyPort = await freeSafePort();
  const pyToken = ['py-cross-end', '-tok-', '998877665544'].join('');
  const pyChild = spawn(PYTHON_EXE, [BOARD_SERVER, '--bind', '127.0.0.1', '--port', String(pyPort), '--state', pyState], {
    env: { ...process.env, GP_BOARD_TOKEN: pyToken, PYTHONIOENCODING: 'utf-8' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    let healthy = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`http://127.0.0.1:${pyPort}/api/health`);
        if (r.status === 200) { healthy = true; break; }
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(healthy, true, 'board_server.py must start cleanly');

    const logLeaks = [];
    const soloSnapLeaks = [];
    const soloDiskLeaks = [];
    const pySnapLeaks = [];
    const pyDiskLeaks = [];

    // 1) log.js 逐例执行
    for (const fx of fixtures) {
      const out = maskText(fx.text);
      for (const bad of fx.forbidden) {
        if (out.includes(bad)) logLeaks.push(`${fx.id}:${bad}`);
      }
      for (const keep of (fx.expectKeep || [])) {
        assert.ok(out.includes(keep), `log.js [${fx.id}] 应保留 ${keep}，实际=${out}`);
      }
    }

    // 2) solo-board.mjs 真实 HTTP /api/say 逐例执行（每条立即读 /api/board，避免仅保留末 30 条快照导致盲区）
    for (const fx of fixtures) {
      const r = await fetch(`${solo.url}/api/say`, {
        method: 'POST',
        headers: { 'x-board-token': solo.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ machine: 'worker-1', text: `[${fx.id}] ${fx.text}` }),
      });
      assert.equal(r.status, 200, `solo /api/say failed for ${fx.id}`);
      const br = await fetch(`${solo.url}/api/board`, { headers: { 'x-board-token': solo.token } });
      assert.equal(br.status, 200);
      const data = await br.json();
      const latestEv = (data.events || []).at(-1);
      const evText = String(latestEv && latestEv.text || '');
      for (const bad of fx.forbidden) {
        if (evText.includes(bad)) soloSnapLeaks.push(`${fx.id}:${bad}`);
      }
      for (const keep of (fx.expectKeep || [])) {
        assert.ok(evText.includes(keep), `solo /api/board [${fx.id}] 应保留 ${keep}，实际=${evText}`);
      }
    }
    const soloDiskText = fs.readFileSync(path.join(soloDir, 'solo-board.json'), 'utf8');
    for (const fx of fixtures) {
      for (const bad of fx.forbidden) {
        if (soloDiskText.includes(bad)) soloDiskLeaks.push(`${fx.id}:${bad}`);
      }
    }

    // 3) board_server.py 真实 HTTP /api/say 逐例执行（每条立即读 /api/board）
    for (const fx of fixtures) {
      const r = await fetch(`http://127.0.0.1:${pyPort}/api/say`, {
        method: 'POST',
        headers: { 'x-board-token': pyToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ machine: 'worker-1', text: `[${fx.id}] ${fx.text}` }),
      });
      assert.equal(r.status, 200, `python /api/say failed for ${fx.id}`);
      const br = await fetch(`http://127.0.0.1:${pyPort}/api/board`, { headers: { 'x-board-token': pyToken } });
      assert.equal(br.status, 200);
      const data = await br.json();
      const latestEv = (data.events || []).at(-1);
      const evText = String(latestEv && latestEv.text || '');
      for (const bad of fx.forbidden) {
        if (evText.includes(bad)) pySnapLeaks.push(`${fx.id}:${bad}`);
      }
      for (const keep of (fx.expectKeep || [])) {
        assert.ok(evText.includes(keep), `python /api/board [${fx.id}] 应保留 ${keep}，实际=${evText}`);
      }
    }
    const pyDiskText = fs.readFileSync(pyState, 'utf8');
    for (const fx of fixtures) {
      for (const bad of fx.forbidden) {
        if (pyDiskText.includes(bad)) pyDiskLeaks.push(`${fx.id}:${bad}`);
      }
    }

    assert.deepEqual(logLeaks, [], `log.js 存在凭证泄露: ${logLeaks.join(', ')}`);
    assert.deepEqual(soloSnapLeaks, [], `solo /api/board 存在凭证泄露: ${soloSnapLeaks.join(', ')}`);
    assert.deepEqual(soloDiskLeaks, [], `solo 磁盘存在凭证泄露: ${soloDiskLeaks.join(', ')}`);
    assert.deepEqual(pySnapLeaks, [], `python /api/board 存在凭证泄露: ${pySnapLeaks.join(', ')}`);
    assert.deepEqual(pyDiskLeaks, [], `python 磁盘存在凭证泄露: ${pyDiskLeaks.join(', ')}`);
  } finally {
    await solo.close();
    pyChild.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('NIGHT-DEF01-04: 三端保留键名/头名、带引号敏感键、Digest/OAuth 多段尾部与 PWD 边界', async () => {
  const hAuth = ['Author', 'ization'].join('');
  const awsKey = ['aws_secret_', 'access_key'].join('');
  const accessKey = ['access_', 'key'].join('');
  const passwordKey = ['pass', 'word'].join('');
  const passwdKey = ['pass', 'wd'].join('');
  const pwdKey = ['pw', 'd'].join('');
  const tokenKey = ['to', 'ken'].join('');
  const uiKey = ['x-board-ui-', 'session'].join('');
  const bearer = ['Bea', 'rer'].join('');
  const digest = ['Dig', 'est'].join('');
  const oauth = ['O', 'Auth'].join('');
  const q = "'";
  const quotedObj = (k, v) => JSON.stringify({ [k]: v });
  const red = '<redacted>';
  const awsVal = 'XeNightAwsSecret12345';
  const passwdVal = 'XeNightPasswdVal12345';
  const accessVal = 'XeNightAccessVal12345';
  const tokenVal = 'XeNightTokenVal12345';
  const uiVal = 'XeNightUiSessionVal12345';
  const bearerVal = 'XeNightBearerVal12345';
  const bareTokenVal = 'XeNightBareTokenVal12345';
  const passwordVal = 'XeNightPasswordVal1234';
  const pwdVal = 'XeNightPwdVal12345';
  const realPwdVal = 'XeNightRealPassword99';
  const nonceVal = 'NightNonceVal12345';
  const uriVal = '/night-secret-uri';
  const responseVal = 'NightDigestResponseVal123';
  const oauthCons = 'NightOauthConsVal123';
  const oauthTok = 'NightOauthTokenVal456';
  const oauthSig = 'NightOauthSigVal789';
  const fixtures = [
    {
      id: 'def01-quoted-aws',
      text: quotedObj(awsKey, awsVal),
      expected: quotedObj(awsKey, red),
      forbidden: [awsVal],
    },
    {
      id: 'def01-quoted-passwd',
      text: `${q}${passwdKey}${q}: ${q}${passwdVal}${q}`,
      expected: `${q}${passwdKey}${q}: ${q}${red}${q}`,
      forbidden: [passwdVal],
    },
    {
      id: 'def01-quoted-access-key',
      text: quotedObj(accessKey, accessVal),
      expected: quotedObj(accessKey, red),
      forbidden: [accessVal],
    },
    {
      id: 'def02-quoted-token',
      text: quotedObj(tokenKey, tokenVal),
      expected: quotedObj(tokenKey, red),
      forbidden: [tokenVal],
    },
    {
      id: 'def02-bare-password',
      text: `${passwordKey}=${passwordVal}`,
      expected: `${passwordKey}=${red}`,
      forbidden: [passwordVal],
    },
    {
      id: 'def02-bare-passwd',
      text: `${passwdKey}=${passwdVal}`,
      expected: `${passwdKey}=${red}`,
      forbidden: [passwdVal],
    },
    {
      id: 'def02-bare-token',
      text: `${tokenKey}=${bareTokenVal}`,
      expected: `${tokenKey}=${red}`,
      forbidden: [bareTokenVal],
    },
    {
      id: 'def02-auth-header',
      text: `${hAuth}: ${bearer} ${bearerVal}`,
      expected: `${hAuth}: ${red}`,
      forbidden: [bearerVal],
    },
    {
      id: 'def02-ui-session-header',
      text: `${uiKey}: ${uiVal}`,
      expected: `${uiKey}: ${red}`,
      forbidden: [uiVal],
    },
    {
      id: 'def03-digest-multi-param',
      text: `${hAuth}: ${digest} username=${q}night-user${q}, realm=${q}night-realm${q}, nonce=${q}${nonceVal}${q}, uri=${q}${uriVal}${q}, response=${q}${responseVal}${q}\nKEEP_NIGHT_AFTER_DIGEST=ok`,
      expected: `${hAuth}: ${red}\nKEEP_NIGHT_AFTER_DIGEST=ok`,
      forbidden: [nonceVal, uriVal, responseVal, 'night-user'],
    },
    {
      id: 'def03-oauth-quoted-multi-param',
      text: `${hAuth}: ${oauth} oauth_consumer_key=${q}${oauthCons}${q}, oauth_token=${q}${oauthTok}${q}, oauth_signature_method=${q}HMAC-SHA256${q}, oauth_signature=${q}${oauthSig}${q}, oauth_timestamp=${q}1700000000${q}\nKEEP_NIGHT_AFTER_OAUTH=ok`,
      expected: `${hAuth}: ${red}\nKEEP_NIGHT_AFTER_OAUTH=ok`,
      forbidden: [oauthCons, oauthTok, oauthSig, '1700000000'],
    },
    {
      id: 'def03-oauth-unquoted-multi-param',
      text: `${hAuth}: ${oauth} oauth_token=${oauthTok} oauth_signature=${oauthSig} oauth_nonce=${nonceVal}`,
      expected: `${hAuth}: ${red}`,
      forbidden: [oauthTok, oauthSig, nonceVal],
    },
    {
      id: 'def04-upper-pwd-env-preserved',
      text: 'PWD=/opt/night-board/workdir KEEP_PWD_PATH_OK',
      expected: 'PWD=/opt/night-board/workdir KEEP_PWD_PATH_OK',
      forbidden: [],
    },
    {
      id: 'def04-real-password-redacted',
      text: `${passwordKey}=${realPwdVal}`,
      expected: `${passwordKey}=${red}`,
      forbidden: [realPwdVal],
    },
    {
      id: 'def04-lower-pwd-redacted',
      text: `${pwdKey}=${pwdVal}`,
      expected: `${pwdKey}=${red}`,
      forbidden: [pwdVal],
    },
  ];

  const pyCheck = spawnSync(PYTHON_EXE, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' });
  assert.equal(pyCheck.status, 0, `PYTHON_EXE (${PYTHON_EXE}) 必须真实可用: ${pyCheck.stderr || pyCheck.stdout}`);

  for (const fx of fixtures) {
    const out = maskText(fx.text);
    assert.equal(out, fx.expected, `log.js [${fx.id}] 应保留键/头名且完整脱敏`);
    for (const bad of fx.forbidden) {
      assert.equal(out.includes(bad), false, `log.js [${fx.id}] 不得泄露 ${bad}`);
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-def-redact-'));
  const soloDir = path.join(tmpDir, 'solo');
  const pyState = path.join(tmpDir, 'py-state.json');
  fs.mkdirSync(soloDir, { recursive: true });
  const solo = await startSoloBoard({ stateDir: soloDir, port: 0, host: '127.0.0.1' });
  const pyPort = await freeSafePort();
  const pyToken = ['py-night-def', '-tok-', '887766554433'].join('');
  const pyChild = spawn(PYTHON_EXE, [BOARD_SERVER, '--bind', '127.0.0.1', '--port', String(pyPort), '--state', pyState], {
    env: { ...process.env, GP_BOARD_TOKEN: pyToken, PYTHONIOENCODING: 'utf-8' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    let healthy = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`http://127.0.0.1:${pyPort}/api/health`);
        if (r.status === 200) { healthy = true; break; }
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(healthy, true, 'board_server.py must start cleanly');

    const ends = [
      { label: 'solo', base: solo.url, token: solo.token },
      { label: 'python', base: `http://127.0.0.1:${pyPort}`, token: pyToken },
    ];
    for (const fx of fixtures) {
      assert.ok(Buffer.byteLength(`[${fx.id}] ${fx.expected}`) <= 300, `fixture [${fx.id}] 超出事件文本上限`);
      for (const end of ends) {
        const rSay = await fetch(`${end.base}/api/say`, {
          method: 'POST',
          headers: { 'x-board-token': end.token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: `[${fx.id}] ${fx.text}`, machine: `night-def-${end.label}` }),
        });
        assert.equal(rSay.status, 200, `${end.label} /api/say [${fx.id}] failed`);
        const rBoard = await fetch(`${end.base}/api/board`, { headers: { 'x-board-token': end.token } });
        assert.equal(rBoard.status, 200, `${end.label} /api/board [${fx.id}] failed`);
        const board = await rBoard.json();
        const ev = (board.events || []).find((e) => String(e.text || '').includes(`[${fx.id}] `));
        assert.ok(ev, `${end.label} [${fx.id}] 缺少事件快照`);
        assert.ok(String(ev.text).includes(fx.expected), `${end.label} [${fx.id}] 应保留键/头名，实际=${ev.text}`);
        for (const bad of fx.forbidden) {
          assert.equal(String(ev.text).includes(bad), false, `${end.label} [${fx.id}] 快照不得泄露 ${bad}`);
        }
      }
    }

    const disks = [
      { label: 'solo', file: path.join(soloDir, 'solo-board.json') },
      { label: 'python', file: pyState },
    ];
    for (const fx of fixtures) {
      const escaped = JSON.stringify(`[${fx.id}] ${fx.expected}`).slice(1, -1);
      for (const disk of disks) {
        const raw = fs.readFileSync(disk.file, 'utf8');
        assert.ok(raw.includes(escaped), `${disk.label} 磁盘 [${fx.id}] 应保留键/头名`);
        for (const bad of fx.forbidden) {
          assert.equal(raw.includes(bad), false, `${disk.label} 磁盘 [${fx.id}] 不得泄露 ${bad}`);
        }
      }
    }
  } finally {
    await solo.close();
    pyChild.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('EXT-R2B-BOUNDARY: 跨 /api/create (title 120) 与 /api/untake (note 200) 截断边界的凭证在三端均不泄露前缀或后缀', async () => {
  const pyCheck = spawnSync(PYTHON_EXE, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' });
  assert.equal(pyCheck.status, 0, `PYTHON_EXE (${PYTHON_EXE}) 必须真实可用`);

  const tokCreate = ['gh', 'p_'].join('') + 'BndCrPrefix1234567890TailEnd';
  const tokUntake = ['gh', 'p_'].join('') + 'BndUnPrefix9876543210TailEnd';
  const createTitle = 'T'.repeat(110) + tokCreate; // 110 + 32 = 142, crosses 120
  const untakeNote = 'N'.repeat(190) + tokUntake;  // 190 + 32 = 222, crosses 200
  const forbiddenFrags = ['BndCrPre', 'BndCrPrefix', 'TailEnd', 'BndUnPre', 'BndUnPrefix', 'ghp_BndCr', 'ghp_BndUn'];

  // 1) log.js
  const logOut = maskText(`${createTitle}\n${untakeNote}`);
  for (const frag of forbiddenFrags) {
    assert.equal(logOut.includes(frag), false, `log.js 不得泄露截断边界片段 ${frag}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cross-end-boundary-'));
  const soloDir = path.join(tmpDir, 'solo');
  const pyState = path.join(tmpDir, 'py-state.json');
  fs.mkdirSync(soloDir, { recursive: true });

  const solo = await startSoloBoard({ stateDir: soloDir, port: 0, host: '127.0.0.1' });
  const pyPort = await freeSafePort();
  const pyToken = ['py-bnd-tok', '-112233445566'].join('');
  const pyChild = spawn(PYTHON_EXE, [BOARD_SERVER, '--bind', '127.0.0.1', '--port', String(pyPort), '--state', pyState], {
    env: { ...process.env, GP_BOARD_TOKEN: pyToken, PYTHONIOENCODING: 'utf-8' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    let healthy = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`http://127.0.0.1:${pyPort}/api/health`);
        if (r.status === 200) { healthy = true; break; }
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(healthy, true, 'board_server.py must start cleanly');

    const runBoundaryFlow = async (baseUrl, token, label) => {
      if (label === 'solo') {
        const rSeen = await fetch(`${baseUrl}/api/seen`, {
          method: 'POST',
          headers: { 'x-board-token': token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ machine: 'worker-1' }),
        });
        assert.equal(rSeen.status, 200, 'solo /api/seen failed');
      }
      const rCreate = await fetch(`${baseUrl}/api/create`, {
        method: 'POST',
        headers: { 'x-board-token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task_id: 'bnd-t1',
          machine: 'worker-1',
          dispatch: 'auto',
          title: createTitle,
          goal: 'KEEP_BOUNDARY_GOAL_OK',
        }),
      });
      assert.equal(rCreate.status, 200, `${label} /api/create failed`);

      const rTake = await fetch(`${baseUrl}/api/take`, {
        method: 'POST',
        headers: { 'x-board-token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ task_id: 'bnd-t1', machine: 'worker-1', holder: 'h1' }),
      });
      assert.equal(rTake.status, 200, `${label} /api/take failed`);

      const rUntake = await fetch(`${baseUrl}/api/untake`, {
        method: 'POST',
        headers: { 'x-board-token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ task_id: 'bnd-t1', machine: 'worker-1', holder: 'h1', note: untakeNote }),
      });
      assert.equal(rUntake.status, 200, `${label} /api/untake failed`);

      const rBoard = await fetch(`${baseUrl}/api/board`, { headers: { 'x-board-token': token } });
      assert.equal(rBoard.status, 200, `${label} /api/board failed`);
      const boardText = JSON.stringify(await rBoard.json());
      assert.ok(boardText.includes('KEEP_BOUNDARY_GOAL_OK'), `${label} 应保留良性 goal`);
      for (const frag of forbiddenFrags) {
        assert.equal(boardText.includes(frag), false, `${label} /api/board 不得泄露跨边界片段 ${frag}`);
      }
    };

    await runBoundaryFlow(solo.url, solo.token, 'solo');
    const soloDisk = fs.readFileSync(path.join(soloDir, 'solo-board.json'), 'utf8');
    for (const frag of forbiddenFrags) {
      assert.equal(soloDisk.includes(frag), false, `solo 磁盘不得泄露跨边界片段 ${frag}`);
    }

    await runBoundaryFlow(`http://127.0.0.1:${pyPort}`, pyToken, 'python');
    const pyDisk = fs.readFileSync(pyState, 'utf8');
    for (const frag of forbiddenFrags) {
      assert.equal(pyDisk.includes(frag), false, `python 磁盘不得泄露跨边界片段 ${frag}`);
    }
  } finally {
    await solo.close();
    pyChild.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
