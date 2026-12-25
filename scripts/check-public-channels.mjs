#!/usr/bin/env node
// 公开发布三渠道闭环门禁（GitHub Tag/Release + npm Registry/Tarball/Pack + awesome-dsh-plugin 市场目录）。
// 用法：
//   node scripts/check-public-channels.mjs --version 2.10.2 \
//     [--package @wfcj/dsh-job-board] [--repo shaot92-del/dsh-job-board] \
//     [--wait-market 0] [--json] [--root <dir>]
//
// 退出码：三项全 PASS 时 exit 0；任一项 FAIL（含超时/缺字段/HTTP 非 2xx/网络异常）一律 exit 1（fail-closed）。
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractTarGz } from '../lib/worker/tar.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(HERE, '..');
export const DEFAULT_PACKAGE = '@wfcj/dsh-job-board';
export const DEFAULT_REPO = 'shaot92-del/dsh-job-board';
export const DEFAULT_GITHUB_API_BASE = 'https://api.github.com';
export const DEFAULT_NPM_REGISTRY_BASE = 'https://registry.npmjs.org';
export const DEFAULT_MARKET_CATALOG_URL = 'https://awesome-dsh-plugin.com/plugins.json';
export const DEFAULT_TIMEOUT_MS = 15000;
// 公开插件目录会随收录增长超过 16 MiB；提高到 64 MiB 给目录增长留余量，仍保持有界内存保护。
export const MAX_JSON_BODY_BYTES = 64 * 1024 * 1024;
export const MAX_TEXT_BODY_BYTES = 8 * 1024 * 1024;
export const MAX_TARBALL_BYTES = 64 * 1024 * 1024;
export const MARKET_REFRESH_HINT =
  'awesome-dsh-plugin 需 nightly 或 workflow_dispatch(target_repo) 刷新（cron 02:23 UTC）';

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA40_RE = /^[0-9a-f]{40}$/i;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

function assertAllowedChannelUrl(rawUrl, { allowLoopbackHttp = false } = {}) {
  const u = new URL(String(rawUrl || ''));
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && allowLoopbackHttp && isLoopbackHost(u.hostname)) return u;
  throw new Error(`不允许的协议或主机：${u.protocol}//${u.host}（仅允许 https:，测试注入可放行回环 http:）`);
}

/**
 * 脱敏错误消息，避免任何 token / cookie / 授权头意外落入日志。
 */
export function sanitizeMessage(input, extraSecrets = []) {
  let text = String(input ?? '');
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.length >= 6) {
      text = text.split(secret).join('<redacted>');
    }
  }
  text = text
    .replace(/(Authorization\s*:\s*(?:Bearer|Basic|token)\s+)[^\s,;'"`]+/gi, '$1<redacted>')
    .replace(/\b(Bearer|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 <redacted>')
    .replace(/(Cookie\s*:\s*)[^\r\n]+/gi, '$1<redacted>')
    .replace(/(Set-Cookie\s*:\s*)[^\r\n]+/gi, '$1<redacted>')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{10,}\b/g, '<redacted>')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{10,}\b/g, '<redacted>')
    .replace(/\bnpm_[A-Za-z0-9]{10,}\b/g, '<redacted>')
    .replace(/([?&](?:token|access_token|auth|key|secret)=)[^&\s]+/gi, '$1<redacted>');
  return text;
}

export function parseArgs(argv) {
  const out = {
    version: '',
    pkg: DEFAULT_PACKAGE,
    repo: DEFAULT_REPO,
    waitMarket: 0,
    json: false,
    root: DEFAULT_ROOT,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--version' && i + 1 < argv.length) {
      out.version = String(argv[++i] || '').trim().replace(/^v(?=\d)/i, '');
    } else if (a === '--package' && i + 1 < argv.length) {
      out.pkg = String(argv[++i] || '').trim();
    } else if (a === '--repo' && i + 1 < argv.length) {
      out.repo = String(argv[++i] || '').trim();
    } else if (a === '--wait-market' && i + 1 < argv.length) {
      const raw = String(argv[++i] || '').trim();
      const num = Number(raw);
      if (!raw || !Number.isFinite(num) || num < 0) {
        throw new Error(`--wait-market 必须为非负数字，实际：${raw}`);
      }
      out.waitMarket = num;
    } else if (a === '--root' && i + 1 < argv.length) {
      out.root = path.resolve(argv[++i]);
    } else if (a === '--json') {
      out.json = true;
    } else if (a === '-h' || a === '--help') {
      out.help = true;
    } else {
      throw new Error(`未知参数或缺少参数值：${a}`);
    }
  }
  return out;
}

