import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  isReleaseStrictEnv,
  listTrackedTextFiles,
  loadIdentifierPatterns,
  scanFilesWithPatterns,
} from '../../scripts/worker/internal-identifiers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

// 外审 2.9.9 P0-01 / CLEAN-2.10.1：
// - 规则只从环境变量 DSH_INTERNAL_IDENTIFIERS 或未入库的 .internal-identifiers.local.json 读取；
// - 仓库已跟踪文件内不保留任何真实内部标识明文；
// - 扫描范围 = git ls-files 全部 tracked 文本文件（覆盖 lib/scripts/docs/test/tools/CHANGELOG/README/package.json/.github/LICENSE 等，无排除项）；
// - 普通本地未配置规则时 skip 并明确说明；发布链路（prepublishOnly 或 DSH_REQUIRE_INTERNAL_IDENTIFIERS=1）fail-closed。
let patterns = null;
let loadError = null;
try {
  patterns = loadIdentifierPatterns({
    root: ROOT,
    env: process.env,
    requireRules: isReleaseStrictEnv(process.env),
  });
} catch (err) {
  loadError = err;
}

if (loadError) {
  test('内部标识规则加载（格式错误或发布链路缺少规则必须失败）', () => {
    assert.fail(String(loadError && loadError.message ? loadError.message : loadError));
  });
} else {
  test(
    '内部标识命中（git ls-files 全量 tracked 文本，文件:行）',
    {
      skip: patterns === null
        ? '未配置本地内部标识规则（.internal-identifiers.local.json 或 DSH_INTERNAL_IDENTIFIERS）'
        : false,
    },
    () => {
      const files = listTrackedTextFiles(ROOT);
      assert.ok(files.length > 0, 'git ls-files 应返回 tracked 文本文件');
      const hits = scanFilesWithPatterns(files, patterns);
      assert.deepEqual(hits, [], `内部标识命中（文件:行）\n${hits.join('\n')}`);
    },
  );
}
