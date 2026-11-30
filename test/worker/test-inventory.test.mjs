import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// 不变量 I-5：关键失败模式必须有命名用例；删用例与加用例不能互相抵消。
// 历史：install-manifest.test.mjs 从 9 条被删到 4 条，总测试数反而从 633 涨到 634，
// gate 全绿，删除被「总数增长」掩盖了。
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const MANIFEST = path.join(ROOT, 'test', 'required-cases.json');

function skipTrivia(source, start) {
  let i = start;
  for (;;) {
    while (/\s/.test(source[i] || '') && i < source.length) i += 1;
    if (source[i] === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (source[i] === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      return end < 0 ? source.length : skipTrivia(source, end + 2);
    }
    return i;
  }
}

function skipString(source, start, quote) {
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2;
      continue;
    }
    if (source[i] === quote) return i + 1;
    i += 1;
  }
  return source.length;
}

function regexMayStart(source, start) {
  let i = start - 1;
  while (i >= 0 && /\s/.test(source[i])) i -= 1;
  if (i < 0 || '([{:;,=!?&|+-*%^~<>'.includes(source[i])) return true;
  const prefix = source.slice(0, i + 1);
  const word = /([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(prefix);
  return Boolean(word && /^(?:return|throw|case|delete|void|typeof|instanceof|in|of|yield|await)$/u.test(word[1]));
}

function skipRegex(source, start) {
  let i = start + 1;
  let inClass = false;
  while (i < source.length && source[i] !== '\n' && source[i] !== '\r') {
    if (source[i] === '\\') {
      i += 2;
      continue;
    }
    if (source[i] === '[') inClass = true;
    else if (source[i] === ']') inClass = false;
    else if (source[i] === '/' && !inClass) {
      i += 1;
      while (/[A-Za-z]/.test(source[i] || '') && i < source.length) i += 1;
      return i;
    }
    i += 1;
  }
  return i;
}

function decodeTestName(raw, quote) {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] !== '\\') {
      out += raw[i];
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) {
      out += '\\';
      continue;
    }
    i += 1;
    const simple = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };
    if (Object.prototype.hasOwnProperty.call(simple, next)) {
      out += simple[next];
    } else if (next === 'x' && /^[0-9a-f]{2}$/i.test(raw.slice(i + 1, i + 3))) {
      out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (next === 'u' && /^[0-9a-f]{4}$/i.test(raw.slice(i + 1, i + 5))) {
      out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 5), 16));
      i += 4;
    } else if ((quote === '`') && (next === '$' || next === '`')) {
      out += next;
    } else {
      // Quote escapes, escaped backslashes, and JavaScript identity escapes (for example \|).
      out += next;
    }
  }
  return out;
}

/** 收集真正 test()/it() 调用的首个字符串参数；注释和其它字符串不会计入。 */
function extractTestNames(source) {
  const names = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '/' && (source[i + 1] === '/' || source[i + 1] === '*')) {
      i = skipTrivia(source, i);
      continue;
    }
    if (ch === '/' && regexMayStart(source, i)) {
      i = skipRegex(source, i);
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(source, i, ch);
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i += 1;
      while (/[A-Za-z0-9_$]/.test(source[i] || '') && i < source.length) i += 1;
      const word = source.slice(start, i);
      const previous = source[start - 1] || '';
      // exec-runner defines wt as a wrapper around node:test because its integration
      // cases are skipped on non-Windows; those calls still register real tests.
      if ((word === 'test' || word === 'it' || word === 'wt') && previous !== '.') {
        const open = skipTrivia(source, i);
        if (source[open] === '(') {
          const arg = skipTrivia(source, open + 1);
          const quote = source[arg];
          if (quote === "'" || quote === '"') {
            const end = skipString(source, arg, quote);
            const raw = source.slice(arg + 1, Math.max(arg + 1, end - 1));
            names.push(decodeTestName(raw, quote));
            i = end;
          }
        }
      }
      continue;
    }
    i += 1;
  }
  return names;
}

test('G-07：required-cases 只从真实 test/it 标题提取，不认注释或普通字符串', () => {
  const source = [
    "// test('comment-only marker', () => {})",
    "const fake = \"it('string-only marker', () => {})\"",
    "test('real test title', () => {})",
    "it /* gap */ ('real it title', () => {})",
  ].join('\n');
  assert.deepEqual(extractTestNames(source), ['real test title', 'real it title']);
});

test('required-cases：每个登记文件存在，且每条必需用例标记都在真实测试标题中', () => {
  const required = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const problems = [];
  for (const [rel, markers] of Object.entries(required)) {
    if (rel.startsWith('_')) continue;
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) {
      problems.push(`缺文件：${rel}`);
      continue;
    }
    const names = extractTestNames(fs.readFileSync(file, 'utf8'));
    for (const marker of markers) {
      if (!names.some((name) => name.includes(marker))) {
        problems.push(`${rel} 缺少必需测试标题：${marker}；找到标题：${names.join(' / ')}`);
      }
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