function defaultGit(args, root) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024,
    timeout: 30000,
  }).trim();
}

function defaultNpmPack(root) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-public-gate-pack-'));
  try {
    const args = ['pack', '--ignore-scripts', '--json', '--pack-destination', tmpDir];
    let raw;
    if (process.platform === 'win32') {
      const comspec = process.env.ComSpec || 'cmd.exe';
      raw = execFileSync(comspec, ['/d', '/c', 'npm.cmd', ...args], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 32 * 1024 * 1024,
        timeout: 60000,
      });
    } else {
      raw = execFileSync('npm', args, {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 32 * 1024 * 1024,
        timeout: 60000,
      });
    }
    const parsed = JSON.parse(raw);
    const entry = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!entry || typeof entry !== 'object') {
      throw new Error('npm pack --json 返回空数组');
    }
    const filename = typeof entry.filename === 'string' ? entry.filename : '';
    let tarballBuffer = null;
    if (filename) {
      const tgzPath = path.join(tmpDir, path.basename(filename));
      if (fs.existsSync(tgzPath)) {
        tarballBuffer = fs.readFileSync(tgzPath);
      }
    }
    return {
      shasum: typeof entry.shasum === 'string' ? entry.shasum : '',
      integrity: typeof entry.integrity === 'string' ? entry.integrity : '',
      filename,
      ...(tarballBuffer ? { tarballBuffer } : {}),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function readStreamCapped(res, maxBytes) {
  const declared = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    try { if (res.body && typeof res.body.cancel === 'function') await Promise.resolve(res.body.cancel()).catch(() => {}); } catch {}
    throw new Error(`response too large (${declared} > ${maxBytes} bytes)`);
  }
  const body = res && res.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        total += buf.length;
        if (total > maxBytes) throw new Error(`response too large (${total} > ${maxBytes} bytes)`);
        chunks.push(buf);
      }
    } finally {
      try { await reader.cancel(); } catch {}
    }
    return Buffer.concat(chunks);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error(`response too large (${buf.length} > ${maxBytes} bytes)`);
  return buf;
}

