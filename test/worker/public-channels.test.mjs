import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import {
  checkGitHub,
  checkMarket,
  checkNpm,
  formatReport,
  parseArgs,
  runPublicChannelChecks,
} from '../../scripts/check-public-channels.mjs';

const FAKE_HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);
const FAKE_TARBALL = Buffer.from('fake-tarball-content-for-public-gate-test-2.10.2', 'utf8');
const FAKE_SHASUM = crypto.createHash('sha1').update(FAKE_TARBALL).digest('hex');
const FAKE_INTEGRITY = `sha512-${crypto.createHash('sha512').update(FAKE_TARBALL).digest('base64')}`;

async function startFixtureServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function makeFakeGit({
  head = FAKE_HEAD,
  remoteTagSha = FAKE_HEAD,
  tagPkgVersion = '2.10.2',
  lsRemoteThrows = null,
} = {}) {
  return (args) => {
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') return head;
    if (args[0] === 'ls-remote') {
      if (lsRemoteThrows) throw lsRemoteThrows;
      if (!remoteTagSha) return '';
      return `1111111111111111111111111111111111111111\trefs/tags/v2.10.2\n${remoteTagSha}\trefs/tags/v2.10.2^{}`;
    }
    if (args[0] === 'show' && String(args[1]).endsWith(':package.json')) {
      return JSON.stringify({ name: '@wfcj/dsh-job-board', version: tagPkgVersion });
    }
    throw new Error(`unexpected git args: ${args.join(' ')}`);
  };
}

test('PUB-01: 三项全绿（本地 HTTP fixture 端到端通过）', async () => {
  const srv = await startFixtureServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/repos/shaot92-del/dsh-job-board/releases/tags/v2.10.2') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        tag_name: 'v2.10.2',
        draft: false,
        prerelease: false,
        published_at: '2026-12-18T12:29:57Z',
      }));
      return;
    }
    if (u.pathname === '/%40wfcj%2Fdsh-job-board') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        'dist-tags': { latest: '2.10.2' },
        versions: {
          '2.10.2': {
            gitHead: FAKE_HEAD,
            dist: {
              shasum: FAKE_SHASUM,
              integrity: FAKE_INTEGRITY,
              tarball: `${srv.baseUrl}/tarball/dsh-job-board-2.10.2.tgz`,
            },
          },
        },
      }));
      return;
    }
    if (u.pathname === '/tarball/dsh-job-board-2.10.2.tgz') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(FAKE_TARBALL);
      return;
    }
    if (u.pathname === '/plugins.json') {
      assert.ok(u.searchParams.get('_cb'), 'plugins.json 请求必须带 cache-buster');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        plugins: [
          {
            name: 'dsh-job-board',
            npm: '@wfcj/dsh-job-board',
            version: '2.10.2',
            page: `${srv.baseUrl}/p/shaot92-del/dsh-job-board/`,
          },
        ],
      }));
      return;
    }
    if (u.pathname === '/p/shaot92-del/dsh-job-board/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><body><h1>dsh-job-board</h1><span>v2.10.2</span></body></html>');
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  try {
    const report = await runPublicChannelChecks(
      { version: '2.10.2', pkg: '@wfcj/dsh-job-board', repo: 'shaot92-del/dsh-job-board', waitMarket: 0 },
      {
        git: makeFakeGit(),
        npmPack: () => ({ shasum: FAKE_SHASUM, integrity: FAKE_INTEGRITY }),
        githubApiBase: srv.baseUrl,
        npmRegistryBase: srv.baseUrl,
        marketCatalogUrl: `${srv.baseUrl}/plugins.json`,
      },
    );
    assert.equal(report.ok, true);
    assert.deepEqual(
      report.checks.map((c) => [c.channel, c.ok, c.reason]),
      [
        ['github', true, 'ok'],
        ['npm', true, 'ok'],
        ['market', true, 'ok'],
      ],
    );
    const txt = formatReport(report);
    assert.match(txt, /SUMMARY PASS version=2\.10\.2/);
  } finally {
    await srv.close();
  }
});

test('PUB-02: GitHub 未发布/草稿/prerelease/commit 不符均精确拦截', async () => {
  const srv = await startFixtureServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname.endsWith('/v2.10.2')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Not Found' }));
      return;
    }
    if (u.pathname.endsWith('/v2.10.3')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ tag_name: 'v2.10.3', draft: true, prerelease: false, published_at: '2026-12-18T12:00:00Z' }));
      return;
    }
    if (u.pathname.endsWith('/v2.10.4')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ tag_name: 'v2.10.4', draft: false, prerelease: true, published_at: '2026-12-18T12:00:00Z' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    // 未发布 (404)
    const r404 = await checkGitHub(
      { version: '2.10.2', repo: 'shaot92-del/dsh-job-board', localHead: FAKE_HEAD },
      { git: makeFakeGit(), githubApiBase: srv.baseUrl },
    );
    assert.equal(r404.ok, false);
    assert.equal(r404.reason, 'github-release-missing');

    // 草稿 (draft=true)
    const rDraft = await checkGitHub(
      { version: '2.10.3', repo: 'shaot92-del/dsh-job-board', localHead: FAKE_HEAD },
      {
        git: (args) => {
          if (args[0] === 'ls-remote') return `${FAKE_HEAD}\trefs/tags/v2.10.3^{}`;
          if (args[0] === 'show') return JSON.stringify({ version: '2.10.3' });
          return FAKE_HEAD;
        },
        githubApiBase: srv.baseUrl,
      },
    );
    assert.equal(rDraft.ok, false);
    assert.equal(rDraft.reason, 'github-release-missing');

    // prerelease=true
    const rPre = await checkGitHub(
      { version: '2.10.4', repo: 'shaot92-del/dsh-job-board', localHead: FAKE_HEAD },
      {
        git: (args) => {
          if (args[0] === 'ls-remote') return `${FAKE_HEAD}\trefs/tags/v2.10.4^{}`;
          if (args[0] === 'show') return JSON.stringify({ version: '2.10.4' });
          return FAKE_HEAD;
        },
        githubApiBase: srv.baseUrl,
      },
    );
    assert.equal(rPre.ok, false);
    assert.equal(rPre.reason, 'github-release-missing');

    // 远端 tag commit !== HEAD
    const rCommit = await checkGitHub(
      { version: '2.10.2', repo: 'shaot92-del/dsh-job-board', localHead: FAKE_HEAD },
      { git: makeFakeGit({ remoteTagSha: OTHER_HEAD }), githubApiBase: srv.baseUrl },
    );
    assert.equal(rCommit.ok, false);
    assert.equal(rCommit.reason, 'github-tag-mismatch');

    // tag 内 package.json 版本不符
    const rPkgVer = await checkGitHub(
      { version: '2.10.2', repo: 'shaot92-del/dsh-job-board', localHead: FAKE_HEAD },
      { git: makeFakeGit({ tagPkgVersion: '2.10.1' }), githubApiBase: srv.baseUrl },
    );
    assert.equal(rPkgVer.ok, false);
    assert.equal(rPkgVer.reason, 'github-tag-mismatch');
  } finally {
    await srv.close();
  }
});

