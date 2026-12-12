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
  // 路径字符集允许 "/"，否则 /api/pair/code 这类二级路径无法被抽出（下同）。
  return [...m[1].matchAll(/"(\/api\/[a-z\/-]+)"/g)].map((x) => x[1]).sort();
}

function postRouteDict() {
  const start = SRC.indexOf('def do_POST');
  const end = SRC.indexOf('def lan_ips');
  assert.ok(start > 0 && end > start, '找不到 do_POST 边界');
  const body = SRC.slice(start, end);
  return [...body.matchAll(/\s"(\/api\/[a-z\/-]+)"\s*:\s*do_/g)].map((x) => x[1]).sort();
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

// v2.8.28（本次自查）：补齐 public_routes —— 此前只对账 admin/task/member 三类，
// 免 token 的 /api/pair 与 handler 内自验 admin 的 /api/pair/code 游离在分类对账之外。
test('public_routes 仅含 /api/pair、/api/pair/code，且两枚免 token 入口不进入 token 分类集合', () => {
  const pub = setFromAssign('public_routes');
  const admin = setFromAssign('admin_routes');
  const task = setFromAssign('task_routes');
  const member = setFromAssign('member_routes');

  // (a) public_routes 精确内容：/api/pair 免 token 凭配对码；/api/pair/code 同样免网关 token，
  //     但在 _handle_pair_code 内部自验 admin。二者都不该出现在 admin/task/member 分类里。
  assert.deepEqual(pub, ['/api/pair', '/api/pair/code'].sort(),
    `public_routes 内容不符合预期（应仅 /api/pair 与 /api/pair/code）：${JSON.stringify(pub)}`);

  for (const p of pub) {
    assert.ok(!admin.includes(p), `${p} 属于 public（免 token），不应登记进 admin_routes`);
    assert.ok(!task.includes(p), `${p} 属于 public（免 token），不应登记进 task_routes`);
    assert.ok(!member.includes(p), `${p} 属于 public（免 token），不应登记进 member_routes`);
  }
});

test('四个分类集合两两互斥，且并集 == 全部 POST 路由（含 /api/pair、/api/pair/code）', () => {
  const pub = setFromAssign('public_routes');
  const admin = setFromAssign('admin_routes');
  const task = setFromAssign('task_routes');
  const member = setFromAssign('member_routes');
  const dict = postRouteDict();

  // member_routes 现在是模块级集合，直接对账其内容（此前是测试里硬编码的清单）。
  assert.deepEqual(member, ['/api/caps', '/api/metrics', '/api/say', '/api/seen'].sort(),
    `member_routes 内容变化：${JSON.stringify(member)}`);

  // (b) 全部 POST 路由 = 路由字典 keys + public 分流路由。
  //     /api/pair 与 /api/pair/code 走 public_routes 提前 return，不在 route 字典里，
  //     因此必须显式并回来，否则并集会漏掉这两条。
  const allPost = [...new Set([...dict, ...pub])].sort();
  const classes = [...new Set([...pub, ...admin, ...task, ...member])].sort();
  assert.deepEqual(classes, allPost,
    `四类并集 != 全部 POST 路由：classes=${JSON.stringify(classes)} allPost=${JSON.stringify(allPost)}`);

  // (b) 四个集合两两互斥——一条路由只能属于一类，否则闸门语义依赖判断顺序。
  const flat = [...pub, ...admin, ...task, ...member];
  assert.equal(new Set(flat).size, flat.length,
    `分类集合出现重复项：pub=${JSON.stringify(pub)} admin=${JSON.stringify(admin)} task=${JSON.stringify(task)} member=${JSON.stringify(member)}`);

  // (c) 未登记路由 500 失败关闭（internal-route-unclassified）的静态等价保证：
  //     do_POST 的 500 分支只在「路由字典已登记、但分类集合漏登记」时可达；上面的
  //     classes == dict ∪ pub 对账即保证任何字典路由都在分类集合内，新增字典路由
  //     忘登记分类会先让本测试变红，从而守住该失败关闭的触发前提（运行期行为见下）。
  //     说明：真实 HTTP 触发 500 需要「字典有、分类无」的路由，而不变量本身禁止该状态，
  //     故在“不修改 board_server.py”的约束下该分支对真实请求不可达，无法做行为断言。
  for (const p of dict) {
    assert.ok(classes.includes(p),
      `POST 路由 ${p} 出现在 route 字典却不在任何分类集合，运行期会命中 500 internal-route-unclassified`);
  }
});
