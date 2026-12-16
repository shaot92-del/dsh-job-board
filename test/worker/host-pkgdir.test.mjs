import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pickLatestTarball } from '../../lib/index.js'

function tmpDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-pkgdir-'))
  test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 清理失败不影响断言 */ } })
  return dir
}

function writeTgz(dir, ver, body = `pkg-${ver}`) {
  const file = path.join(dir, `wfcj-dsh-job-board-${ver}.tgz`)
  fs.writeFileSync(file, body)
  return file
}

// v2.8.0（FIX-03 / FIX-17）：安装包目录的解析与提示。
test('pickLatestTarball：配好目录时读最新的语义化版本，并回 sha256（FIX-03）', () => {
  const dir = tmpDir()
  writeTgz(dir, '9.9.8')
  const want = writeTgz(dir, '9.9.9', 'newest-body')
  writeTgz(dir, '10.0.0-beta.1') // 带后缀的不算发布包，必须被忽略
  const sha = createHash('sha256').update('newest-body').digest('hex')
  const r = pickLatestTarball(dir, { '9.9.9': sha })
  assert.equal(r.ok, true)
  assert.equal(r.version, '9.9.9')
  assert.equal(r.dir, dir)
  assert.equal(r.file, path.basename(want))
  assert.equal(r.sha, createHash('sha256').update('newest-body').digest('hex'))
})

test('pickLatestTarball：没配目录 → pkg-dir-unset + 指向 maintenancePkgDir 的 hint（FIX-03）', () => {
  const r = pickLatestTarball('')
  assert.equal(r.ok, false)
  assert.equal(r.error, 'pkg-dir-unset')
  assert.match(r.hint, /maintenancePkgDir/)
  assert.match(r.hint, /upgrade-worker\.ps1/)
})

test('pickLatestTarball：目录不存在/不可读 → pkg-dir-unreadable + 权限提示（FIX-03）', () => {
  const r = pickLatestTarball(path.join(os.tmpdir(), 'host-pkgdir-does-not-exist-' + Date.now()))
  assert.equal(r.ok, false)
  assert.equal(r.error, 'pkg-dir-unreadable')
  assert.equal(typeof r.hint, 'string')
  assert.ok(r.hint.length > 0)
})

test('pickLatestTarball：目录存在但没有安装包 → pkg-missing + 生成提示（FIX-03）', () => {
  const dir = tmpDir()
  fs.writeFileSync(path.join(dir, 'readme.txt'), 'nothing here')
  const r = pickLatestTarball(dir)
  assert.equal(r.ok, false)
  assert.equal(r.error, 'pkg-missing')
  assert.match(r.hint, /npm pack/)
})


test('pickLatestTarball：拒绝符号链接，且错误不回显绝对路径', (t) => {
  const dir = tmpDir()
  const outside = tmpDir()
  const target = writeTgz(outside, '9.9.9')
  const link = path.join(dir, path.basename(target))
  try { fs.symlinkSync(target, link, 'file') } catch { return t.skip('当前账户不能创建文件符号链接') }
  const r = pickLatestTarball(dir)
  assert.equal(r.ok, false)
  assert.equal(r.error, 'pkg-symlink')
  assert.ok(!JSON.stringify(r).includes(dir))
  assert.ok(!JSON.stringify(r).includes(outside))
})
