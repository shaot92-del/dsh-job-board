import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
// 仅拼接构造，避免测试文件自己命中扫描规则。
const PATTERNS = [
  { name: 'hostname', re: () => new RegExp('DESKTOP-' + '(?:NJ6NG3V|2GH05S7|J1IP3OF)', 'g') },
  { name: 'user-path', re: () => new RegExp('C:' + '\\\\' + 'Users' + '\\\\' + '17827', 'g') },
  { name: 'user-account', re: () => new RegExp('(?:Users[\\\\/]|host-pc[\\\\/])' + '17827' + '(?![0-9])', 'g') },
  { name: 'internal-ip', re: () => new RegExp('192\\.168\\.3\\.' + '\\d{1,3}', 'g') },
  { name: 'share-drive', re: () => new RegExp('L:' + '\\\\' + '云盘', 'g') },
];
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

function scanFile(file) {
  const lines = fs.readFileSync(file.full, 'utf8').split(/\r?\n/);
  const hits = [];
  lines.forEach((line, index) => {
    for (const pattern of PATTERNS) {
      if (pattern.re().test(line)) hits.push(`${file.rel}:${index + 1} (${pattern.name})`);
    }
  });
  return hits;
}

// 主控合入修正（2026-11-28）：清理口径是「全量 docs/ + test/ + package.json」，
// 不再排除 audit/handoff——扫描范围必须与替换范围一致，否则测试给自己开后门。
test('内部标识命中（lib/scripts/docs/test/tools/root *.cmd，文件:行）', () => {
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
  const hits = [...roots, ...rootFiles, ...rootCmdFiles].flatMap(scanFile);
  assert.deepEqual(hits, [], `内部标识命中（文件:行）\n${hits.join('\n')}`);
});
