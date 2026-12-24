/**
 * 安装清单（install-manifest.json）—— 用来识别「装了一半」的混合树。
 *
 * 背景（2026-11-21 worker-1 起不来事故）：升级脚本是把新包 robocopy 覆盖到**正在运行的**安装目录上，
 * 既不原子也不校验。一旦有文件没覆盖成功（占用/杀软/中断），就会留下
 * 「新 lib/index.js + 旧 lib/dispatch-filter.js」这种混合树；ESM 在链接阶段就会抛
 * `SyntaxError: The requested module './dispatch-filter.js' does not provide an export named ...`，
 * 表现是 DSH 起不来，但看不出是安装问题。
 *
 * 清单由安装脚本写：{ version, generatedAt, files: [{ path, bytes, sha256 }] }。
 * 运行时只做一次开销可控的校验（默认只比对版本 + 文件数 + 关键文件 sha256），
 * 发现问题只告警不阻断 —— 插件不该因为安装异常而把整个宿主拖住。
 */

import crypto from 'node:crypto';

export const MANIFEST_NAME = 'install-manifest.json';

/** 校验时默认抽样的关键文件：跨文件导入关系最强、最容易被半覆盖毁掉的那几个。 */
export const CRITICAL_FILES = ['lib/index.js', 'lib/dispatch-filter.js', 'lib/client.js', 'lib/worker/version.js'];

export function buildManifest({ version, files, now = () => new Date().toISOString() }) {
  const list = (Array.isArray(files) ? files : [])
    .map((f) => ({
      path: String(f.path || '').replace(/\\/g, '/'),
      bytes: Number(f.bytes) || 0,
      sha256: String(f.sha256 || '').toLowerCase(),
    }))
    .filter((f) => f.path)
    .sort((a, b) => a.path.localeCompare(b.path));
  return { version: String(version || ''), generatedAt: now(), files: list };
}

/**
 * 从安装目录直接生成清单（远程升级换包后调用）。
 *
 * 远程 upgrade 是「解包 → rename 到 pkgDir」，不经过安装脚本，因此必须自己生成清单；
 * 否则下一次重启找不到 restart-dsh-once.ps1 的 sha256，只能 fail-closed（外审 R-03 P1）。
 */
export function buildManifestFromDir({ dir, fsImpl, version, skip = [] } = {}) {
  const base = String(dir || '').replace(/[\\/]+$/, '');
  if (!base || !fsImpl) return null;
  const skipSet = new Set([MANIFEST_NAME, ...skip]);
  const skipDir = /(^|[\\/])(node_modules|\.git|logs|coverage|__pycache__)([\\/]|$)|(^|[\\/])docs[\\/](audit-[^\\/]+|architecture|version-library|review)([\\/]|$)/;
  const out = [];
  const walk = (absDir, relDir) => {
    let names;
    try {
      names = fsImpl.readdirSync(absDir);
    } catch {
      return;
    }
    for (const name of names.slice().sort()) {
      const abs = `${absDir}/${name}`;
      const rel = relDir ? `${relDir}/${name}` : name;
      if (skipSet.has(rel) || skipDir.test(rel)) continue;
      let st;
      try {
        st = typeof fsImpl.lstatSync === 'function' ? fsImpl.lstatSync(abs) : fsImpl.statSync(abs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink && st.isSymbolicLink()) continue;
      if (st.isDirectory && st.isDirectory()) {
        walk(abs, rel);
        continue;
      }
      if (st.isFile && !st.isFile()) continue;
      if (/\.(log|bak|tmp|pyc)$/i.test(name) || /\.local\.json$/i.test(name) || /^(_runtime\.log|AUDIT_REPORT_|full-audit-report_)/i.test(name)) continue;
      try {
        const buf = fsImpl.readFileSync(abs);
        out.push({
          path: rel.replace(/\\/g, '/'),
          bytes: buf.length,
          sha256: crypto.createHash('sha256').update(buf).digest('hex'),
        });
      } catch {
        /* ignore */
      }
    }
  };
  walk(base, '');
  let v = String(version || '');
  if (!v) {
    try {
      v = String(JSON.parse(fsImpl.readFileSync(`${base}/package.json`, 'utf8')).version || '');
    } catch {
      /* ignore */
    }
  }
  return buildManifest({ version: v, files: out });
}

/**
 * 启动时自愈：清单缺失或版本与 package.json 不一致时重新生成。
 *
 * 远程升级是「解包 → rename」，不经过安装脚本，清单会随旧目录一起被换掉；
 * 而 restart 的可信校验又依赖清单（外审 R-03）。在插件启动时补一次，
 * 下一次重启就能走可信 restarter，且混合树仍会被 verifyInstall 发现。
 */
export function ensureManifest({ dir, fsImpl, version, log } = {}) {
  const base = String(dir || '').replace(/[\\/]+$/, '');
  if (!base || !fsImpl) return { ok: false, reason: 'no-dir' };
  let pkgVersion = String(version || '');
  try {
    if (!pkgVersion) {
      pkgVersion = String(JSON.parse(fsImpl.readFileSync(`${base}/package.json`, 'utf8')).version || '');
    }
  } catch {
    return { ok: false, reason: 'no-package-json' };
  }
  const manifestPath = `${base}/${MANIFEST_NAME}`;
  let exists = false;
  try {
    exists = Boolean(fsImpl.existsSync(manifestPath));
  } catch {
    exists = false;
  }
  if (exists) {
    let parsed;
    try {
      parsed = parseManifest(fsImpl.readFileSync(manifestPath, 'utf8'));
    } catch {
      return { ok: false, reason: 'manifest-invalid', action: 'kept' };
    }
    if (!parsed || !parsed.ok) return { ok: false, reason: 'manifest-invalid', action: 'kept' };
    if (String(parsed.manifest.version || '') !== pkgVersion) {
      return { ok: false, reason: 'manifest-version-mismatch', action: 'kept' };
    }
    return { ok: true, action: 'ok' };
  }
  const r = writeManifestToDir({ dir: base, fsImpl, version: pkgVersion });
  if (r.ok) {
    log?.info?.(`install-manifest: 已重建（${r.files} 文件，v${pkgVersion}）`);
    return { ...r, action: 'rebuilt' };
  }
  log?.warn?.(`install-manifest: 重建失败（${r.reason}）`);
  return { ...r, action: 'rebuild-failed' };
}

export function writeManifestToDir({ dir, fsImpl, version } = {}) {  const manifest = buildManifestFromDir({ dir, fsImpl, version });
  if (!manifest) return { ok: false, reason: 'no-dir' };
  const target = `${String(dir).replace(/[\\/]+$/, '')}/${MANIFEST_NAME}`;
  try {
    fsImpl.writeFileSync(target, `${JSON.stringify(manifest, null, 1)}\n`, 'utf8');
    return { ok: true, path: target, files: manifest.files.length };
  } catch (err) {
    return { ok: false, reason: (err && err.code) || String(err) };
  }
}

export function parseManifest(text) {  let obj;
  try {
    obj = JSON.parse(String(text || ''));
  } catch {
    return { ok: false, reason: 'manifest-not-json' };
  }
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.files)) return { ok: false, reason: 'manifest-shape' };
  return { ok: true, manifest: obj };
}