test('PUB-03: npm latest/integrity/pack/缺字段/gitHead 不符均精确拦截', async () => {
  let mode = 'latest-stale';
  const srv = await startFixtureServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/%40wfcj%2Fdsh-job-board') {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (mode === 'latest-stale') {
        res.end(JSON.stringify({ 'dist-tags': { latest: '2.10.1' }, versions: {} }));
        return;
      }
      if (mode === 'missing-dist') {
        res.end(JSON.stringify({
          'dist-tags': { latest: '2.10.2' },
          versions: { '2.10.2': { dist: { shasum: FAKE_SHASUM } } },
        }));
        return;
      }
      if (mode === 'githead-mismatch') {
        res.end(JSON.stringify({
          'dist-tags': { latest: '2.10.2' },
          versions: {
            '2.10.2': {
              gitHead: OTHER_HEAD,
              dist: { shasum: FAKE_SHASUM, integrity: FAKE_INTEGRITY, tarball: `${srv.baseUrl}/pkg.tgz` },
            },
          },
        }));
        return;
      }
      res.end(JSON.stringify({
        'dist-tags': { latest: '2.10.2' },
        versions: {
          '2.10.2': {
            dist: { shasum: FAKE_SHASUM, integrity: FAKE_INTEGRITY, tarball: `${srv.baseUrl}/pkg.tgz` },
          },
        },
      }));
      return;
    }
    if (u.pathname === '/pkg.tgz') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(mode === 'bad-tarball' ? Buffer.from('tampered-bytes') : FAKE_TARBALL);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    mode = 'latest-stale';
    const rLatest = await checkNpm(
      { version: '2.10.2', localHead: FAKE_HEAD },
      { npmRegistryBase: srv.baseUrl, npmPack: () => ({ shasum: FAKE_SHASUM, integrity: FAKE_INTEGRITY }) },
    );
    assert.equal(rLatest.ok, false);
    assert.equal(rLatest.reason, 'npm-latest-mismatch');

    mode = 'missing-dist';
    const rMissing = await checkNpm(
      { version: '2.10.2', localHead: FAKE_HEAD },
      { npmRegistryBase: srv.baseUrl, npmPack: () => ({ shasum: FAKE_SHASUM, integrity: FAKE_INTEGRITY }) },
    );
    assert.equal(rMissing.ok, false);
    assert.equal(rMissing.reason, 'npm-integrity-mismatch');

    mode = 'githead-mismatch';
    const rGitHead = await checkNpm(
      { version: '2.10.2', localHead: FAKE_HEAD },
      { npmRegistryBase: srv.baseUrl, npmPack: () => ({ shasum: FAKE_SHASUM, integrity: FAKE_INTEGRITY }) },
    );
    assert.equal(rGitHead.ok, false);
    assert.equal(rGitHead.reason, 'npm-integrity-mismatch');

    mode = 'bad-tarball';
    const rIntegrity = await checkNpm(
      { version: '2.10.2', localHead: FAKE_HEAD },
      { npmRegistryBase: srv.baseUrl, npmPack: () => ({ shasum: FAKE_SHASUM, integrity: FAKE_INTEGRITY }) },
    );
    assert.equal(rIntegrity.ok, false);
    assert.equal(rIntegrity.reason, 'npm-integrity-mismatch');

    mode = 'ok-tarball';
    const rPack = await checkNpm(
      { version: '2.10.2', localHead: FAKE_HEAD },
      { npmRegistryBase: srv.baseUrl, npmPack: () => ({ shasum: '0'.repeat(40), integrity: 'sha512-other' }) },
    );
    assert.equal(rPack.ok, false);
    assert.equal(rPack.reason, 'npm-pack-mismatch');
  } finally {
    await srv.close();
  }
});

