#!/usr/bin/env node
// 全量 tracked 文本凭证/内部标识扫描入口。
// - 默认：内置凭证规则（secret-patterns.mjs，不可关闭）+ 可选外部规则；无外部规则也正常扫描，不再 SKIP。
// - --require-rules：发布链路使用，要求外部规则非空（内置规则不能替代组织内部标识规则）。
// 用法：node scripts/worker/check-identifiers.mjs [--require-rules] [--include-generic | --generic-only]
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  GENERIC_LEAK_PATTERNS,
  isReleaseStrictEnv,
  listTrackedTextFiles,
  loadIdentifierPatterns,
  scanFilesWithPatterns,
} from './internal-identifiers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(here, '..', '..');

function compileGenericPatterns() {
  return GENERIC_LEAK_PATTERNS.map((p) => ({
    name: p.name,
    pattern: p.pattern,
    flags: p.flags || 'gi',
    re: () => new RegExp(p.pattern, p.flags || 'gi'),
  }));
}

export function runIdentifierCheck({
  root = DEFAULT_ROOT,
  env = process.env,
  requireRules = isReleaseStrictEnv(env),
  includeGeneric = false,
  genericOnly = false,
} = {}) {
  let patterns;
  if (genericOnly) {
    patterns = compileGenericPatterns();
  } else {
    // P0-02：loadIdentifierPatterns 始终返回内置凭证规则；无外部规则时不再 SKIP。
    const extPatterns = loadIdentifierPatterns({ root, env, requireRules });
    patterns = [
      ...(extPatterns || []),
      ...(includeGeneric ? compileGenericPatterns() : []),
    ];
  }
  const files = listTrackedTextFiles(root);
  const hits = scanFilesWithPatterns(files, patterns);
  return { ok: hits.length === 0, skipped: false, scannedFiles: files.length, hits, ruleCount: patterns.length };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const requireRules = args.has('--require-rules') || isReleaseStrictEnv(process.env);
  const includeGeneric = args.has('--include-generic');
  const genericOnly = args.has('--generic-only');
  let res;
  try {
    res = runIdentifierCheck({
      root: DEFAULT_ROOT,
      env: process.env,
      requireRules,
      includeGeneric,
      genericOnly,
    });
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
  console.log(
    `check-identifiers: PASS — 扫描 ${res.scannedFiles} 个 tracked 文本文件，0 命中（规则 ${res.ruleCount} 条，含内置凭证规则）`,
  );
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main();
}