/**
 * 校验安装目录。
 * @param {object} opts
 * @param {string} opts.dir        插件根目录（含 package.json）
 * @param {object} opts.fsImpl     需提供 readFileSync / existsSync / statSync（便于测试注入）
 * @param {string} [opts.packageVersion] 期望版本；省略则从 package.json 读
 * @returns {{ok:boolean, problems:string[], checked:number}}
 */
export function verifyInstall({ dir, fsImpl, packageVersion } = {}) {
  const problems = [];
  if (!dir || !fsImpl) return { ok: false, problems: ['missing-args'], checked: 0 };
  const join = (base, rel) => `${String(base).replace(/[\\/]+$/, '')}/${rel}`;

  let pkgVersion = packageVersion || '';
  try {
    const pkg = JSON.parse(fsImpl.readFileSync(join(dir, 'package.json'), 'utf8'));
    if (!pkgVersion) pkgVersion = String(pkg.version || '');
  } catch {
    problems.push('package.json 读不到或不是合法 JSON');
    return { ok: false, problems, checked: 0 };
  }

  const manifestPath = join(dir, MANIFEST_NAME);
  if (!fsImpl.existsSync(manifestPath)) {
    // 老版本安装（2.7.2 及以前）没有清单：只提示，不算失败。
    return { ok: true, problems: ['没有 install-manifest.json（旧版安装，无法校验完整性）'], checked: 0 };
  }

  let manifest;
  try {
    const parsed = parseManifest(fsImpl.readFileSync(manifestPath, 'utf8'));
    if (!parsed.ok) {
      problems.push(`install-manifest.json 不可用（${parsed.reason}）`);
      return { ok: false, problems, checked: 0 };
    }
    manifest = parsed.manifest;
  } catch {
    problems.push('install-manifest.json 读不到');
    return { ok: false, problems, checked: 0 };
  }

  if (manifest.version && pkgVersion && manifest.version !== pkgVersion) {
    problems.push(`清单版本 ${manifest.version} 与 package.json ${pkgVersion} 不一致（半覆盖安装？）`);
  }

  if (!manifest.files.length) {
    problems.push('install-manifest.json 文件清单为空');
    return { ok: false, problems, checked: 0 };
  }

  let checked = 0;
  const byPath = new Map(manifest.files.filter((e) => e && e.path).map((e) => [e.path, e]));
  for (const rel of CRITICAL_FILES) {
    const entry = byPath.get(rel);
    if (!entry) {
      problems.push(`关键文件未登记在清单中：${rel}`);
      continue;
    }
    checked += 1;
    const p = join(dir, entry.path);
    if (!fsImpl.existsSync(p)) {
      problems.push(`关键文件缺失：${entry.path}`);
      continue;
    }
    try {
      const actual = Number(fsImpl.statSync(p).size) || 0;
      if (entry.bytes && actual !== entry.bytes) problems.push(`关键文件大小不符：${entry.path}（清单 ${entry.bytes} / 实际 ${actual}）`);
      if (entry.sha256) {
        const actualSha = crypto.createHash('sha256').update(fsImpl.readFileSync(p)).digest('hex');
        if (actualSha !== entry.sha256) problems.push(`关键文件哈希不符：${entry.path}`);
      }
    } catch {
      problems.push(`关键文件读不到：${entry.path}`);
    }
  }

  return { ok: problems.length === 0, problems, checked };
}
