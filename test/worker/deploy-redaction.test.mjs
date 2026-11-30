import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const REDACTORS = [
  'scripts/deploy/fix-allowlist.ps1',
  'scripts/deploy/repair-team-block.ps1',
  'scripts/deploy/install-agent-worker.ps1',
  'scripts/set-team-config.ps1',
]
const SECRET_FIXTURE = [
  'SECRET-SET-TEAM-A',
  'SECRET-REPAIR-A',
  'SECRET-INSTALL-A',
]

function extractRedactor(source, file) {
  const start = source.indexOf('# v2.8.17（F-03）')
  assert.notEqual(start, -1, `${file}: Redact-YamlLine missing`)
  const marker = '# END v2.8.17 REDACTOR'
  const end = source.indexOf(marker, start)
  assert.notEqual(end, -1, `${file}: redactor end marker missing`)
  return source.slice(start, end + marker.length)
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

function runPwsh(script, args, env, timeout = 25000) {
  return spawnSync('pwsh', ['-NoProfile', '-File', script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout,
  })
}

test('F-03：四个 PowerShell 脚本的相同状态机覆盖列表缩进、indicator 与引号 key', (t) => {
  const probe = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8' })
  if (probe.error && probe.error.code === 'ENOENT') return t.skip('pwsh unavailable')
  assert.equal(probe.status, 0, probe.stderr || probe.stdout)

  const snippets = REDACTORS.map((file) => {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8')
    return extractRedactor(source, file)
  })

  const secrets = [
    'SECRET-PLAIN-INDICATOR',
    'SECRET-FOLDED-INDICATOR',
    'SECRET-LIST-8SPACE',
    'SECRET-QUOTED-KEY',
  ]
  const lines = [
    'token: |2-',
    `  ${secrets[0]}`,
    'password: >-',
    `  ${secrets[1]}`,
    '  - token: |',
    `        ${secrets[2]}`,
    '"token": | # quoted key',
    `  ${secrets[3]}`,
    '- token: INLINE_SECRET',
  ]
  const harness = [
    snippets[0],
    '$lines = @(',
    ...lines.map((line) => `  ${psQuote(line)}`),
    ')',
    'Redact-YamlText $lines',
  ].join('\n')
  const problems = []
  for (const file of REDACTORS) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-redactor-f03-'))
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
    const script = path.join(temp, 'run.ps1')
    fs.writeFileSync(script, harness, 'utf8')
    const result = spawnSync('pwsh', ['-NoProfile', '-File', script], { encoding: 'utf8', timeout: 15000 })
    if (result.status !== 0) {
      problems.push(`${file} PowerShell failed: ${result.stderr}\n${result.stdout}`)
      continue
    }
    for (const secret of [...secrets, 'INLINE_SECRET']) {
      if (result.stdout.includes(secret)) problems.push(`${file} leaked ${secret}:\n${result.stdout}`)
    }
    if (!result.stdout.includes('<redacted>')) problems.push(`${file} emitted no redaction marker`)
  }
  assert.deepEqual(problems, [], problems.join('\n\n'))
  for (const snippet of snippets.slice(1)) assert.equal(snippet, snippets[0], '四份脱敏实现必须逐字一致')
})

test('F-03：set-team-config DryRun 脱敏且写盘保留块值', (t) => {
  const probe = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8' })
  if (probe.error && probe.error.code === 'ENOENT') return t.skip('pwsh unavailable')
  assert.equal(probe.status, 0, probe.stderr || probe.stdout)
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'set-team-f03-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const home = path.join(temp, 'home')
  const profile = path.join(home, '.dsh', 'profiles', 'desktop')
  fs.mkdirSync(profile, { recursive: true })
  const patch = path.join(profile, 'cordis.patch.yml')
  fs.writeFileSync(patch, [
    '- id: team',
    '  config:',
    "    boardUrl: 'http://127.0.0.1:8965'",
    "    machine: 'm1'",
    "    token: 'OLD'",
    '    worker:',
    '      env:',
    '        token: |2-',
    `          ${SECRET_FIXTURE[0]}`,
    '        password: >-',
    '          SECRET-SET-TEAM-B',
    '',
  ].join('\n'), 'utf8')
  const script = path.join(ROOT, 'scripts', 'set-team-config.ps1')
  const env = { USERPROFILE: home, TEMP: temp, TMP: temp }
  const dry = runPwsh(script, ['-Profile', 'desktop', '-Token', 'NEW_TOKEN', '-DryRun'], env)
  assert.equal(dry.status, 0, `${dry.stderr}\n${dry.stdout}`)
  for (const secret of [...SECRET_FIXTURE.slice(0, 1), 'SECRET-SET-TEAM-B']) assert.ok(!dry.stdout.includes(secret))

  const write = runPwsh(script, ['-Profile', 'desktop', '-Token', 'NEW_TOKEN'], env)
  assert.equal(write.status, 0, `${write.stderr}\n${write.stdout}`)
  const after = fs.readFileSync(patch, 'utf8')
  assert.ok(after.includes(SECRET_FIXTURE[0]) && after.includes('SECRET-SET-TEAM-B'))
})

