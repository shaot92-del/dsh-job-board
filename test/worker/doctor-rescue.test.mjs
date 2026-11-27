import test from 'node:test'
import assert from 'node:assert/strict'

import { buildRescueTaskCheck } from '../../lib/index.js'

const json = (v) => JSON.stringify(v)

test('rescue-task：任务不存在 → info（提示怎么布置）', () => {
  const r = buildRescueTaskCheck({ exec: () => json({ exists: false }) })
  assert.equal(r.id, 'rescue-task')
  assert.equal(r.level, 'info')
  assert.match(r.message, /未布置/)
  assert.match(r.hint, /arm-rescue\.ps1/)
})

test('rescue-task：Running 且 lastResult=0 → info', () => {
  const r = buildRescueTaskCheck({
    exec: () => json({ exists: true, state: 'Running', lastResult: 0, lastRun: '2026-11-28 01:00:00' }),
  })
  assert.equal(r.level, 'info')
  assert.match(r.message, /state=Running/)
})

test('rescue-task：Disabled → error', () => {
  const r = buildRescueTaskCheck({ exec: () => json({ exists: true, state: 'Disabled', lastResult: 267011 }) })
  assert.equal(r.level, 'error')
  assert.match(r.message, /Disabled/)
})

test('rescue-task：Ready 且 lastResult 非 0 → warn', () => {
  const r = buildRescueTaskCheck({
    exec: () => json({ exists: true, state: 'Ready', lastResult: -2147024894 }),
  })
  assert.equal(r.level, 'warn')
  assert.match(r.message, /lastResult=-2147024894/)
})

test('rescue-task：查询抛错/超时 → info，不抛异常', () => {
  const r = buildRescueTaskCheck({
    exec: () => {
      throw new Error('spawnSync pwsh ETIMEDOUT')
    },
  })
  assert.equal(r.level, 'info')
  assert.match(r.message, /无法查询看门狗任务/)
})

test('rescue-task：exec 返回对象同样可用', () => {
  const r = buildRescueTaskCheck({ exec: () => ({ exists: true, state: 'Ready', lastResult: 0 }) })
  assert.equal(r.level, 'info')
})

test('rescue-task：Ready + 267011（尚未首次运行）→ info，不是 warn', () => {
  const r = buildRescueTaskCheck({
    exec: () => json({ exists: true, state: 'Ready', lastResult: 267011, nextRun: '2099-01-01 00:00:00' }),
  })
  assert.equal(r.level, 'info')
  assert.match(r.message, /尚未|等待首次/)
})