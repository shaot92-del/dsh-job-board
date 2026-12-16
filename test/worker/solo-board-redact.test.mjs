// v2.8.15（G-04 / N-02 / 裸 PEM）：solo-board 出口脱敏与 500 错误边界。
//
// 这些断言走真实 HTTP（与 scripts/solo-board-smoke.mjs 同一条路径），
// 但放进 node --test，确保主控验收的 `node --test "test/worker/*.test.mjs"` 能跑红。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startSoloBoard } from '../../lib/solo-board.mjs'

const SECRET = 'TEST_SECRET_4f9c2b7e'
const TICKET = 'TICKET-ORIGINAL-123'
const nowSec = () => Math.floor(Date.now() / 1000)

async function call(base, p, { body, token, method } = {}) {
  const headers = { accept: 'application/json' }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (token) headers['x-board-token'] = token
  const res = await fetch(base + p, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let data = null
  try {
    data = await res.json()
  } catch {
    data = null
  }
  return { status: res.status, data }
}

const baseState = (extra = {}) => ({
  updated: nowSec(),
  machines: {},
  tasks: {},
  events: [],
  ...extra,
})

async function startBoard(dir) {
  // Windows 动态端口范围可低至 1024-15000（本机实测），`port: 0` 偶发命中
  // undici/浏览器都禁用的端口（如 6000/6665-6669），fetch 会报 bad port。
  // 这里用 /api/health 探活，命中不可用端口就换一个重绑。
  let lastErr = null
  for (let i = 0; i < 6; i++) {
    const b = await startSoloBoard({ stateDir: dir, port: 0 })
    if (Number(new URL(b.url).port) > 0) {
      try {
        const res = await fetch(b.url + '/api/health')
        await res.text()
        return b
      } catch (err) {
        lastErr = err
      }
    }
    await b.close()
  }
  throw lastErr || new Error('solo board started without a usable port')
}

async function withBoard(t, state, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-solo-g04-'))
  if (state) fs.writeFileSync(path.join(dir, 'solo-board.json'), JSON.stringify(state), 'utf8')
  const board = await startBoard(dir)
  t.after(async () => {
    await board.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return fn(board, dir)
}

test('G-04：loadState 后旧明文凭证不回显，tasks/machines/events 全脱敏', async (t) => {
  await withBoard(
    t,
    baseState({
      machines: {
        m1: {
          last_seen: nowSec(),
          note: `x-board-token: ${SECRET}`,
          caps: { probe: `x-board-token: ${SECRET}` },
          live: { probe: `x-board-token: ${SECRET}` },
        },
      },
      tasks: { t1: { status: 'queued', machine: 'm-target', goal: 'x', maint_ticket: TICKET } },
      events: [{ at: nowSec(), kind: 'say', machine: 'm1', task_id: '', text: `x-board-token: ${SECRET}` }],
    }),
    async (board) => {
      const r = await call(board.url, '/api/board', { token: board.token })
      assert.equal(r.status, 200)
      const text = JSON.stringify(r.data)
      assert.ok(!text.includes(SECRET), '快照泄漏历史明文')
      assert.ok(text.includes('<redacted>'), '快照应出现 <redacted>')
      assert.equal(r.data.tasks.t1.maint_ticket, undefined, '无 ?machine= 不得带票')

      const target = await call(board.url, '/api/board?machine=m-target', { token: board.token })
      assert.equal(target.data.tasks.t1.maint_ticket, TICKET, '目标机应拿到原始票')

      const other = await call(board.url, '/api/board?machine=m-other', { token: board.token })
      assert.equal(other.data.tasks.t1.maint_ticket, undefined, '其他机不得带票')
    },
  )
})

test('G-04：/api/caps 提交的 x-board-token / 裸 PEM 在 /api/board 被打码', async (t) => {
  await withBoard(t, baseState(), async (board) => {
    const caps = {
      probe: `x-board-token: ${SECRET}`,
      pem: '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
    }
    let r = await call(board.url, '/api/caps', { token: board.token, body: { machine: 'm1', caps } })
    assert.equal(r.status, 200, JSON.stringify(r.data))

    r = await call(board.url, '/api/board', { token: board.token })
    const text = JSON.stringify(r.data)
    assert.ok(!text.includes(SECRET), 'caps 里的 x-board-token 明文泄漏')
    assert.ok(!text.includes('MIIEowIBAAKCAQEA'), '裸 PEM 正文泄漏')
    assert.ok(text.includes('<redacted>'), 'caps 应出现 <redacted>')
  })
})

test('G-05：64 hex 凭证脱敏、sha256/digest 标签豁免，goal 裸 SHA 保真', async (t) => {
  const sha256 = 'a'.repeat(64);
  const token64 = 'b'.repeat(64);
  const bare64 = 'c'.repeat(64);
  const digest = 'd'.repeat(64);
  const gitSha = 'e'.repeat(40);
  await withBoard(t, baseState({
    tasks: { sha: { status: 'queued', machine: 'm1', goal: gitSha } },
    events: [{
      at: nowSec(),
      kind: 'diagnostic',
      machine: 'm1',
      task_id: '',
      text: `token=${token64} bare=${bare64} sha256=${sha256} digest: ${digest}`,
    }],
  }), async (board) => {
    const r = await call(board.url, '/api/board', { token: board.token });
    assert.equal(r.status, 200);
    const text = JSON.stringify(r.data);
    for (const secret of [token64, bare64]) assert.ok(!text.includes(secret), `64 hex 凭证泄漏`);
    assert.ok(text.includes(sha256), 'sha256 标签值应保留');
    assert.ok(text.includes(digest), 'digest 标签值应保留');
    assert.ok(text.includes(gitSha), 'goal 中的 40 位 git SHA 应保留');
  });
});

test('G-04：成功 take 的目标机拿到原始 maint_ticket，其他读法拿不到', async (t) => {
  await withBoard(
    t,
    baseState({
      tasks: { t1: { status: 'queued', machine: 'm-target', dispatch: 'auto', goal: 'x', maint_ticket: TICKET } },
    }),
    async (board) => {
      const take = await call(board.url, '/api/take', {
        token: board.token,
        body: { task_id: 't1', machine: 'm-target' },
      })
      assert.equal(take.status, 200, JSON.stringify(take.data))
      assert.equal(take.data.task.maint_ticket, TICKET, '成功 take 应拿到原始票')

      const other = await call(board.url, '/api/board?machine=m-other', { token: board.token })
      assert.equal(other.data.tasks.t1.maint_ticket, undefined, '其他机不得带票')

      const target = await call(board.url, '/api/board?machine=m-target', { token: board.token })
      assert.equal(target.data.tasks.t1.maint_ticket, TICKET, '目标机 ?machine= 仍可读票')
    },
  )
})

test('N-02：500 只回 internal + 8 位 hex ref，异常详情不外泄', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-solo-n02-'))
  // 让 solo-board.json 成为目录 → rename 必失败 → 走 500 分支
  fs.mkdirSync(path.join(dir, 'solo-board.json'))
  const board = await startBoard(dir)
  t.after(async () => {
    await board.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const r = await call(board.url, '/api/create', { token: board.token, body: { task_id: 'x', goal: 'y' } })
  assert.equal(r.status, 500)
  assert.deepEqual(Object.keys(r.data).sort(), ['error', 'ref'])
  assert.equal(r.data.error, 'internal')
  assert.match(r.data.ref, /^[0-9a-f]{8}$/)
  const text = JSON.stringify(r.data)
  assert.ok(!text.includes('SAVE_FAILED'))
  assert.ok(!text.includes('save-failed'))
})

test('v2.9.3：solo-board 与 board_server 对齐，maint goal 逐字节保留、其它字段仍脱敏', async (t) => {
  const sha256 = 'a'.repeat(64)
  const secret64 = 'b'.repeat(64)
  const goal = JSON.stringify({ verb: 'upgrade', file: 'wfcj-dsh-job-board-2.9.2.tgz', sha256 })
  await withBoard(t, baseState(), async (board) => {
    const created = await call(board.url, '/api/create', {
      token: board.token,
      body: {
        task_id: 'maint-up',
        mode: 'maint',
        machine: 'm-target',
        dispatch: 'auto',
        goal,
        note: `leak ${secret64}`,
        maint_ticket: TICKET,
      },
    })
    assert.equal(created.status, 200, JSON.stringify(created.data))

    const snap = await call(board.url, '/api/board?machine=m-target', { token: board.token })
    assert.equal(snap.status, 200)
    assert.equal(snap.data.tasks['maint-up'].goal, goal, 'board 快照中 maint goal 必须逐字节保留')
    assert.ok(!snap.data.tasks['maint-up'].note.includes(secret64), 'maint 的 note 仍需脱敏')

    const take = await call(board.url, '/api/take', {
      token: board.token,
      body: { task_id: 'maint-up', machine: 'm-target' },
    })
    assert.equal(take.status, 200, JSON.stringify(take.data))
    assert.equal(take.data.task.goal, goal, 'take 返回的 maint goal 必须逐字节保留')
    assert.ok(!take.data.task.note.includes(secret64), 'take 返回的 maint note 仍需脱敏')
  })
})

test('v2.9.3（P2-2）：solo-board 非 maint goal 脱敏凭证、非字符串 goal 递归脱敏、loadState 往返保真 maint goal', async (t) => {
  const sha256 = 'a'.repeat(64)
  const secret64 = 'b'.repeat(64)
  const skSecret = 'sk-1234567890abcdefghij123456'
  const tokSecret = 'SOLO_SECRET_TOKEN_776655'
  const gitSha = 'e'.repeat(40)
  const maintGoal = JSON.stringify({ verb: 'upgrade', file: 'wfcj-dsh-job-board-2.9.3.tgz', sha256 })

  // 通过磁盘初始状态触发 loadState 往返，同时覆盖 maint 磁盘加载、非 maint 凭证脱敏与非字符串 goal 递归脱敏
  await withBoard(
    t,
    baseState({
      tasks: {
        'maint-disk': {
          status: 'queued',
          mode: 'maint',
          machine: 'm-target',
          goal: maintGoal,
          note: `leak ${secret64}`,
          maint_ticket: TICKET,
        },
        'agent-secret': {
          status: 'queued',
          mode: 'agent',
          machine: 'm-target',
          goal: `check ${gitSha} ${skSecret} token=${tokSecret}`,
        },
        'maint-dict': {
          status: 'queued',
          mode: 'maint',
          machine: 'm-target',
          goal: { nested: skSecret, arr: [`token=${tokSecret}`] },
        },
        'maint-list': {
          status: 'queued',
          mode: 'maint',
          machine: 'm-target',
          goal: [`token=${tokSecret}`, skSecret],
        },
      },
      machines: {
        m1: {
          last_seen: nowSec(),
          caps: { mode: 'agent', goal: { nested: skSecret, arr: [`token=${tokSecret}`] } },
        },
      },
    }),
    async (board) => {
      const snap = await call(board.url, '/api/board?machine=m-target', { token: board.token })
      assert.equal(snap.status, 200)

      // 1) loadState 从磁盘加载 maint 任务后，goal 逐字节保留、note 仍脱敏
      assert.equal(snap.data.tasks['maint-disk'].goal, maintGoal, 'loadState 后 maint goal 必须逐字节保留')
      assert.ok(!snap.data.tasks['maint-disk'].note.includes(secret64), 'loadState 后 maint note 仍需脱敏')

      // 2) 非 maint goal 含 sk-/token= 必须脱敏，git SHA 保留
      const agentGoal = snap.data.tasks['agent-secret'].goal
      assert.ok(agentGoal.includes(gitSha), '非 maint goal 仍应保留 40 位 git SHA')
      assert.ok(!agentGoal.includes(skSecret), '非 maint goal 中的 sk- 必须脱敏')
      assert.ok(!agentGoal.includes(tokSecret), '非 maint goal 中的 token= 必须脱敏')

      // 3) mode=maint 但 goal 为 dict/list（含 secret）必须递归脱敏
      const maintDictStr = JSON.stringify(snap.data.tasks['maint-dict'].goal)
      assert.ok(!maintDictStr.includes(skSecret) && !maintDictStr.includes(tokSecret), 'maint 的 dict 型 goal 必须递归脱敏')
      const maintListStr = JSON.stringify(snap.data.tasks['maint-list'].goal)
      assert.ok(!maintListStr.includes(skSecret) && !maintListStr.includes(tokSecret), 'maint 的 list 型 goal 必须递归脱敏')

      // 4) 非 maint 嵌套对象（如 caps）里的 dict 型 goal 也必须递归脱敏
      const capsStr = JSON.stringify(snap.data.machines.m1.caps)
      assert.ok(!capsStr.includes(skSecret) && !capsStr.includes(tokSecret), '非 maint dict 型 goal 必须递归脱敏')
    },
  )
})

test('v2.10.1（P1-12）：solo-board save 遇瞬时 EPERM 重试，最终成功落盘', async (t) => {
  await withBoard(t, null, async (board, dir) => {
    const realRename = fs.renameSync
    let failed = 0
    fs.renameSync = (src, dst) => {
      if (failed < 2 && String(dst).endsWith('solo-board.json')) {
        failed += 1
        const err = new Error('EPERM: simulated lock')
        err.code = 'EPERM'
        throw err
      }
      return realRename(src, dst)
    }
    try {
      const r = await call(board.url, '/api/create', {
        token: board.token,
        body: { task_id: 't-retry', goal: 'g', machine: 'worker-1' },
      })
      assert.equal(r.status, 200, JSON.stringify(r.data))
      assert.equal(failed, 2, '应遭遇 2 次 EPERM 重试后成功')
      const disk = JSON.parse(fs.readFileSync(path.join(dir, 'solo-board.json'), 'utf8'))
      assert.ok(disk.tasks['t-retry'], '重试成功后状态应写入磁盘')
    } finally {
      fs.renameSync = realRename
    }
  })
})