test('PUB-04: market stale 失败、wait-market 轮询后成功、超时失败', async () => {
  // 1) 无等待直接 stale 失败
  const rStale = await checkMarket(
    { version: '2.10.2', waitMarket: 0 },
    {
      fetch: async () => new Response(JSON.stringify({
        plugins: [{ npm: '@wfcj/dsh-job-board', version: '2.10.1' }],
      }), { status: 200 }),
    },
  );
  assert.equal(rStale.ok, false);
  assert.equal(rStale.reason, 'market-catalog-stale');
  assert.match(rStale.detail || '', /02:23 UTC/);
  assert.match(rStale.detail || '', /workflow_dispatch/);

  // 2) wait-market 轮询 3 次后成功（含页面 200 且带版本号）
  let clock = 1000;
  let calls = 0;
  const sleeps = [];
  const rPollOk = await checkMarket(
    { version: '2.10.2', waitMarket: 30 },
    {
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      fetch: async (url) => {
        if (String(url).includes('/plugins.json')) {
          calls += 1;
          const ver = calls >= 3 ? '2.10.2' : '2.10.1';
          return new Response(JSON.stringify({
            plugins: [{ npm: '@wfcj/dsh-job-board', version: ver, page: 'https://example.test/p/dsh-job-board/' }],
          }), { status: 200 });
        }
        return new Response('<html>version 2.10.2</html>', { status: 200 });
      },
    },
  );
  assert.equal(rPollOk.ok, true);
  assert.equal(rPollOk.reason, 'ok');
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [2000, 4000]);

  // 3) wait-market 超时仍 stale -> FAIL market-catalog-stale
  let clock2 = 0;
  let calls2 = 0;
  const rPollTimeout = await checkMarket(
    { version: '2.10.2', waitMarket: 5 },
    {
      now: () => clock2,
      sleep: async (ms) => {
        clock2 += ms;
      },
      fetch: async () => {
        calls2 += 1;
        return new Response(JSON.stringify({
          plugins: [{ npm: '@wfcj/dsh-job-board', version: '2.10.1' }],
        }), { status: 200 });
      },
    },
  );
  assert.equal(rPollTimeout.ok, false);
  assert.equal(rPollTimeout.reason, 'market-catalog-stale');
  assert.ok(calls2 >= 2, `期望至少轮询 2 次，实际 ${calls2}`);
  assert.equal(clock2, 5000);
});

test('PUB-05: 网络异常 fail-closed 且绝不泄露 token/cookie 等敏感值', async () => {
  const secretToken = 'ghp_SecretTokenValue1234567890abcdef';
  const secretCookie = 'session_id=topsecretcookie987654321';

  const report = await runPublicChannelChecks(
    { version: '2.10.2', waitMarket: 0 },
    {
      env: { GITHUB_TOKEN: secretToken },
      git: makeFakeGit(),
      fetch: async () => {
        throw new Error(
          `connect failed Authorization: Bearer ${secretToken} Cookie: ${secretCookie} ?access_token=npm_VerySecretToken123456`,
        );
      },
    },
  );

  assert.equal(report.ok, false);
  for (const c of report.checks) {
    assert.equal(c.ok, false);
    assert.equal(c.reason, 'network-error');
  }

  const textOut = formatReport(report, { json: false });
  const jsonOut = formatReport(report, { json: true });
  for (const out of [textOut, jsonOut]) {
    assert.equal(out.includes(secretToken), false, '输出不得包含 GITHUB_TOKEN 明文');
    assert.equal(out.includes(secretCookie), false, '输出不得包含 Cookie 明文');
    assert.equal(out.includes('npm_VerySecretToken123456'), false, '输出不得包含 npm token 明文');
    assert.match(out, /<redacted>/);
  }

  // CLI 参数校验：非法 --wait-market 抛错
  assert.throws(() => parseArgs(['--version', '2.10.2', '--wait-market', '-5']), /非负数字/);
});

test('PUB-06: 200 响应头后 body 卡住（JSON/tarball/page）必须在 timeoutMs 内中止并报 network-error（不挂死）', async () => {
  const openRes = new Set();
  const srv = await startFixtureServer((req, res) => {
    openRes.add(res);
    res.on('close', () => openRes.delete(res));
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/repos/shaot92-del/dsh-job-board/releases/tags/v2.10.2') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"tag_name":"v2.10.2"');
      // 故意不 end()，模拟 body 卡住
      return;
    }
    if (u.pathname === '/%40wfcj%2Fdsh-job-board') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        'dist-tags': { latest: '2.10.2' },
        versions: {
          '2.10.2': {
            dist: { shasum: FAKE_SHASUM, integrity: FAKE_INTEGRITY, tarball: `${srv.baseUrl}/stalled.tgz` },
          },
        },
      }));
      return;
    }
    if (u.pathname === '/stalled.tgz') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.write(Buffer.from('partial-tarball-chunk'));
      return;
    }
    if (u.pathname === '/plugins.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        plugins: [{ npm: '@wfcj/dsh-job-board', version: '2.10.2', page: `${srv.baseUrl}/stalled-page` }],
      }));
      return;
    }
    if (u.pathname === '/stalled-page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.write('<html><body>partial');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const t0 = Date.now();
    const report = await runPublicChannelChecks(
      { version: '2.10.2', pkg: '@wfcj/dsh-job-board', repo: 'shaot92-del/dsh-job-board', waitMarket: 0 },
      {
        timeoutMs: 250,
        git: makeFakeGit(),
        npmPack: () => ({ shasum: FAKE_SHASUM, integrity: FAKE_INTEGRITY }),
        githubApiBase: srv.baseUrl,
        npmRegistryBase: srv.baseUrl,
        marketCatalogUrl: `${srv.baseUrl}/plugins.json`,
      },
    );
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 4000, `3 路 body 超时应在短时间内收敛，实际耗时 ${elapsed}ms`);
    assert.equal(report.ok, false);
    for (const c of report.checks) {
      assert.equal(c.ok, false, `${c.channel} body 卡住必须 FAIL`);
      assert.equal(c.reason, 'network-error', `${c.channel} body 超时原因码应为 network-error`);
      assert.match(c.detail || '', /timeout/i, `${c.channel} detail 应包含 timeout`);
    }
  } finally {
    for (const r of openRes) {
      try { r.destroy(); } catch {}
    }
    await srv.close();
  }
});

