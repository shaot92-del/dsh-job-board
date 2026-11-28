import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MIRRORED_SCRIPTS,
  RESTART_SCRIPTS,
  stripComment,
} from '../../scripts/deploy/check-deploy-defaults.mjs';

// 不变量 I-4：镜像清单必须覆盖「被部署脚本引用到的兄弟脚本」。
// 只要有人在 scripts/deploy 里新增/引用了一个文件却没进镜像清单，这里就红——
// 不再靠人手抄（2.8.10 的 restart-guard.ps1 就是这么漏的）。
const DEPLOY_DIR = path.resolve(import.meta.dirname, '..', '..', 'scripts', 'deploy');
const MIRRORED = new Set([...MIRRORED_SCRIPTS, ...RESTART_SCRIPTS]);

const stripAll = (text) => String(text).split('\n').map(stripComment).join('\n');

test('镜像清单：引用闭包里的 .ps1 必须都进 MIRRORED_SCRIPTS 或 RESTART_SCRIPTS', () => {
  const files = fs.readdirSync(DEPLOY_DIR).filter((n) => n.endsWith('.ps1'));
  const cmds = fs.readdirSync(DEPLOY_DIR).filter((n) => n.endsWith('.cmd'));
  const problems = [];
  for (const name of [...files, ...cmds]) {
    const text = stripAll(fs.readFileSync(path.join(DEPLOY_DIR, name), 'utf8'));
    const refs = new Set();
    for (const m of text.matchAll(/([A-Za-z0-9._-]+\.ps1)/g)) refs.add(m[1]);
    for (const ref of refs) {
      if (ref === name) continue; // 脚本里提到自己的文件名（日志/用法）不算依赖
      if (!files.includes(ref)) continue; // 指向共享盘或别处的引用不归这里管
      if (!MIRRORED.has(ref)) {
        problems.push(`${name} 引用了 ${ref}，但 ${ref} 不在镜像清单里`);
      }
    }
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('镜像清单：清单里的每个 .ps1 在仓库里真实存在', () => {
  const files = new Set(
    fs.readdirSync(DEPLOY_DIR).filter((n) => n.endsWith('.ps1')),
  );
  const missing = [...MIRRORED].filter((n) => !files.has(n));
  assert.deepEqual(missing, [], `镜像清单指向不存在的脚本：${missing.join(', ')}`);
});
