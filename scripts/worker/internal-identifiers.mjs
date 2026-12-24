// 外部内部标识扫描规则加载与文本扫描工具（外审 2.9.9 P0-01 / CLEAN-2.10.1）。
// 规则仅从环境变量 DSH_INTERNAL_IDENTIFIERS 或未入库的 .internal-identifiers.local.json 读取，
// 仓库已跟踪代码内不得出现任何真实内部标识明文。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileSecretPatterns } from './secret-patterns.mjs';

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
 *
 * P0-02 起：
 * - 无论是否配置外部规则，返回值始终包含 `secret-patterns.mjs` 的内置凭证规则（内置规则不可关闭）；
 * - `requireRules=true`（发布链路）只约束「外部规则」：未配置或解析为空数组都会抛错，
 *   防止用内置通用规则替代组织内部标识规则而静默放行。
 *
 * @param {{ root: string, env?: Record<string, string|undefined>, requireRules?: boolean }} opts
 * @returns {Array<{ name: string, pattern: string, flags: string, re: () => RegExp }>}
 */
export function loadIdentifierPatterns({ root, env = process.env, requireRules = false } = {}) {
  const builtins = compileSecretPatterns();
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
        `未配置内部标识扫描规则（需设置环境变量 DSH_INTERNAL_IDENTIFIERS 或提供未入库的 ${LOCAL_RULES_FILENAME}）；发布链路 fail-closed，禁止静默跳过（内置凭证规则不能替代组织内部标识规则）`,
      );
    }
    return builtins;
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
  if (requireRules && parsed.length === 0) {
    throw new Error(
      `内部标识规则为空数组（${LOCAL_RULES_FILENAME} / DSH_INTERNAL_IDENTIFIERS）：发布链路要求至少一条外部规则，内置凭证规则不能替代组织内部标识规则`,
    );
  }
  const external = parsed.map((p, idx) => {
    if (!p || typeof p.pattern !== 'string' || !p.pattern) {
      throw new Error(`内部标识规则第 ${idx + 1} 项缺少非空 pattern 字符串`);
    }
    const flags = typeof p.flags === 'string' && p.flags.trim()
      ? (p.flags.includes('g') ? p.flags : `${p.flags}g`)
      : 'gi';
    let compiled;
    try {
      compiled = new RegExp(p.pattern, flags);
    } catch (err) {
      throw new Error(`内部标识规则 ${String(p.name || idx)} 正则非法：${err.message}`);
    }
    void compiled;
    return {
      name: String(p.name || `pattern-${idx + 1}`),
      pattern: p.pattern,
      flags,
      re: () => new RegExp(p.pattern, flags),
    };
  });
  return [...builtins, ...external];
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