test('PUB-07: 公开目录 JSON 超过旧 16 MiB 上限仍可读取解析，超过新 64 MiB 上限仍 fail-closed', async () => {
  const OLD_JSON_CAP = 16 * 1024 * 1024;
  const NEW_JSON_CAP = 64 * 1024 * 1024;

  // 构造合法的公开目录 JSON（单独一条目标插件 + 超长 description 充体积），ASCII 字节数等于 totalBytes。
  function makeCatalogBody(totalBytes) {
    const head = '{"plugins":[{"name":"dsh-job-board","npm":"@wfcj/dsh-job-board","version":"2.10.2","description":"';
    const tail = '"}]}';
    const pad = totalBytes - Buffer.byteLength(head + tail, 'utf8');
    assert.ok(pad > 0);
    return `${head}${'x'.repeat(pad)}${tail}`;
  }

  const LARGE_BYTES = 17 * 1024 * 1024;
  const largeBody = Buffer.from(makeCatalogBody(LARGE_BYTES), 'utf8');
  assert.equal(largeBody.length, LARGE_BYTES);
  assert.ok(largeBody.length > OLD_JSON_CAP && largeBody.length < NEW_JSON_CAP);
  assert.equal(JSON.parse(largeBody.toString('utf8')).plugins[0].version, '2.10.2');

  const overflowPad = Buffer.alloc(256 * 1024, 'x');

  async function streamOverflowBody(res) {
    const head = '{"plugins":[{"name":"dsh-job-board","npm":"@wfcj/dsh-job-board","version":"2.10.2","description":"';
    const tail = '"}]}';
    // 总正文 = NEW_JSON_CAP + 1 字节：仍是合法目录 JSON，仅超过新上限 1 字节。
    let remain = NEW_JSON_CAP + 1 - Buffer.byteLength(head + tail, 'utf8');
    res.write(head);
    while (remain > 0) {
      const piece = overflowPad.subarray(0, Math.min(remain, overflowPad.length));
      remain -= piece.length;
      if (!res.write(piece)) {
        await new Promise((resolve) => {
          const onDone = () => {
            res.off('drain', onDrain);
            res.off('close', onDone);
            resolve();
          };
          const onDrain = () => onDone();
          res.once('drain', onDrain);
          res.once('close', onDone);
        });
      }
    }
    res.end(tail);
  }

  const openRes = new Set();
  const srv = await startFixtureServer((req, res) => {
    openRes.add(res);
    res.on('close', () => openRes.delete(res));
    res.on('error', () => {});
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/plugins-large-declared.json') {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(largeBody.length) });
      res.end(largeBody);
      return;
    }
    if (u.pathname === '/plugins-large-chunked.json') {
      // 不设 Content-Length（Transfer-Encoding: chunked），覆盖实际累计字节数分支。
      res.writeHead(200, { 'content-type': 'application/json' });
      for (let off = 0; off < largeBody.length; off += 1024 * 1024) {
        res.write(largeBody.subarray(off, Math.min(largeBody.length, off + 1024 * 1024)));
      }
      res.end();
      return;
    }
    if (u.pathname === '/plugins-over-declared.json') {
      // 只需声明的 Content-Length 超限即可拦截；客户端取消响应，不实际传输 64 MiB。
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(NEW_JSON_CAP + 1) });
      res.flushHeaders();
      return;
    }
    if (u.pathname === '/plugins-over-chunked.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      streamOverflowBody(res).catch(() => {});
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    // 1) 声明 Content-Length 的 17 MiB 目录：旧上限 16 MiB 下会报 response too large，修复后应成功解析。
    const rDeclared = await checkMarket(
      { version: '2.10.2', waitMarket: 0 },
      { marketCatalogUrl: `${srv.baseUrl}/plugins-large-declared.json` },
    );
    assert.equal(rDeclared.ok, true, rDeclared.detail || rDeclared.reason);
    assert.equal(rDeclared.reason, 'ok');
    assert.match(rDeclared.actual, /catalog\.version=2\.10\.2/);

    // 2) chunked（无 Content-Length）的 17 MiB 目录：旧上限按实际累计字节截断同样失败，修复后应成功解析。
    const rChunked = await checkMarket(
      { version: '2.10.2', waitMarket: 0 },
      { marketCatalogUrl: `${srv.baseUrl}/plugins-large-chunked.json` },
    );
    assert.equal(rChunked.ok, true, rChunked.detail || rChunked.reason);
    assert.equal(rChunked.reason, 'ok');
    assert.match(rChunked.actual, /catalog\.version=2\.10\.2/);

    // 3) 超过新上限 64 MiB 的正文仍必须 fail-closed（声明长度与实际累计两条路径都保留有界保护）。
    const rOverDeclared = await checkMarket(
      { version: '2.10.2', waitMarket: 0 },
      { marketCatalogUrl: `${srv.baseUrl}/plugins-over-declared.json` },
    );
    assert.equal(rOverDeclared.ok, false);
    assert.equal(rOverDeclared.reason, 'network-error');
    assert.match(
      rOverDeclared.detail || '',
      new RegExp(`response too large \\(${NEW_JSON_CAP + 1} > ${NEW_JSON_CAP} bytes\\)`),
    );

    const rOverChunked = await checkMarket(
      { version: '2.10.2', waitMarket: 0 },
      { marketCatalogUrl: `${srv.baseUrl}/plugins-over-chunked.json` },
    );
    assert.equal(rOverChunked.ok, false);
    assert.equal(rOverChunked.reason, 'network-error');
    assert.match(rOverChunked.detail || '', new RegExp(`response too large \\(\\d+ > ${NEW_JSON_CAP} bytes\\)`));
  } finally {
    for (const r of openRes) {
      try { r.destroy(); } catch {}
    }
    await srv.close();
  }
});

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const PUBLIC_GATE_WORKFLOW_FILE = path.join(REPO_ROOT, '.github', 'workflows', 'public-release-gate.yml');
const PUBLIC_GATE_SCRIPT_REL = 'scripts/check-public-channels.mjs';
const PUBLIC_GATE_JOB_NAME = 'verify-public-channels';
const PUBLIC_GATE_EXPECTED_ARGS = new Map([
  ['--root', '$GITHUB_WORKSPACE'],
  ['--version', '$TARGET_VERSION'],
  ['--repo', '$TARGET_REPO'],
  ['--wait-market', '0'],
]);
const PUBLIC_GATE_EXPECTED_ENV = [
  ['TARGET_VERSION', '${{ steps.resolve.outputs.version }}'],
  ['TARGET_REPO', '${{ github.repository }}'],
];
const COPY_SCRIPT_COMMAND_RE = /\b(?:cp|mv|install|rsync|scp)\b/;
const TARGET_TAG_CHECKOUT_RE = /^git\s+checkout\s+--detach\s+(?:"refs\/tags\/\$\{?TAG\}?"|refs\/tags\/\$\{?TAG\}?)\s*$/;

