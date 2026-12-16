import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const LOCAL_FILE = path.join(ROOT, '.internal-identifiers.local.json');

// 外审 2.9.9 P0-01：不要在仓库内保存明文主机名 / 用户名 / 内网地址。
// 规则从本地环境变量 DSH_INTERNAL_IDENTIFIERS 或未入库的
// .internal-identifiers.local.json 读取（JSON 数组：[{ name, pattern }]，pattern 为正则源串）。
// 未配置任何规则时本测试跳过。
function loadPatterns() {
  const fromEnv = process.env.DSH_INTERNAL_IDENTIFIERS;
  let raw = '';
  if (fromEnv && fromEnv.trim()) raw = fromEnv;
  else if (fs.existsSync(LOCAL_FILE)) raw = fs.readFileSync(LOCAL_FILE, 'utf8');
  if (!raw.trim()) return null;

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`内部标识规则不是合法 JSON：${err.message}`);
  }
  if (!Array.isArray(parsed)) throw new Error('内部标识规则必须是数组：[{ name, pattern }]');
  return parsed.map((p) => {
    if (!p || typeof p.pattern !== 'string' || !p.pattern) {
      throw new Error('内部标识规则项缺少 pattern 字符串');
    }
    return { name: String(p.name || 'pattern'), re: () => new RegExp(p.pattern, 'g') };
  });
}

// 文档允许 192.168.1.10/11/12 作为脱敏占位 IP；扫描只拦实际内网地址模式。
const TEXT_EXTENSIONS = new Set([
  '.cmd', '.css', '.diff', '.html', '.js', '.json', '.jsonl', '.md', '.mjs',
  '.ps1', '.py', '.sh', '.txt', '.xml', '.yaml', '.yml',
]);

function walk(dir, relative = '') {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relative ? path.join(relative, entry.name) : entry.name;
    const normalized = rel.split(path.sep).join('/');
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full, rel));
    else if (entry.isFile() && TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) files.push({ full, rel: normalized });
  }
  return files;
}

function scanFile(file, patterns) {
  const lines = fs.readFileSync(file.full, 'utf8').split(/\r?\n/);
  const hits = [];
  lines.forEach((line, index) => {
    for (const pattern of patterns) {
      if (pattern.re().test(line)) hits.push(`${file.rel}:${index + 1} (${pattern.name})`);
    }
  });
  return hits;
}

// 主控合入修正（2026-11-28）：清理口径是「全量 docs/ + test/ + package.json」，
// 不再排除 audit/handoff——扫描范围必须与替换范围一致，否则测试给自己开后门。
let patterns = null;
try {
  patterns = loadPatterns();
} catch (err) {
  // 配置写坏时不应静默跳过。
  test('内部标识规则加载', () => {
    assert.fail(String(err && err.message ? err.message : err));
  });
}

test(
  '内部标识命中（lib/scripts/docs/test/tools/root *.cmd，文件:行）',
  {
    skip: patterns === null
      ? '未配置本地内部标识规则（.internal-identifiers.local.json 或 DSH_INTERNAL_IDENTIFIERS）'
      : false,
  },
  () => {
    const roots = ['lib', 'scripts', 'docs', 'test', 'tools'].flatMap((dir) => {
      const full = path.join(ROOT, dir);
      return fs.existsSync(full) ? walk(full, dir) : [];
    });
    const rootFiles = ['CHANGELOG.md', 'README.md', 'package.json']
      .map((rel) => ({ rel, full: path.join(ROOT, rel) }))
      .filter((file) => fs.existsSync(file.full));
    const rootCmdFiles = fs.readdirSync(ROOT)
      .filter((name) => name.toLowerCase().endsWith('.cmd'))
      .map((name) => ({ rel: name, full: path.join(ROOT, name) }));
    const hits = [...roots, ...rootFiles, ...rootCmdFiles].flatMap((file) => scanFile(file, patterns));
    assert.deepEqual(hits, [], `内部标识命中（文件:行）\n${hits.join('\n')}`);
  },
);