function readBodyWithSignal(res, readAs, signal, maxBytes) {
  const readPromise = (async () => {
    const limit = maxBytes || (readAs === 'buffer' ? MAX_TARBALL_BYTES : readAs === 'json' ? MAX_JSON_BODY_BYTES : MAX_TEXT_BODY_BYTES);
    if (readAs === 'json') {
      const buf = await readStreamCapped(res, limit);
      const text = buf.toString('utf8');
      try {
        return JSON.parse(text);
      } catch (err) {
        const parseErr = new Error(`invalid JSON: ${(err && err.message) || err}`);
        parseErr.code = 'INVALID_JSON';
        throw parseErr;
      }
    }
    if (readAs === 'buffer') {
      return await readStreamCapped(res, limit);
    }
    if (readAs === 'text') {
      const buf = await readStreamCapped(res, limit);
      return buf.toString('utf8');
    }
    return null;
  })();

  // 若底层 fetch 实现忽略 signal（如部分 mock），也在 abort 时主动 cancel 流并 reject，避免挂起/泄漏
  let onAbort = null;
  const abortPromise = new Promise((_, reject) => {
    onAbort = () => {
      try {
        if (res && res.body && typeof res.body.cancel === 'function') {
          Promise.resolve(res.body.cancel()).catch(() => {});
        }
      } catch {}
      reject(signal.reason || new Error('request aborted'));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });

  // 防止 readPromise 在 abort 后延迟 reject 产生 unhandledRejection
  readPromise.catch(() => {});
  return Promise.race([readPromise, abortPromise]).finally(() => {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  });
}

async function fetchBodyWithTimeout(fetchImpl, url, opts = {}, { timeoutMs = DEFAULT_TIMEOUT_MS, readAs = 'text', maxBytes = 0 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`request timeout after ${timeoutMs}ms`));
  }, timeoutMs);
  try {
    const res = await fetchImpl(url, {
      ...opts,
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok || readAs === 'none') {
      try {
        if (res && res.body && typeof res.body.cancel === 'function') {
          await Promise.resolve(res.body.cancel()).catch(() => {});
        }
      } catch {}
      return { ok: Boolean(res.ok), status: res.status, body: null };
    }
    const body = await readBodyWithSignal(res, readAs, controller.signal, maxBytes);
    return { ok: true, status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

async function digestTarballEntries(tgzBuf) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pub-cmp-'));
  try {
    const res = await extractTarGz(tgzBuf, tmpDir);
    const map = new Map();
    for (const rel of (res.files || []).slice().sort()) {
      const norm = rel.replace(/\\/g, '/');
      const full = path.join(tmpDir, ...norm.split('/'));
      const data = fs.readFileSync(full);
      map.set(norm, crypto.createHash('sha256').update(data).digest('hex'));
    }
    return map;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function tarballsContentMatch(regBuf, localBuf) {
  const a = await digestTarballEntries(regBuf);
  const b = await digestTarballEntries(localBuf);
  if (a.size !== b.size) return { ok: false, detail: `entry count ${b.size} != ${a.size}` };
  for (const [k, sha] of a.entries()) {
    if (!b.has(k)) return { ok: false, detail: `missing file ${k}` };
    if (b.get(k) !== sha) return { ok: false, detail: `sha256 mismatch for ${k}` };
  }
  return { ok: true, detail: `${a.size} files matched` };
}

function appendCacheBuster(rawUrl, stamp) {
  const u = new URL(rawUrl);
  u.searchParams.set('_cb', String(stamp));
  return u.toString();
}

function parseRemoteTagCommit(lsRemoteOut, tagName) {
  const lines = String(lsRemoteOut || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let direct = '';
  let peeled = '';
  for (const line of lines) {
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const [sha, ref] = parts;
    if (ref === `refs/tags/${tagName}^{}`) peeled = sha;
    else if (ref === `refs/tags/${tagName}`) direct = sha;
  }
  return peeled || direct || '';
}

function makeResult(channel, ok, reason, actual, expected, detail = '') {
  return {
    channel,
    ok: Boolean(ok),
    status: ok ? 'PASS' : 'FAIL',
    reason,
    actual: String(actual ?? ''),
    expected: String(expected ?? ''),
    ...(detail ? { detail: String(detail) } : {}),
  };
}

/**
 * 1) GitHub 渠道校验：
 *    - 远端 tag v<ver> 解析后的 commit === 本地 HEAD
 *    - git show v<ver>:package.json 的 version === ver
 *    - GitHub Release API 200 且 draft=false、prerelease=false、tag_name 匹配、published_at 非空
 */
export async function checkGitHub(
  { version, repo = DEFAULT_REPO, root = DEFAULT_ROOT, localHead = '' },
  deps = {},
) {
  const git = deps.git || defaultGit;
  const fetchImpl = deps.fetch || globalThis.fetch;
  const allowLoopbackHttp = Boolean(deps.githubApiBase);
  const apiBase = (deps.githubApiBase || DEFAULT_GITHUB_API_BASE).replace(/\/+$/, '');
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = deps.env || process.env;
  const token = typeof env.GITHUB_TOKEN === 'string' && env.GITHUB_TOKEN.trim() ? env.GITHUB_TOKEN.trim() : '';
  const secrets = token ? [token] : [];
  const tagName = `v${version}`;
  if (!REPO_RE.test(repo)) {
    return makeResult('github', false, 'github-tag-mismatch', `repo=${repo}`, 'owner/name');
  }
  try {
    assertAllowedChannelUrl(apiBase, { allowLoopbackHttp });
  } catch (err) {
    return makeResult('github', false, 'network-error', `apiBase=${apiBase}`, 'https GitHub API URL', sanitizeMessage((err && err.message) || err, secrets));
  }

  let headSha = localHead;
  if (!headSha) {
    try {
      headSha = git(['rev-parse', 'HEAD'], root);
    } catch (err) {
      return makeResult(
        'github',
        false,
        'github-tag-mismatch',
        'HEAD=<error>',
        `tag=${tagName}`,
        sanitizeMessage((err && err.message) || err, secrets),
      );
    }
  }
  if (!SHA40_RE.test(headSha)) {
    return makeResult('github', false, 'github-tag-mismatch', `HEAD=${headSha || '<empty>'}`, '40-char commit sha');
  }

  let remoteOut;
  try {
    remoteOut = git(['ls-remote', '--tags', 'origin', `refs/tags/${tagName}`, `refs/tags/${tagName}^{}`], root);
  } catch (err) {
    return makeResult(
      'github',
      false,
      'network-error',
      'git ls-remote failed',
      `remote tag ${tagName}`,
      sanitizeMessage((err && err.message) || err, secrets),
    );
  }

  const remoteCommit = parseRemoteTagCommit(remoteOut, tagName);
  if (!remoteCommit || remoteCommit.toLowerCase() !== headSha.toLowerCase()) {
    return makeResult(
      'github',
      false,
      'github-tag-mismatch',
      `remoteTag=${remoteCommit || '<missing>'}`,
      `HEAD=${headSha}`,
    );
  }

  let tagPkgRaw;
  try {
    tagPkgRaw = git(['show', `${tagName}:package.json`], root);
  } catch (err) {
    return makeResult(
      'github',
      false,
      'github-tag-mismatch',
      `${tagName}:package.json=<unreadable>`,
      `version=${version}`,
      sanitizeMessage((err && err.message) || err, secrets),
    );
  }

  let tagPkg;
  try {
    tagPkg = JSON.parse(tagPkgRaw);
  } catch {
    return makeResult('github', false, 'github-tag-mismatch', `${tagName}:package.json=<invalid-json>`, `version=${version}`);
  }
  const tagPkgVer = tagPkg && typeof tagPkg.version === 'string' ? tagPkg.version : '<missing>';
  if (tagPkgVer !== version) {
    return makeResult('github', false, 'github-tag-mismatch', `${tagName}:package.json.version=${tagPkgVer}`, `version=${version}`);
  }

  const releaseUrl = `${apiBase}/repos/${repo}/releases/tags/${encodeURIComponent(tagName)}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'dsh-job-board-public-gate',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let fetched;
  try {
    fetched = await fetchBodyWithTimeout(fetchImpl, releaseUrl, { method: 'GET', headers }, { timeoutMs, readAs: 'json' });
  } catch (err) {
    const isBadJson = err && err.code === 'INVALID_JSON';
    return makeResult(
      'github',
      false,
      'network-error',
      isBadJson ? 'invalid JSON' : 'fetch error',
      isBadJson ? `release JSON for ${tagName}` : `HTTP 200 ${releaseUrl}`,
      sanitizeMessage((err && err.message) || err, secrets),
    );
  }

  if (fetched.status === 404) {
    return makeResult('github', false, 'github-release-missing', 'HTTP 404', `HTTP 200 release ${tagName}`);
  }
  if (!fetched.ok) {
    return makeResult('github', false, 'network-error', `HTTP ${fetched.status}`, `HTTP 200 release ${tagName}`);
  }
  const rel = fetched.body;

  if (!rel || typeof rel !== 'object' || Array.isArray(rel)) {
    return makeResult('github', false, 'github-release-missing', 'release=<non-object>', `release ${tagName}`);
  }

  const draft = rel.draft;
  const prerelease = rel.prerelease;
  const relTag = typeof rel.tag_name === 'string' ? rel.tag_name : '';
  const publishedAt = typeof rel.published_at === 'string' ? rel.published_at.trim() : '';

  if (draft !== false || prerelease !== false || relTag !== tagName || !publishedAt) {
    return makeResult(
      'github',
      false,
      'github-release-missing',
      `draft=${String(draft)},prerelease=${String(prerelease)},tag_name=${relTag || '<missing>'},published_at=${publishedAt || '<empty>'}`,
      `draft=false,prerelease=false,tag_name=${tagName},published_at=<non-empty>`,
    );
  }

  return makeResult(
    'github',
    true,
    'ok',
    `tag=${tagName}@${remoteCommit.slice(0, 12)},published_at=${publishedAt}`,
    `HEAD=${headSha.slice(0, 12)},version=${version}`,
  );
}

/**
 * 2) npm 渠道校验：
 *    - dist-tags.latest === ver
 *    - versions[ver].dist 具备 integrity / shasum / tarball
 *    - 若 manifest 含 gitHead，则必须等于 HEAD
 *    - 下载 tarball 校验 sha512 integrity 与 sha1 shasum
 *    - 本地 npm pack --ignore-scripts --json 得到的 shasum/integrity 与之完全一致
 */
export async function checkNpm(
  { version, pkg = DEFAULT_PACKAGE, root = DEFAULT_ROOT, localHead = '' },
  deps = {},
) {
  const fetchImpl = deps.fetch || globalThis.fetch;
  const git = deps.git || defaultGit;
  const npmPack = deps.npmPack || defaultNpmPack;
  const allowLoopbackHttp = Boolean(deps.npmRegistryBase);
  const registryBase = (deps.npmRegistryBase || DEFAULT_NPM_REGISTRY_BASE).replace(/\/+$/, '');
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  try {
    assertAllowedChannelUrl(registryBase, { allowLoopbackHttp });
  } catch (err) {
    return makeResult('npm', false, 'network-error', `registryBase=${registryBase}`, 'https npm registry URL', sanitizeMessage((err && err.message) || err));
  }

  const metaUrl = `${registryBase}/${encodeURIComponent(pkg)}`;
  let fetched;
  try {
    fetched = await fetchBodyWithTimeout(
      fetchImpl,
      metaUrl,
      { method: 'GET', headers: { Accept: 'application/json', 'User-Agent': 'dsh-job-board-public-gate' } },
      { timeoutMs, readAs: 'json' },
    );
  } catch (err) {
    const isBadJson = err && err.code === 'INVALID_JSON';
    return makeResult(
      'npm',
      false,
      'network-error',
      isBadJson ? 'invalid JSON' : 'fetch error',
      isBadJson ? `registry manifest for ${pkg}` : `HTTP 200 ${metaUrl}`,
      sanitizeMessage((err && err.message) || err),
    );
  }

  if (!fetched.ok) {
    return makeResult('npm', false, 'network-error', `HTTP ${fetched.status}`, `HTTP 200 ${pkg}`);
  }
  const data = fetched.body;

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return makeResult('npm', false, 'npm-latest-mismatch', 'manifest=<non-object>', `latest=${version}`);
  }

  const distTags = data['dist-tags'];
  const latest = distTags && typeof distTags.latest === 'string' ? distTags.latest : '';
  if (latest !== version) {
    return makeResult('npm', false, 'npm-latest-mismatch', `dist-tags.latest=${latest || '<missing>'}`, `latest=${version}`);
  }

  const versions = data.versions;
  const verObj = versions && typeof versions === 'object' ? versions[version] : null;
  if (!verObj || typeof verObj !== 'object') {
    return makeResult('npm', false, 'npm-latest-mismatch', `versions[${version}]=<missing>`, `versions[${version}] present`);
  }

  const dist = verObj.dist;
  const regIntegrity = dist && typeof dist.integrity === 'string' ? dist.integrity.trim() : '';
  const regShasum = dist && typeof dist.shasum === 'string' ? dist.shasum.trim() : '';
  const tarballUrl = dist && typeof dist.tarball === 'string' ? dist.tarball.trim() : '';

  if (!regIntegrity || !regShasum || !tarballUrl) {
    const missing = [
      !regIntegrity ? 'integrity' : '',
      !regShasum ? 'shasum' : '',
      !tarballUrl ? 'tarball' : '',
    ].filter(Boolean);
    return makeResult(
      'npm',
      false,
      'npm-integrity-mismatch',
      `dist missing: ${missing.join(',')}`,
      'dist.{integrity,shasum,tarball}',
    );
  }

  let parsedTarballUrl;
  try {
    parsedTarballUrl = assertAllowedChannelUrl(tarballUrl, { allowLoopbackHttp });
  } catch (err) {
    return makeResult(
      'npm',
      false,
      'npm-integrity-mismatch',
      `tarball=${tarballUrl}`,
      'valid https tarball URL',
      sanitizeMessage((err && err.message) || err),
    );
  }

  if (typeof verObj.gitHead === 'string' && verObj.gitHead.trim()) {
    let headSha = localHead;
    if (!headSha) {
      try {
        headSha = git(['rev-parse', 'HEAD'], root);
      } catch {
        headSha = '';
      }
    }
    if (!headSha || verObj.gitHead.trim().toLowerCase() !== headSha.toLowerCase()) {
      return makeResult(
        'npm',
        false,
        'npm-integrity-mismatch',
        `gitHead=${verObj.gitHead.trim()}`,
        `HEAD=${headSha || '<unavailable>'}`,
      );
    }
  }

  let tarFetched;
  try {
    tarFetched = await fetchBodyWithTimeout(
      fetchImpl,
      parsedTarballUrl.toString(),
      { method: 'GET', headers: { 'User-Agent': 'dsh-job-board-public-gate' } },
      { timeoutMs, readAs: 'buffer' },
    );
  } catch (err) {
    return makeResult(
      'npm',
      false,
      'network-error',
      'tarball fetch error',
      `HTTP 200 ${tarballUrl}`,
      sanitizeMessage((err && err.message) || err),
    );
  }

  if (!tarFetched.ok) {
    return makeResult('npm', false, 'network-error', `tarball HTTP ${tarFetched.status}`, 'HTTP 200');
  }
  const tarBuf = tarFetched.body;

  const actualShasum = crypto.createHash('sha1').update(tarBuf).digest('hex');
  const actualIntegrity = `sha512-${crypto.createHash('sha512').update(tarBuf).digest('base64')}`;
  if (actualShasum !== regShasum || actualIntegrity !== regIntegrity) {
    return makeResult(
      'npm',
      false,
      'npm-integrity-mismatch',
      `shasum=${actualShasum},integrity=${actualIntegrity}`,
      `shasum=${regShasum},integrity=${regIntegrity}`,
    );
  }

  let packed;
  try {
    packed = npmPack(root);
  } catch (err) {
    return makeResult(
      'npm',
      false,
      'npm-pack-mismatch',
      'local npm pack failed',
      `shasum=${regShasum}`,
      sanitizeMessage((err && err.message) || err),
    );
  }

  const packShasum = packed && typeof packed.shasum === 'string' ? packed.shasum.trim() : '';
  const packIntegrity = packed && typeof packed.integrity === 'string' ? packed.integrity.trim() : '';
  if (!packShasum || !packIntegrity || packShasum !== regShasum || packIntegrity !== regIntegrity) {
    if (packed && Buffer.isBuffer(packed.tarballBuffer)) {
      try {
        const cmp = await tarballsContentMatch(tarBuf, packed.tarballBuffer);
        if (cmp.ok) {
          return makeResult(
            'npm',
            true,
            'ok',
            `latest=${latest},shasum=${actualShasum.slice(0, 12)},tarball=${tarBuf.length}B`,
            `version=${version},pack=content-matched`,
            `cross-platform tgz hash differed; ${cmp.detail}`,
          );
        }
        return makeResult(
          'npm',
          false,
          'npm-pack-mismatch',
          `localPack(shasum=${packShasum || '<missing>'},content=${cmp.detail})`,
          `registry(shasum=${regShasum},integrity=${regIntegrity})`,
        );
      } catch (err) {
        return makeResult(
          'npm',
          false,
          'npm-pack-mismatch',
          `localPack(unpack-error)`,
          `registry(shasum=${regShasum},integrity=${regIntegrity})`,
          sanitizeMessage((err && err.message) || err),
        );
      }
    }
    return makeResult(
      'npm',
      false,
      'npm-pack-mismatch',
      `localPack(shasum=${packShasum || '<missing>'},integrity=${packIntegrity || '<missing>'})`,
      `registry(shasum=${regShasum},integrity=${regIntegrity})`,
    );
  }

  return makeResult(
    'npm',
    true,
    'ok',
    `latest=${latest},shasum=${actualShasum.slice(0, 12)},tarball=${tarBuf.length}B`,
    `version=${version},pack=matched`,
  );
}

async function defaultSleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 3) 插件市场目录校验（awesome-dsh-plugin）：
 *    - GET plugins.json（带 cache-buster）匹配 npm === pkg 且 version === ver
 *    - 若条目含 page URL，则校验页面 HTTP 200 且正文包含版本号
 *    - waitMarket > 0 时对 stale 做有界退避轮询，超时仍不符则 FAIL market-catalog-stale
 */
export async function checkMarket(
  { version, pkg = DEFAULT_PACKAGE, waitMarket = 0 },
  deps = {},
) {
  const fetchImpl = deps.fetch || globalThis.fetch;
  const allowLoopbackHttp = Boolean(deps.marketCatalogUrl);
  const catalogUrl = deps.marketCatalogUrl || DEFAULT_MARKET_CATALOG_URL;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = deps.now || (() => Date.now());
  const sleep = deps.sleep || defaultSleep;

  try {
    assertAllowedChannelUrl(catalogUrl, { allowLoopbackHttp });
  } catch (err) {
    return makeResult('market', false, 'network-error', `catalogUrl=${catalogUrl}`, 'https catalog URL', sanitizeMessage((err && err.message) || err));
  }

  const waitMs = Math.max(0, Number(waitMarket || 0) * 1000);
  const deadline = now() + waitMs;
  let attempt = 0;
  let lastFail = null;

  while (true) {
    attempt += 1;
    const reqUrl = appendCacheBuster(catalogUrl, `${now()}-${attempt}`);
    let catFetched;
    try {
      catFetched = await fetchBodyWithTimeout(
        fetchImpl,
        reqUrl,
        { method: 'GET', headers: { Accept: 'application/json', 'User-Agent': 'dsh-job-board-public-gate' } },
        { timeoutMs, readAs: 'json' },
      );
    } catch (err) {
      if (err && err.code === 'INVALID_JSON') {
        return makeResult(
          'market',
          false,
          'network-error',
          'invalid JSON',
          'plugins.json array/object',
          sanitizeMessage((err && err.message) || err),
        );
      }
      lastFail = makeResult(
        'market',
        false,
        'network-error',
        'fetch error',
        `HTTP 200 ${catalogUrl}`,
        sanitizeMessage((err && err.message) || err),
      );
      if (now() >= deadline) return lastFail;
      const delay = Math.min(Math.max(0, deadline - now()), Math.min(30000, 2000 * 2 ** (attempt - 1)));
      if (delay > 0) await sleep(delay);
      continue;
    }

    if (!catFetched.ok) {
      lastFail = makeResult('market', false, 'network-error', `HTTP ${catFetched.status}`, `HTTP 200 ${catalogUrl}`);
      if (now() >= deadline) return lastFail;
      const delay = Math.min(Math.max(0, deadline - now()), Math.min(30000, 2000 * 2 ** (attempt - 1)));
      if (delay > 0) await sleep(delay);
      continue;
    }
    const data = catFetched.body;

    const list = Array.isArray(data)
      ? data
      : data && typeof data === 'object' && Array.isArray(data.plugins)
        ? data.plugins
        : null;
    if (!list) {
      return makeResult('market', false, 'network-error', 'plugins=<missing>', 'plugins array');
    }

    const entry = list.find((item) => item && typeof item === 'object' && item.npm === pkg);
    if (!entry) {
      lastFail = makeResult(
        'market',
        false,
        'market-catalog-stale',
        `entry=${pkg}:<not-found>`,
        `version=${version}`,
        MARKET_REFRESH_HINT,
      );
    } else {
      const catalogVer = typeof entry.version === 'string' ? entry.version.trim() : '';
      if (catalogVer !== version) {
        lastFail = makeResult(
          'market',
          false,
          'market-catalog-stale',
          `catalog.version=${catalogVer || '<missing>'}`,
          `version=${version}`,
          MARKET_REFRESH_HINT,
        );
      } else {
        const pageUrl = typeof entry.page === 'string' ? entry.page.trim() : '';
        if (pageUrl && /^https?:\/\//i.test(pageUrl)) {
          let pageFetched;
          try {
            pageFetched = await fetchBodyWithTimeout(
              fetchImpl,
              appendCacheBuster(pageUrl, `${now()}-${attempt}`),
              { method: 'GET', headers: { Accept: 'text/html,*/*', 'User-Agent': 'dsh-job-board-public-gate' } },
              { timeoutMs, readAs: 'text' },
            );
          } catch (err) {
            lastFail = makeResult(
              'market',
              false,
              'network-error',
              'page fetch error',
              `HTTP 200 ${pageUrl}`,
              sanitizeMessage((err && err.message) || err),
            );
            if (now() >= deadline) return lastFail;
            const delay = Math.min(Math.max(0, deadline - now()), Math.min(30000, 2000 * 2 ** (attempt - 1)));
            if (delay > 0) await sleep(delay);
            continue;
          }
          if (!pageFetched.ok) {
            lastFail = makeResult(
              'market',
              false,
              'market-catalog-stale',
              `page HTTP ${pageFetched.status}`,
              `HTTP 200 containing ${version}`,
              MARKET_REFRESH_HINT,
            );
          } else {
            const pageText = pageFetched.body;
            if (!pageText.includes(version)) {
              lastFail = makeResult(
                'market',
                false,
                'market-catalog-stale',
                `page missing version ${version}`,
                `page containing ${version}`,
                MARKET_REFRESH_HINT,
              );
            } else {
              return makeResult(
                'market',
                true,
                'ok',
                `catalog.version=${catalogVer},page=200`,
                `version=${version}`,
              );
            }
          }
        } else {
          return makeResult('market', true, 'ok', `catalog.version=${catalogVer}`, `version=${version}`);
        }
      }
    }

    if (now() >= deadline) {
      return lastFail;
    }
    const remaining = Math.max(0, deadline - now());
    const backoff = Math.min(30000, 2000 * 2 ** (attempt - 1));
    const delay = Math.min(remaining, backoff);
    if (delay > 0) {
      await sleep(delay);
    }
  }
}

export async function runPublicChannelChecks(opts, deps = {}) {
  const version = String((opts && opts.version) || '').trim().replace(/^v(?=\d)/i, '');
  if (!version || !SEMVER_RE.test(version)) {
    throw new Error(`必须通过 --version 指定合法 semver 版本号，实际：${JSON.stringify(opts && opts.version)}`);
  }
  const pkg = String((opts && opts.pkg) || DEFAULT_PACKAGE).trim();
  const repo = String((opts && opts.repo) || DEFAULT_REPO).trim();
  if (!REPO_RE.test(repo)) {
    throw new Error(`必须通过 --repo 指定合法 owner/repo，实际：${JSON.stringify(opts && opts.repo)}`);
  }
  const root = (opts && opts.root) || DEFAULT_ROOT;
  const waitMarket = Number((opts && opts.waitMarket) || 0);

  const git = deps.git || defaultGit;
  let localHead = '';
  try {
    localHead = git(['rev-parse', 'HEAD'], root);
  } catch {
    localHead = '';
  }

  const github = await checkGitHub({ version, repo, root, localHead }, deps);
  const npm = await checkNpm({ version, pkg, root, localHead }, deps);
  const market = await checkMarket({ version, pkg, waitMarket }, deps);
  const checks = [github, npm, market];

  const ok = checks.every((c) => c.ok);
  return {
    ok,
    version,
    package: pkg,
    repo,
    checks,
  };
}

export function formatReport(report, { json = false } = {}) {
  if (json) {
    return `${JSON.stringify(report, null, 2)}\n`;
  }
  const lines = [];
  for (const c of report.checks) {
    const detail = c.detail ? ` (${c.detail})` : '';
    lines.push(`${c.status} [${c.channel}] ${c.reason} actual=${c.actual} expected=${c.expected}${detail}`);
  }
  lines.push(
    report.ok
      ? `SUMMARY PASS version=${report.version} (${report.checks.length}/${report.checks.length} channels verified)`
      : `SUMMARY FAIL version=${report.version} (${report.checks.filter((c) => c.ok).length}/${report.checks.length} passed)`,
  );
  return `${lines.join('\n')}\n`;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`FAIL [cli] invalid-args ${sanitizeMessage((err && err.message) || err)}\n`);
    return 1;
  }
  if (args.help) {
    process.stdout.write(
      '用法: node scripts/check-public-channels.mjs --version <ver> [--package @wfcj/dsh-job-board] [--repo shaot92-del/dsh-job-board] [--wait-market 0] [--json] [--root <dir>]\n',
    );
    return 0;
  }
  if (!args.version) {
    process.stderr.write('FAIL [cli] invalid-args 缺少 --version 参数（例：--version 2.10.2）\n');
    return 1;
  }
  let report;
  try {
    report = await runPublicChannelChecks(args);
  } catch (err) {
    process.stderr.write(`FAIL [cli] invalid-args ${sanitizeMessage((err && err.message) || err)}\n`);
    return 1;
  }
  process.stdout.write(formatReport(report, { json: args.json }));
  return report.ok ? 0 : 1;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().then((code) => {
    process.exitCode = code;
  });
}