function yamlIndentOf(line) {
  return line.length - line.trimStart().length;
}

function stripYamlInlineComment(input) {
  const s = String(input ?? '');
  let quote = null;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).trimEnd();
  }
  return s;
}

function parseYamlScalar(raw) {
  const v = String(raw ?? '').trim();
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try { return JSON.parse(v); } catch { return v.slice(1, -1); }
  }
  return v;
}

// 只提取 job 内各 step 的 name/id/uses/env/run；不支持完整 YAML，但足以按结构校验本 workflow，
// 且不依赖 Python/PyYAML，避免核心回归因环境缺失被跳过。
function parseWorkflowStepBlock(rawLines) {
  const step = { name: '', id: '', uses: '', run: '', hasRun: false, env: {} };
  let i = 0;
  while (i < rawLines.length) {
    const line = rawLines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) { i += 1; continue; }
    if (yamlIndentOf(line) !== 2) { i += 1; continue; }
    const m = /^([A-Za-z_][A-Za-z0-9_-]*):(?:\s*(.*))?$/.exec(line.slice(2));
    if (!m) { i += 1; continue; }
    const key = m[1];
    const rest = (m[2] ?? '').trim();
    if (key === 'run') {
      const header = /^([|>])([+-]?)(\d*)\s*(?:#.*)?$/.exec(rest);
      if (header) {
        i += 1;
        const collected = [];
        while (i < rawLines.length) {
          const bodyLine = rawLines[i];
          if (!bodyLine.trim()) { collected.push(''); i += 1; continue; }
          if (yamlIndentOf(bodyLine) <= 2) break;
          collected.push(bodyLine);
          i += 1;
        }
        const nonBlank = collected.filter((l) => l.trim());
        const minIndent = nonBlank.length ? Math.min(...nonBlank.map(yamlIndentOf)) : 0;
        const dedented = collected.map((l) => (l.trim() ? l.slice(minIndent) : ''));
        const joined = header[1] === '>'
          ? dedented.filter((l) => l.trim()).join(' ')
          : dedented.join('\n');
        step.run = joined.replace(/\n+$/, '');
        step.hasRun = true;
        continue;
      }
      step.run = parseYamlScalar(stripYamlInlineComment(rest));
      step.hasRun = true;
      i += 1;
      continue;
    }
    if (key === 'env') {
      i += 1;
      let envKeyIndent = null;
      while (i < rawLines.length) {
        const envLine = rawLines[i];
        if (!envLine.trim() || envLine.trim().startsWith('#')) { i += 1; continue; }
        const envIndent = yamlIndentOf(envLine);
        if (envIndent <= 2) break;
        if (envKeyIndent === null) envKeyIndent = envIndent;
        if (envIndent === envKeyIndent) {
          const em = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(envLine.trim());
          if (em) step.env[em[1]] = parseYamlScalar(stripYamlInlineComment(em[2]));
        }
        i += 1;
      }
      continue;
    }
    const value = parseYamlScalar(stripYamlInlineComment(rest));
    if (key === 'name') step.name = value;
    else if (key === 'id') step.id = value;
    else if (key === 'uses') step.uses = value;
    i += 1;
  }
  return step;
}

function extractWorkflowJobSteps(text, jobName) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blankOrComment = (line) => line.trim() === '' || line.trimStart().startsWith('#');
  const jobsLine = lines.findIndex((line) => yamlIndentOf(line) === 0 && /^jobs:\s*(?:#.*)?$/.test(line.trim()));
  if (jobsLine < 0) throw new Error('workflow 缺少顶层 jobs 键');
  let jobStart = -1;
  let jobIndent = -1;
  for (let i = jobsLine + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (blankOrComment(line)) continue;
    const indent = yamlIndentOf(line);
    if (indent === 0) break;
    if (line.trim() === `${jobName}:`) { jobStart = i; jobIndent = indent; break; }
  }
  if (jobStart < 0) throw new Error(`workflow 缺少作业 ${jobName}`);
  let jobEnd = lines.length;
  for (let i = jobStart + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (blankOrComment(line)) continue;
    if (yamlIndentOf(line) <= jobIndent) { jobEnd = i; break; }
  }
  let stepsStart = -1;
  let stepsIndent = -1;
  for (let i = jobStart + 1; i < jobEnd; i += 1) {
    if (blankOrComment(lines[i])) continue;
    const m = /^(\s*)steps:\s*(?:#.*)?$/.exec(lines[i]);
    if (m) { stepsStart = i; stepsIndent = m[1].length; break; }
  }
  if (stepsStart < 0) throw new Error(`作业 ${jobName} 缺少 steps`);
  let stepsEnd = jobEnd;
  for (let i = stepsStart + 1; i < jobEnd; i += 1) {
    const line = lines[i];
    if (blankOrComment(line)) continue;
    if (yamlIndentOf(line) <= stepsIndent) { stepsEnd = i; break; }
  }
  const rawSteps = [];
  let current = null;
  let itemIndent = -1;
  for (let i = stepsStart + 1; i < stepsEnd; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) { if (current) current.push(''); continue; }
    const indent = yamlIndentOf(line);
    if (trimmed.startsWith('#')) {
      if (current && itemIndent >= 0 && indent > itemIndent) current.push(line.slice(itemIndent));
      continue;
    }
    if (itemIndent < 0) {
      if (!(trimmed === '-' || trimmed.startsWith('- '))) throw new Error(`作业 ${jobName} 的 steps 不是列表`);
      itemIndent = indent;
    }
    if (indent === itemIndent && (trimmed === '-' || trimmed.startsWith('- '))) {
      if (current) rawSteps.push(current);
      const rest = trimmed === '-' ? '' : trimmed.slice(1).trimStart();
      current = [rest ? `  ${rest}` : '  '];
      continue;
    }
    if (current && indent > itemIndent) { current.push(line.slice(itemIndent)); continue; }
    if (indent < itemIndent) break;
  }
  if (current) rawSteps.push(current);
  return rawSteps.map(parseWorkflowStepBlock);
}

function stripShellComments(script) {
  return String(script ?? '').split('\n').map((line) => {
    let quote = null;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quote === "'") {
        if (ch === "'") quote = null;
        continue;
      }
      if (quote === '"') {
        if (ch === '\\') { i += 1; continue; }
        if (ch === '"') quote = null;
        continue;
      }
      if (ch === "'" || ch === '"') { quote = ch; continue; }
      if (ch === '\\') { i += 1; continue; }
      if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
    }
    return line;
  }).join('\n');
}

