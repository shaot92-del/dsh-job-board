#!/usr/bin/env node
// 全量 tracked 文本内部标识扫描入口（支持 --require-rules 供 prepublishOnly 跨平台 fail-closed 调用）。
// 用法：node scripts/worker/check-identifiers.mjs [--require-rules]
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  isReleaseStrictEnv,
  listTrackedTextFiles,
  loadIdentifierPatterns,
  scanFilesWithPatterns,
} from './internal-identifiers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(here, '..', '..');

export function runIdentifierCheck({
  root = DEFAULT_ROOT,
  env = process.env,
  requireRules = isReleaseStrictEnv(env),
} = {}) {
  const patterns = loadIdentifierPatterns({ root, env, requireRules });
  if (patterns === null) {
    return { ok: true, skipped: true, scannedFiles: 0, hits: [] };
  }
  const files = listTrackedTextFiles(root);
  const hits = scanFilesWithPatterns(files, patterns);
  return { ok: hits.length === 0, skipped: false, scannedFiles: files.length, hits };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const requireRules = args.has('--require-rules') || isReleaseStrictEnv(process.env);
  let res;
  try {
    res = runIdentifierCheck({ root: DEFAULT_ROOT, env: process.env, requireRules });
  } catch (err) {
    console.error(`check-identifiers: FAIL — ${(err && err.message) || err}`);
    process.exit(1);
  }
  if (res.skipped) {
    console.log('check-identifiers: SKIP（未配置 DSH_INTERNAL_IDENTIFIERS 或 .internal-identifiers.local.json）');
    return;
  }
  if (!res.ok) {
    console.error(`check-identifiers: FAIL — 命中 ${res.hits.length} 处：\n${res.hits.slice(0, 50).join('\n')}`);
    process.exit(1);
  }
  console.log(`check-identifiers: PASS — 扫描 ${res.scannedFiles} 个 tracked 文本文件，0 命中`);
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main();
}
