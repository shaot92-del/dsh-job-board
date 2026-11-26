import test from 'node:test'
import assert from 'node:assert/strict'
import { rememberBounded } from '../../lib/bounded-map.js'

test('A2 有界 Map：写入 2001 个键后容量收敛在 2000，且最老键被淘汰', () => {
  const m = new Map()
  for (let i = 0; i < 2001; i += 1) rememberBounded(m, 'k' + i, i)
  assert.equal(m.size, 2000)
  assert.equal(m.has('k0'), false)
  assert.equal(m.has('k1'), true)
  assert.equal(m.has('k2000'), true)
})

test('A2 有界 Map：覆盖已有键不触发淘汰', () => {
  const m = new Map()
  for (let i = 0; i < 2000; i += 1) rememberBounded(m, 'k' + i, i)
  rememberBounded(m, 'k0', 'updated')
  assert.equal(m.size, 2000)
  assert.equal(m.get('k0'), 'updated')
  assert.equal(m.has('k1999'), true)
})

test('A2 有界 Map：正好达到上限时不淘汰；自定义 cap 生效', () => {
  const m = new Map()
  for (let i = 0; i < 2000; i += 1) rememberBounded(m, i, i)
  assert.equal(m.size, 2000)
  assert.equal(m.has(0), true)

  const small = new Map()
  for (let i = 0; i < 4; i += 1) rememberBounded(small, i, i, 2)
  assert.equal(small.size, 2)
  assert.equal(small.has(2), true)
  assert.equal(small.has(3), true)

  // 非 Map 原样返回（调用点无需判空）
  assert.equal(rememberBounded(null, 'a', 1), null)
})

test('A2 有界 Map：LRU 语义——命中刷新后，淘汰的是更久未用的键', () => {
  const m = new Map()
  rememberBounded(m, 'a', 1, 2)
  rememberBounded(m, 'b', 2, 2)
  rememberBounded(m, 'a', 11, 2) // 命中 a → a 变成最近使用
  rememberBounded(m, 'c', 3, 2) // 满 2，淘汰最久未用的 b
  assert.equal(m.size, 2)
  assert.equal(m.has('b'), false)
  assert.equal(m.get('a'), 11)
  assert.equal(m.has('c'), true)
  // 迭代顺序也应是「最近使用在最后」
  assert.deepEqual([...m.keys()], ['a', 'c'])
})