// 仅接受单条直接调用：node <仓库相对脚本> [args...]；管道、重定向、命令串联、命令替换一律不算直接调用。
function tokenizeShellCommand(line) {
  const tokens = [];
  let current = '';
  let hasToken = false;
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else { current += ch; hasToken = true; }
      continue;
    }
    if (quote === '"') {
      if (ch === '"') { quote = null; continue; }
      if (ch === '\\' && i + 1 < line.length && '"\\$`'.includes(line[i + 1])) {
        current += line[i + 1];
        i += 1;
        hasToken = true;
        continue;
      }
      if (ch === '`' || (ch === '$' && line[i + 1] === '(')) return { tokens: [], unsafe: true };
      current += ch;
      hasToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; hasToken = true; continue; }
    if (/\s/.test(ch)) {
      if (hasToken) { tokens.push(current); current = ''; hasToken = false; }
      continue;
    }
    if (ch === '\\') {
      if (i + 1 < line.length) { current += line[i + 1]; i += 1; hasToken = true; }
      continue;
    }
    if (';|&<>()`'.includes(ch)) return { tokens: [], unsafe: true };
    if (ch === '$' && line[i + 1] === '(') return { tokens: [], unsafe: true };
    current += ch;
    hasToken = true;
  }
  if (quote !== null) return { tokens: [], unsafe: true };
  if (hasToken) tokens.push(current);
  return { tokens, unsafe: false };
}

function parseDirectNodeInvocation(line) {
  const { tokens, unsafe } = tokenizeShellCommand(line);
  if (unsafe || tokens.length < 2 || tokens[0] !== 'node') return { direct: false, args: [] };
  if (tokens[1] !== PUBLIC_GATE_SCRIPT_REL && tokens[1] !== `./${PUBLIC_GATE_SCRIPT_REL}`) {
    return { direct: false, args: [] };
  }
  return { direct: true, args: tokens.slice(2) };
}

function mentionsRunnerTemp(line) {
  return /\$(?:\{RUNNER_TEMP\}|RUNNER_TEMP)(?![A-Za-z0-9_])|\$\{\{\s*runner\.temp\s*\}\}/i.test(line);
}

function normalizeWorkflowExpr(value) {
  return String(value ?? '').replace(/\s+/g, '');
}

function normalizeShellRef(value) {
  return String(value ?? '').replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, '$$$1');
}

/**
 * 校验 public-release-gate workflow 的执行形态（纯函数，便于把任意 workflow 文本喂入做红/绿对照）。
 * 返回 { ok, problems:[{ code, message }] }。
 */