function decodeEscapeOnce(text) {
  return text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\([\\/"'])/g, '$1');
}

/**
 * 为单行文本生成解码感知的候选扫描视图（不跨行拆分）：
 * - raw：原始行；
 * - decoded：最多 maxRounds 轮 JSON/C 转义解码（\uXXXX、\\、\/、\"、\'）以及反斜杠/正斜杠归并视图。
 */
export function candidateViewsForLine(line, maxRounds = 3) {
  const raw = String(line ?? '');
  const views = [{ kind: 'raw', text: raw }];
  if (!raw.includes('\\')) return views;

  const seen = new Set([raw]);
  const addDecoded = (text) => {
    if (!seen.has(text)) {
      seen.add(text);
      views.push({ kind: 'decoded', text });
    }
  };

  let cur = raw;
  for (let round = 0; round < maxRounds; round += 1) {
    const next = decodeEscapeOnce(cur);
    if (next === cur) break;
    addDecoded(next);
    cur = next;
  }
  const bsNorm = cur.replace(/\\{2,}/g, '\\');
  addDecoded(bsNorm);
  const slashNorm = bsNorm.replace(/\\+/g, '/');
  addDecoded(slashNorm);
  return views;
}

/**
 * 扫描单段文本，按 (file, line, ruleName) 去重返回命中清单，不回显命中原文。
 */
export function scanTextWithPatterns(text, patterns, relPath = '<text>') {
  const hits = [];
  const lines = String(text ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const views = candidateViewsForLine(lines[i]);
    for (const p of patterns) {
      let matchedKind = null;
      for (const view of views) {
        const re = p.re();
        re.lastIndex = 0;
        if (re.test(view.text)) {
          matchedKind = view.kind;
          break;
        }
      }
      if (matchedKind) {
        const suffix = matchedKind === 'decoded' ? ' [decoded]' : '';
        hits.push(`${relPath}:${i + 1} (${p.name}${suffix})`);
      }
    }
  }
  return hits;
}

/**
 * 扫描给定文件列表，返回去重后的命中清单 ["rel:line (ruleName)" 或 "rel:line (ruleName [decoded])", ...]。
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
    hits.push(...scanTextWithPatterns(content, patterns, file.rel));
  }
  return hits;
}

function escapeRegExpLiteral(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 审计落盘前脱敏：将 home 目录（反斜杠、正斜杠、JSON 双反斜杠、Windows 大小写变体）
 * 统一替换为 `%USERPROFILE%`，避免本机真实用户目录进入审计命令清单或日志。
 */
export function sanitizeForAudit(
  text,
  { home = os.homedir(), placeholder = '%USERPROFILE%', repoRoot = '', repoPlaceholder = '<REPO_ROOT>' } = {},
) {
  let out = String(text ?? '');
  if (!out) return out;

  const replacePathVariants = (rawPath, targetPlaceholder) => {
    const trimmed = String(rawPath || '').replace(/[\\/]+$/, '');
    if (!trimmed) return;
    const backslashForm = trimmed.replace(/\//g, '\\');
    const slashForm = trimmed.replace(/\\/g, '/');
    const jsonEscapedForm = backslashForm.replace(/\\/g, '\\\\');
    const fileUriForm = `file:///${slashForm.replace(/^\/+/, '')}`;
    const variants = [...new Set([fileUriForm, jsonEscapedForm, backslashForm, slashForm, trimmed])]
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    const flags = /^[A-Za-z]:/.test(trimmed) ? 'gi' : 'g';
    for (const variant of variants) {
      out = out.replace(new RegExp(escapeRegExpLiteral(variant), flags), targetPlaceholder);
    }
  };

  replacePathVariants(repoRoot, repoPlaceholder);
  replacePathVariants(home, placeholder);
  return out;
}

/**
 * 格式化审计命令记录：将 node 绝对可执行路径归一化为逻辑名 `node`，其余参数经 sanitizeForAudit 脱敏。
 */
export function formatAuditCommand(command, cmdArgs = [], { home = os.homedir(), execPath = process.execPath } = {}) {
  const rawCmd = String(command ?? '');
  const isNodeExec =
    execPath &&
    (rawCmd === execPath || rawCmd.toLowerCase() === String(execPath).toLowerCase());
  const displayCmd = isNodeExec ? 'node' : sanitizeForAudit(rawCmd, { home });
  const displayArgs = (cmdArgs || []).map((a) => sanitizeForAudit(a, { home }));
  return [displayCmd, ...displayArgs].join(' ');
}

/**
 * 仅用于 audit-collect 写出 scope/changed-paths.diff 前：
 * 对任一外部规则在 raw 或 decoded 视图命中的 diff 行做整行占位替换
 * （保留单字符 diff 前缀 - / + / 空格 与 hunk 结构，避免删除旧泄漏的历史行残留在 diff 中；
 * 不用于其它审计产物，落盘后仍由 scanFilesWithPatterns 全量自检兜底）。
 */
export function redactDiffLinesWithPatterns(diffText, patterns) {
  const raw = String(diffText ?? '');
  if (!raw || !Array.isArray(patterns) || patterns.length === 0) {
    return { text: raw, redactedCount: 0 };
  }
  const lines = raw.split('\n');
  let redactedCount = 0;
  const out = lines.map((line) => {
    const views = candidateViewsForLine(line);
    const matchedRules = [];
    for (const p of patterns) {
      for (const view of views) {
        const re = p.re();
        re.lastIndex = 0;
        if (re.test(view.text)) {
          matchedRules.push(p.name);
          break;
        }
      }
    }
    if (matchedRules.length === 0) return line;
    redactedCount += 1;
    const isLinePrefix =
      (line.startsWith('-') && !line.startsWith('--- ')) ||
      (line.startsWith('+') && !line.startsWith('+++ ')) ||
      line.startsWith(' ');
    const prefix = isLinePrefix ? line[0] : '';
    return `${prefix}<redacted-diff-line rules=${matchedRules.join(',')}>`;
  });
  return { text: out.join('\n'), redactedCount };
}

/**
 * 通用隐私/环境泄露扫描规则（不含任何真实内部值；可供整目录/发布前附加扫描使用）。
 */
export const GENERIC_LEAK_PATTERNS = Object.freeze([
  { name: 'generic-rfc1918', pattern: String.raw`\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b`, flags: 'g' },
  { name: 'generic-unc-path', pattern: String.raw`(?:^|[\s"'(\[=])\\\\[A-Za-z0-9._-]{2,}\\[A-Za-z0-9._$-]+`, flags: 'gi' },
  { name: 'generic-win-users', pattern: String.raw`[A-Za-z]:[\\/]Users[\\/][A-Za-z0-9._-]{2,}`, flags: 'gi' },
  { name: 'generic-file-uri', pattern: String.raw`file:///[A-Za-z]:/`, flags: 'gi' },
]);
