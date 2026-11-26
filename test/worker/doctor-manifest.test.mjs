import test from 'node:test'
import assert from 'node:assert/strict'
import { buildManifestCheck } from '../../lib/manifest-check.js'

test('A3 安装清单：校验失败映射为 error，并给半覆盖修复提示', () => {
  const out = buildManifestCheck({
    verify: () => ({ ok: false, problems: ['lib/index.js 指纹不符'], checked: 3 }),
    dir: 'X', fsImpl: {}, version: '2.8.0',
  })
  assert.equal(out.id, 'install-manifest')
  assert.equal(out.level, 'error')
  assert.match(out.message, /指纹不符/)
  assert.match(out.hint, /rollback|重新运行安装包/)
})

test('A3 安装清单：无清单旧版安装映射为 warn', () => {
  const out = buildManifestCheck({
    verify: () => ({ ok: true, problems: ['缺少 install-manifest.json（旧版安装）'], checked: 0 }),
    dir: 'X', fsImpl: {}, version: '2.8.0',
  })
  assert.equal(out.level, 'warn')
  assert.match(out.message, /旧版安装/)
})

test('A3 安装清单：校验通过映射为 info 并带核验文件数；校验器抛错降级为 warn', () => {
  const ok = buildManifestCheck({
    verify: () => ({ ok: true, problems: [], checked: 12 }),
    dir: 'X', fsImpl: {}, version: '2.8.0',
  })
  assert.equal(ok.level, 'info')
  assert.match(ok.message, /12/)

  const boom = buildManifestCheck({
    verify: () => { throw new Error('ENOENT manifest') },
    dir: 'X', fsImpl: {}, version: '2.8.0',
  })
  assert.equal(boom.level, 'warn')
  assert.match(boom.message, /ENOENT manifest/)
})

test('A3 安装清单：三态——校验器返回 null/undefined/非对象时降级 warn，不得误判 error', () => {
  for (const bad of [null, undefined, 'ok', 1, true]) {
    const out = buildManifestCheck({
      verify: () => bad,
      dir: 'X', fsImpl: {}, version: '2.8.0',
    })
    assert.equal(out.level, 'warn', `verify 返回 ${String(bad)} 时应为 warn`)
    assert.doesNotMatch(out.message, /关键文件不匹配/)
  }
  // ok 缺省（无 ok 字段）也不算失败：只有明确的 false 才是 error
  const noOk = buildManifestCheck({
    verify: () => ({ problems: [], checked: 0 }),
    dir: 'X', fsImpl: {}, version: '2.8.0',
  })
  assert.equal(noOk.level, 'info')
})