export function validatePublicReleaseGateWorkflow(text) {
  const problems = [];
  const add = (code, message) => { problems.push({ code, message }); };
  let steps;
  try {
    steps = extractWorkflowJobSteps(text, PUBLIC_GATE_JOB_NAME);
  } catch (err) {
    add('workflow-parse-error', err && err.message ? err.message : String(err));
    return { ok: false, problems };
  }
  if (steps.length === 0) {
    add('no-steps', `作业 ${PUBLIC_GATE_JOB_NAME} 没有任何 step`);
    return { ok: false, problems };
  }

  const invocations = [];
  for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
    const step = steps[stepIndex];
    if (!step.hasRun) continue;
    const where = step.name || step.id || step.uses || `steps[${stepIndex + 1}]`;
    const activeLines = stripShellComments(step.run).split('\n').map((l) => l.trim()).filter(Boolean);
    for (const line of activeLines) {
      if (!line.includes('check-public-channels.mjs')) continue;
      if (COPY_SCRIPT_COMMAND_RE.test(line)) {
        add('legacy-copy-command', `步骤「${where}」仍在复制/搬运检查脚本：${line}`);
      }
      if (mentionsRunnerTemp(line)) {
        add('runner-temp-script-path', `步骤「${where}」引用了 RUNNER_TEMP 下的检查脚本路径：${line}`);
      }
      const parsed = parseDirectNodeInvocation(line);
      if (!parsed.direct) {
        add('non-direct-invocation', `步骤「${where}」必须直接以 node 执行仓库相对脚本 ${PUBLIC_GATE_SCRIPT_REL}：${line}`);
        continue;
      }
      invocations.push({ step, stepIndex, line, args: parsed.args });
    }
  }

  if (invocations.length === 0) {
    add('missing-direct-invocation', `未找到直接以 node 执行 ${PUBLIC_GATE_SCRIPT_REL} 的步骤`);
  } else if (invocations.length > 1) {
    add('multiple-direct-invocations', `只应有一个直接执行 ${PUBLIC_GATE_SCRIPT_REL} 的步骤，实际 ${invocations.length} 个`);
  }
  const verify = invocations.length === 1 ? invocations[0] : null;
  if (verify) {
    const argValues = new Map();
    let argsUsable = true;
    for (let i = 0; i < verify.args.length;) {
      const flag = verify.args[i];
      if (!PUBLIC_GATE_EXPECTED_ARGS.has(flag)) {
        add('unexpected-argument', `检查脚本出现预期之外的参数：${flag}`);
        argsUsable = false;
        break;
      }
      const value = verify.args[i + 1];
      if (value === undefined || value === '' || value.startsWith('--')) {
        add('missing-argument-value', `参数 ${flag} 缺少取值`);
        argsUsable = false;
        break;
      }
      if (argValues.has(flag)) {
        add('duplicate-argument', `参数 ${flag} 重复出现`);
        argsUsable = false;
        break;
      }
      argValues.set(flag, normalizeShellRef(value));
      i += 2;
    }
    if (argsUsable) {
      for (const [flag, expectedValue] of PUBLIC_GATE_EXPECTED_ARGS) {
        if (!argValues.has(flag)) {
          add('missing-argument', `检查脚本缺少关键参数 ${flag} ${expectedValue}`);
        } else if (argValues.get(flag) !== normalizeShellRef(expectedValue)) {
          add('argument-value-mismatch', `参数 ${flag} 期望 ${expectedValue}，实际 ${argValues.get(flag)}`);
        }
      }
    }
    for (const [name, expectedExpr] of PUBLIC_GATE_EXPECTED_ENV) {
      const actual = verify.step.env[name];
      if (actual === undefined) {
        add('env-wiring-missing', `检查步骤缺少环境变量 ${name}`);
      } else if (normalizeWorkflowExpr(actual) !== normalizeWorkflowExpr(expectedExpr)) {
        add('env-wiring-mismatch', `环境变量 ${name} 期望 ${expectedExpr}，实际 ${actual}`);
      }
    }
  }

  const resolveEntries = steps.map((step, index) => ({ step, index })).filter((entry) => entry.step.id === 'resolve');
  let checkout = null;
  if (resolveEntries.length !== 1) {
    add('resolve-step-count', `必须恰好有一个 id: resolve 的步骤，实际 ${resolveEntries.length} 个`);
  } else {
    const entry = resolveEntries[0];
    const activeLines = entry.step.hasRun
      ? stripShellComments(entry.step.run).split('\n').map((l) => l.trim()).filter(Boolean)
      : [];
    const checkoutLines = activeLines.filter((line) => /^git\s+checkout\s+--detach(?:\s|$)/.test(line));
    if (checkoutLines.length !== 1) {
      add('target-tag-checkout-missing', `resolve 步骤必须执行一次 git checkout --detach 检出目标 tag，实际 ${checkoutLines.length} 次`);
    } else if (!TARGET_TAG_CHECKOUT_RE.test(checkoutLines[0])) {
      add('target-tag-checkout-invalid', `resolve 步骤必须检出由 TAG 构造的 refs/tags/${'${TAG}'}，实际：${checkoutLines[0]}`);
    } else {
      checkout = { stepIndex: entry.index, line: checkoutLines[0] };
    }
  }
  if (verify && checkout && checkout.stepIndex >= verify.stepIndex) {
    add('checkout-not-before-verify', '目标 tag 的 checkout 步骤必须排在执行公开发布检查之前');
  }
  return { ok: problems.length === 0, problems };
}

function problemCodes(result) {
  return result.problems.map((p) => p.code);
}

test('PUB-08: public-release-gate workflow 直接执行仓库内脚本且关键参数完整', () => {
  const workflow = fs.readFileSync(PUBLIC_GATE_WORKFLOW_FILE, 'utf8');
  const result = validatePublicReleaseGateWorkflow(workflow);
  assert.deepEqual(result.problems, [], `public-release-gate workflow 结构不符合要求：\n${JSON.stringify(result.problems, null, 2)}`);
  assert.equal(result.ok, true);
  assert.ok(fs.existsSync(path.join(REPO_ROOT, PUBLIC_GATE_SCRIPT_REL)), '检查脚本必须位于仓库相对路径 scripts/check-public-channels.mjs');
});

test('PUB-09: NEW-01 回归：旧形态复制到 RUNNER_TEMP 执行副本被拒绝，新形态通过', () => {
  const workflow = fs.readFileSync(PUBLIC_GATE_WORKFLOW_FILE, 'utf8');
  const newForm = validatePublicReleaseGateWorkflow(workflow);
  assert.equal(newForm.ok, true, JSON.stringify(newForm.problems));

  // 只读地从当前新形态文本构造等价旧形态：恢复 RUNNER_TEMP 复制行 + 执行临时副本。
  const withCopy = workflow.replace(
    /^([ \t]*)set -euo pipefail[ \t]*$/m,
    (line, indent) => `${line}\n${indent}cp ${PUBLIC_GATE_SCRIPT_REL} "$RUNNER_TEMP/check-public-channels.mjs"`,
  );
  assert.notEqual(withCopy, workflow, '旧形态构造失败：未找到 set -euo pipefail 锚点');
  const partialCopy = validatePublicReleaseGateWorkflow(withCopy);
  assert.equal(partialCopy.ok, false, '仅保留 RUNNER_TEMP 复制命令的半修复形态也必须被拒绝');
  const partialCodes = problemCodes(partialCopy);
  assert.ok(partialCodes.includes('legacy-copy-command'), JSON.stringify(partialCopy.problems));
  assert.ok(partialCodes.includes('runner-temp-script-path'), JSON.stringify(partialCopy.problems));

  const legacyForm = withCopy.replace(
    /^([ \t]*)node[ \t]+(?:"(?:\.\/)?scripts\/check-public-channels\.mjs"|(?:\.\/)?scripts\/check-public-channels\.mjs)\b/m,
    '$1node "$RUNNER_TEMP/check-public-channels.mjs"',
  );
  assert.notEqual(legacyForm, withCopy, '旧形态构造失败：未找到直接执行仓库脚本的命令');
  assert.ok(legacyForm.includes('cp scripts/check-public-channels.mjs "$RUNNER_TEMP/check-public-channels.mjs"'));
  assert.ok(legacyForm.includes('node "$RUNNER_TEMP/check-public-channels.mjs"'));

  const legacy = validatePublicReleaseGateWorkflow(legacyForm);
  assert.equal(legacy.ok, false, '旧形态必须被拒绝');
  const codes = problemCodes(legacy);
  assert.ok(codes.includes('legacy-copy-command'), JSON.stringify(legacy.problems));
  assert.ok(codes.includes('runner-temp-script-path'), JSON.stringify(legacy.problems));
  assert.ok(codes.includes('non-direct-invocation'), JSON.stringify(legacy.problems));
  assert.ok(codes.includes('missing-direct-invocation'), JSON.stringify(legacy.problems));
});

