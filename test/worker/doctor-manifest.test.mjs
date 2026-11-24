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
