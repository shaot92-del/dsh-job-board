// v2.8.21（自查）：board_server 的 POST 路由必须全部落在三类分类里。
//
// 背景：2.8.19/2.8.20 两轮外审都出现了「修了 tasks 漏了 events / 修了 /api/create
// 漏了其它管理面」的相邻面漏项。根因是分类只存在于 if 分支里，没有静态约束：
// 新增一条 POST 路由、忘了加进 admin_routes/task_routes，测试不会红。
// 这个文件把「分类表」与「route 字典」对账，任何人新增路由都必须先选类。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'tools', 'board_server.py'), 'utf8');

function setFromAssign(name) {
  const m = SRC.match(new RegExp(name + '\\s*=\\s*\\{([^}]*)\\}'));
  assert.ok(m, `找不到 ${name} 分类表`);
  return [...m[1].matchAll(/"(\/api\/[a-z-]+)"/g)].map((x) => x[1]).sort();
}

function postRouteDict() {
  const start = SRC.indexOf('def do_POST');
  const end = SRC.indexOf('def lan_ips');
  assert.ok(start > 0 && end > start, '找不到 do_POST 边界');
  const body = SRC.slice(start, end);
  return [...body.matchAll(/\s"(\/api\/[a-z-]+)"\s*:\s*do_/g)].map((x) => x[1]).sort();
}

test('POST 路由必须全部被 admin/task/member 三类覆盖（新增路由不分类就红）', () => {
  const admin = setFromAssign('admin_routes');
  const task = setFromAssign('task_routes');
  // member = 机器绑定 token 也可以调用的自述/事件接口；显式列出，新增必须来这里登记。
  const member = ['/api/caps', '/api/metrics', '/api/say', '/api/seen'].sort();
  const routes = postRouteDict();

  assert.deepEqual(routes, [...new Set([...admin, ...task, ...member])].sort(),
    `do_POST 路由与分类表不一致：routes=${JSON.stringify(routes)}`);

  // 三条集合互不相交——一条路由只能属于一类，否则闸门语义会依赖判断顺序。
  const all = [...admin, ...task, ...member];
  assert.equal(new Set(all).size, all.length,
    `分类表有重复项：admin=${JSON.stringify(admin)} task=${JSON.stringify(task)} member=${JSON.stringify(member)}`);

  // 关键面必须在预期类里（防止有人把 create/take 等调度接口挪到 worker 可调用的类里）。
  for (const p of ['/api/create', '/api/seed', '/api/alias', '/api/forget-machine', '/api/take', '/api/untake']) {
    assert.ok(admin.includes(p), `${p} 必须是 admin-only`);
  }
  for (const p of ['/api/claim', '/api/mark', '/api/beat', '/api/release', '/api/attach']) {
    assert.ok(task.includes(p), `${p} 必须做任务归属校验`);
  }
});

test('GET 分支只有 health/board/HTML 三条，且 HTML 必须 admin-only', () => {
  const start = SRC.indexOf('def do_GET');
  const end = SRC.indexOf('def do_POST');
  assert.ok(start > 0 && end > start, '找不到 do_GET 边界');
  const body = SRC.slice(start, end);
  assert.ok(body.includes('u.path == "/api/health"'), 'GET /api/health 分支缺失');
  assert.ok(body.includes('u.path == "/api/board"'), 'GET /api/board 分支缺失');
  assert.ok(body.includes('u.path in ("/", "/index.html")'), 'HTML 分支缺失');
  // HTML 分支里必须先判 admin（没有 machine 才是 admin）
  const htmlBlock = body.slice(body.indexOf('if u.path in ("/", "/index.html")'));
  const guard = htmlBlock.slice(0, htmlBlock.indexOf('elif u.path == "/api/board"'));
  assert.ok(guard.includes('if subj.get("machine"):') && guard.includes('admin-only'),
    'HTML 页必须 admin-only');
});
