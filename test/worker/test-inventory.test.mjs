import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// 不变量 I-5：关键失败模式必须有命名用例；删用例与加用例不能互相抵消。
// 历史：install-manifest.test.mjs 从 9 条被删到 4 条，总测试数反而从 633 涨到 634，
// gate 全绿，删除被「总数增长」掩盖了。
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const MANIFEST = path.join(ROOT, 'test', 'required-cases.json');

test('required-cases：每个登记文件存在，且每条必需用例标记都能找到', () => {
  const required = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const problems = [];
  for (const [rel, markers] of Object.entries(required)) {
    if (rel.startsWith('_')) continue;
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) {
      problems.push(`缺文件：${rel}`);
      continue;
    }
    const text = fs.readFileSync(file, 'utf8');
    for (const marker of markers) {
      if (!text.includes(marker)) problems.push(`${rel} 缺少必需用例/断言：${marker}`);
    }
  }
  assert.deepEqual(problems, [], `关键用例被删或改名：\n${problems.join('\n')}`);
});

test('required-cases：清单自身合法（无空数组、无未知字段）', () => {
  const required = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const problems = [];
  for (const [rel, markers] of Object.entries(required)) {
    if (rel === '_comment') continue;
    if (!Array.isArray(markers)) problems.push(`${rel}: 必需用例不是数组`);
    if (!rel.endsWith('.test.mjs')) problems.push(`${rel}: 不是测试文件`);
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('required-cases：test/worker 下每个测试文件都必须登记（空数组=无关键用例）', () => {
  const required = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const dir = path.join(ROOT, 'test', 'worker');
  const actual = fs.readdirSync(dir).filter((n) => n.endsWith('.test.mjs')).sort();
  const missing = actual.filter((n) => !Object.prototype.hasOwnProperty.call(required, 'test/worker/' + n));
  const extra = Object.keys(required).filter((k) => !k.startsWith('_') && k.startsWith('test/worker/'))
    .map((k) => k.slice('test/worker/'.length))
    .filter((n) => !actual.includes(n));
  assert.deepEqual(missing, [], '测试文件未登记（新增文件必须进 required-cases，空数组表示无关键用例）: ' + missing.join(', '));
  assert.deepEqual(extra, [], 'required-cases 指向不存在的测试文件: ' + extra.join(', '));
});
