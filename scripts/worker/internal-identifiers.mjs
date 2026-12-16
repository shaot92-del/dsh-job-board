// 外部内部标识扫描规则加载与文本扫描工具（外审 2.9.9 P0-01 / CLEAN-2.10.1）。
// 规则仅从环境变量 DSH_INTERNAL_IDENTIFIERS 或未入库的 .internal-identifiers.local.json 读取，
// 仓库已跟踪代码内不得出现任何真实内部标识明文。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const LOCAL_RULES_FILENAME = '.internal-identifiers.local.json';

export const BINARY_EXTENSIONS = new Set([
  '.bin', '.bmp', '.dll', '.eot', '.exe', '.gif', '.gz', '.ico', '.jpeg', '.jpg',
  '.otf', '.pdf', '.png', '.tar', '.tgz', '.ttf', '.webp', '.woff', '.woff2', '.zip',
]);

export function isReleaseStrictEnv(env = process.env) {
  const e = env || {};
  return (
    String(e.DSH_REQUIRE_INTERNAL_IDENTIFIERS || '').trim() === '1' ||
    String(e.npm_lifecycle_event || '').trim() === 'prepublishOnly'
  );
}

/**
 * 从环境变量 DSH_INTERNAL_IDENTIFIERS 或 <root>/.internal-identifiers.local.json 加载扫描规则。
 * @param {{ root: string, env?: Record<string, string|undefined>, requireRules?: boolean }} opts
 * @returns {Array<{ name: string, pattern: string, re: () => RegExp }> | null}
 */
export function loadIdentifierPatterns({ root, env = process.env, requireRules = false } = {}) {
  const e = env || {};
  const fromEnv = e.DSH_INTERNAL_IDENTIFIERS;
  const localFile = root ? path.join(root, LOCAL_RULES_FILENAME) : '';
  let raw = '';
  if (typeof fromEnv === 'string' && fromEnv.trim()) {
    raw = fromEnv;
  } else if (localFile && fs.existsSync(localFile)) {
    raw = fs.readFileSync(localFile, 'utf8');
  }
  if (!raw.trim()) {
    if (requireRules) {
      throw new Error(
        `未配置内部标识扫描规则（需设置环境变量 DSH_INTERNAL_IDENTIFIERS 或提供未入库的 ${LOCAL_RULES_FILENAME}）；发布链路 fail-closed，禁止静默跳过`,
      );
    }
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`内部标识规则不是合法 JSON：${err.message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error('内部标识规则必须是 JSON 数组：[{ name, pattern }]');
  }
  return parsed.map((p, idx) => {
    if (!p || typeof p.pattern !== 'string' || !p.pattern) {
      throw new Error(`内部标识规则第 ${idx + 1} 项缺少非空 pattern 字符串`);
    }
    let compiled;
    try {
      compiled = new RegExp(p.pattern, 'g');
    } catch (err) {
      throw new Error(`内部标识规则 ${String(p.name || idx)} 正则非法：${err.message}`);
    }
    void compiled;
    return {
      name: String(p.name || `pattern-${idx + 1}`),
      pattern: p.pattern,
      re: () => new RegExp(p.pattern, 'g'),
    };
  });
}

export function isTextFilePath(relPath) {
  const ext = path.extname(String(relPath || '')).toLowerCase();
  return !BINARY_EXTENSIONS.has(ext);
}

/**
 * 列出 git 仓库中全部 tracked 文本文件（全量覆盖，不设排除项）。
 */
export function listTrackedTextFiles(root) {
  const out = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  const rels = out.split('\0').filter(Boolean);
  const files = [];
  for (const rel of rels) {
    const normalized = rel.split(path.sep).join('/');
    if (!isTextFilePath(normalized)) continue;
    const full = path.join(root, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      files.push({ full, rel: normalized });
    }
  }
  return files;
}

/**
 * 递归遍历目录中的全部文本文件（用于扫描解包后的 tarball 目录）。
 */
export function walkTextFiles(dir, relative = '') {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relative ? path.join(relative, entry.name) : entry.name;
    const normalized = rel.split(path.sep).join('/');
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkTextFiles(full, rel));
    } else if (entry.isFile() && isTextFilePath(normalized)) {
      files.push({ full, rel: normalized });
    }
  }
  return files;
}

/**
 * 扫描给定文件列表，返回命中清单 ["rel:line (ruleName)", ...]。
 */
export function scanFilesWithPatterns(files, patterns) {
  const hits = [];
  for (const file of files) {
    let content;
    try {
      content = fs.readFileSync(file.full, 'utf8');
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const p of patterns) {
        if (p.re().test(line)) {
          hits.push(`${file.rel}:${i + 1} (${p.name})`);
        }
      }
    }
  }
  return hits;
}