test('F-03：install-agent-worker DryRun 脱敏且写盘保留块值', (t) => {
  const probe = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8' })
  if (probe.error && probe.error.code === 'ENOENT') return t.skip('pwsh unavailable')
  assert.equal(probe.status, 0, probe.stderr || probe.stdout)
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'install-agent-f03-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const home = path.join(temp, 'home')
  const profile = path.join(home, '.dsh', 'profiles', 'desktop')
  fs.mkdirSync(profile, { recursive: true })
  const patch = path.join(profile, 'cordis.patch.yml')
  fs.writeFileSync(patch, [
    '- id: team',
    '  config:',
    "    boardUrl: 'http://127.0.0.1:8965'",
    "    machine: 'm1'",
    "    token: 'PROFILE_TOKEN'",
    '    worker:',
    '      env:',
    '        token: |2-',
    `          ${SECRET_FIXTURE[2]}`,
    '        password: >-',
    '          SECRET-INSTALL-B',
    '        - token: |',
    '            SECRET-INSTALL-LIST',
    '',
  ].join('\n'), 'utf8')
  const script = path.join(ROOT, 'scripts', 'deploy', 'install-agent-worker.ps1')
  const env = { USERPROFILE: home, TEMP: temp, TMP: temp }
  const args = ['-ProfileDir', profile, '-SkipPackage', '-CwdRoot', temp, '-DryRun']
  const dry = runPwsh(script, args, env)
  assert.equal(dry.status, 0, `${dry.stderr}\n${dry.stdout}`)
  for (const secret of [SECRET_FIXTURE[2], 'SECRET-INSTALL-B', 'SECRET-INSTALL-LIST']) {
    assert.ok(!dry.stdout.includes(secret), `stdout leaked ${secret}`)
  }

  const write = runPwsh(script, args.filter((arg) => arg !== '-DryRun'), env)
  assert.equal(write.status, 0, `${write.stderr}\n${write.stdout}`)
  const after = fs.readFileSync(patch, 'utf8')
  for (const secret of [SECRET_FIXTURE[2], 'SECRET-INSTALL-B', 'SECRET-INSTALL-LIST']) {
    assert.ok(after.includes(secret), `write removed original ${secret}`)
  }
})

test('F-03：repair-team-block 报告/预览不回显并且写盘保留现有块值', (t) => {
  const probe = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8' })
  if (probe.error && probe.error.code === 'ENOENT') return t.skip('pwsh unavailable')
  assert.equal(probe.status, 0, probe.stderr || probe.stdout)
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-team-f03-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const home = path.join(temp, 'home')
  const profile = path.join(home, '.dsh', 'profiles', 'desktop')
  const teamConfig = path.join(home, '.dsh', 'dsh-team')
  fs.mkdirSync(profile, { recursive: true })
  fs.mkdirSync(teamConfig, { recursive: true })
  const patch = path.join(profile, 'cordis.patch.yml')
  fs.writeFileSync(patch, [
    'plugins:',
    '  - id: unrelated',
    '    config:',
    '      token: |2-',
    `        ${SECRET_FIXTURE[1]}`,
    '      env:',
    '        - "token": | # quoted list key',
    '            SECRET-REPAIR-LIST',
    '',
  ].join('\n'), 'utf8')
  fs.writeFileSync(path.join(teamConfig, 'config.json'), JSON.stringify({
    boardUrl: 'http://127.0.0.1:8965',
    machine: 'm1',
    token: 'SAVED_TEAM_TOKEN_SENTINEL',
  }), 'utf8')
  const script = path.join(ROOT, 'scripts', 'deploy', 'repair-team-block.ps1')
  const env = { USERPROFILE: home, TEMP: temp, TMP: temp, LOCALAPPDATA: path.join(home, 'AppData', 'Local') }
  const run = (dryRun) => runPwsh(script, ['-ProfileDir', profile, ...(dryRun ? ['-DryRun'] : [])], env)
  const dry = run(true)
  assert.equal(dry.status, 0, `${dry.stderr}\n${dry.stdout}`)
  assert.ok(!dry.stdout.includes(SECRET_FIXTURE[1]) && !dry.stdout.includes('SECRET-REPAIR-LIST'))
  assert.ok(!dry.stdout.includes('SAVED_TEAM_TOKEN_SENTINEL'))
  const reportDirs = fs.readdirSync(temp).filter((name) => /^repair-team-/.test(name))
  assert.ok(reportDirs.length, 'repair script must write its %TEMP% report')
  const report = fs.readFileSync(path.join(temp, reportDirs.sort().at(-1), 'report.txt'), 'utf8')
  assert.ok(!report.includes(SECRET_FIXTURE[1]) && !report.includes('SECRET-REPAIR-LIST'))
  assert.ok(!report.includes('SAVED_TEAM_TOKEN_SENTINEL'))

  const write = run(false)
  assert.equal(write.status, 0, `${write.stderr}\n${write.stdout}`)
  const after = fs.readFileSync(patch, 'utf8')
  assert.ok(after.includes(SECRET_FIXTURE[1]) && after.includes('SECRET-REPAIR-LIST'))
})