test('PUB-10: workflow 校验不因等价排版变化误报，且拦截缺参/错参/未先 checkout 目标 tag', () => {
  // 等价新形态：调整步骤名、参数顺序、引号、env 顺序、注释、块标量与 YAML 表达式空白，仍应通过。
  const cosmeticNewForm = [
    'name: public-release-gate',
    'jobs:',
    '  verify-public-channels:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - name: Resolve release',
    '        id: resolve',
    '        run: |',
    '          set -euo pipefail',
    '          TAG="v${VER}"',
    '          git checkout --detach "refs/tags/${TAG}" # 先切到目标 tag',
    '      # 校验步骤允许注释与不同的排版',
    '      - name: Verify',
    '        run: |-',
    '          # 直接运行仓库相对脚本',
    '          node "./scripts/check-public-channels.mjs" --wait-market 0 --repo "$TARGET_REPO" --version "$TARGET_VERSION" --root "$GITHUB_WORKSPACE"',
    '        env:',
    '          TARGET_REPO: ${{github.repository}}',
    '          TARGET_VERSION: ${{ steps.resolve.outputs.version }}',
    '',
  ].join('\n');
  const cosmetic = validatePublicReleaseGateWorkflow(cosmeticNewForm);
  assert.deepEqual(cosmetic.problems, [], `等价排版不应误报：${JSON.stringify(cosmetic.problems, null, 2)}`);
  assert.equal(cosmetic.ok, true);

  const workflow = fs.readFileSync(PUBLIC_GATE_WORKFLOW_FILE, 'utf8');
  assert.equal(validatePublicReleaseGateWorkflow(workflow).ok, true);
  const invokePattern = /^([ \t]*)node[ \t]+(?:"?(?:\.\/)?scripts\/check-public-channels\.mjs"?)\b.*$/m;
  assert.match(workflow, invokePattern, '当前 workflow 应包含直接执行检查脚本的命令');

  // 缺任一关键参数都必须被拒绝。
  const argFragments = [
    '--root "$GITHUB_WORKSPACE"',
    '--version "$TARGET_VERSION"',
    '--repo "$TARGET_REPO"',
    '--wait-market 0',
  ];
  for (const fragment of argFragments) {
    const mutated = workflow.replace(invokePattern, (line, indent) => {
      const body = line.slice(indent.length).replace(fragment, '').replace(/[ \t]{2,}/g, ' ').trimEnd();
      return `${indent}${body}`;
    });
    assert.notEqual(mutated, workflow, `缺参负例未生效：${fragment}`);
    const result = validatePublicReleaseGateWorkflow(mutated);
    assert.equal(result.ok, false, `缺少 ${fragment} 必须被拒绝`);
    assert.ok(problemCodes(result).includes('missing-argument'), JSON.stringify(result.problems));
  }

  // 错参：--wait-market 0 改成 30 必须被拒绝。
  const wrongWait = workflow.replace('--wait-market 0', '--wait-market 30');
  assert.notEqual(wrongWait, workflow);
  const wrongWaitResult = validatePublicReleaseGateWorkflow(wrongWait);
  assert.equal(wrongWaitResult.ok, false);
  assert.ok(problemCodes(wrongWaitResult).includes('argument-value-mismatch'), JSON.stringify(wrongWaitResult.problems));

  // env 未接到 resolve 输出（写死常量）必须被拒绝。
  const brokenWiring = workflow.replace('${{ steps.resolve.outputs.version }}', '2.10.4');
  assert.notEqual(brokenWiring, workflow);
  const brokenWiringResult = validatePublicReleaseGateWorkflow(brokenWiring);
  assert.equal(brokenWiringResult.ok, false);
  assert.ok(problemCodes(brokenWiringResult).includes('env-wiring-mismatch'), JSON.stringify(brokenWiringResult.problems));

  // 顺序倒置：verify 步骤排在 resolve（checkout 目标 tag）之前必须被拒绝。
  const outOfOrder = [
    'name: public-release-gate',
    'jobs:',
    '  verify-public-channels:',
    '    steps:',
    '      - name: Verify public channels',
    '        env:',
    '          TARGET_VERSION: ${{ steps.resolve.outputs.version }}',
    '          TARGET_REPO: ${{ github.repository }}',
    '        run: |',
    '          node scripts/check-public-channels.mjs --root "$GITHUB_WORKSPACE" --version "$TARGET_VERSION" --repo "$TARGET_REPO" --wait-market 0',
    '      - name: Resolve target release version and checkout tag',
    '        id: resolve',
    '        run: |',
    '          set -euo pipefail',
    '          git checkout --detach "refs/tags/${TAG}"',
    '',
  ].join('\n');
  const orderResult = validatePublicReleaseGateWorkflow(outOfOrder);
  assert.equal(orderResult.ok, false);
  assert.ok(problemCodes(orderResult).includes('checkout-not-before-verify'), JSON.stringify(orderResult.problems));

  // 检出非目标 tag 的固定分支/引用必须被拒绝。
  const badCheckout = workflow.replace(/^([ \t]*)git checkout --detach .*$/m, '$1git checkout --detach "refs/heads/main"');
  assert.notEqual(badCheckout, workflow);
  const badCheckoutResult = validatePublicReleaseGateWorkflow(badCheckout);
  assert.equal(badCheckoutResult.ok, false);
  assert.ok(problemCodes(badCheckoutResult).includes('target-tag-checkout-invalid'), JSON.stringify(badCheckoutResult.problems));
});
