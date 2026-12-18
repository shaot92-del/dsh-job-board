import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

function validateReadmeReleaseSync(readmeText, version) {
  const errors = [];
  const escapedVer = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const expectedRecentHeading = `## 最近更新（v${version}）`;
  const headingRe = new RegExp(`^##\\s+最近更新（v${escapedVer}）\\s*$`, 'm');
  const headingMatch = headingRe.exec(readmeText);
  if (!headingMatch) {
    errors.push(`README.md 缺少当前版本区块标题：${expectedRecentHeading}`);
  } else {
    const afterHeading = readmeText.slice(headingMatch.index + headingMatch[0].length);
    const nextSectionIdx = afterHeading.search(/\n##\s+/);
    const sectionBody = nextSectionIdx >= 0 ? afterHeading.slice(0, nextSectionIdx) : afterHeading;

    // 统计非空、非纯链接的实质更新条目数（要求 >= 5 条，防止空区块或空话蒙混）
    const bullets = sectionBody
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^-\s+\S/.test(l))
      .filter((l) => !/^-\s+\[[^\]]+\]\(https?:\/\/[^)]+\)\s*$/.test(l));
    if (bullets.length < 5) {
      errors.push(`「最近更新」区块至少需要 5 条实质更新条目，当前仅有 ${bullets.length} 条`);
    }

    if (!/https:\/\/github\.com\/[^/\s)]+\/[^/\s)]+\/blob\/[^)\s]*CHANGELOG\.md/.test(sectionBody)) {
      errors.push('「最近更新」区块缺少指向 CHANGELOG.md 的绝对 https 链接');
    }
    const releaseLinkRe = new RegExp(
      `https://github\\.com/[^/\\s)]+/[^/\\s)]+/releases/tag/v${escapedVer}\\b`,
    );
    if (!releaseLinkRe.test(sectionBody)) {
      errors.push(`「最近更新」区块缺少指向 GitHub Release v${version} 的绝对 https 链接`);
    }
  }

  // 检查全部标题：除「## 最近更新（v<当前版本>）」外，不得出现任何发布版本标签
  let inFence = false;
  const lines = readmeText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^```/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const trimmed = line.trim();
    if (/^#{1,6}\s+/.test(trimmed)) {
      if (trimmed === expectedRecentHeading) continue;
      if (/\bv\d+\.\d+(?:\.\d+)?\b/i.test(trimmed) || /[（(]\s*v?\d+\.\d+/i.test(trimmed)) {
        errors.push(`README.md:${i + 1} 标题含禁止的发布版本标签：${trimmed}`);
      }
    }
    // 禁止行首加粗历史公告段（如 **v2.7.0 起...**、**写通道首次使用（v2.8.0 分步）**）
    if (/^\*\*(?:v?\d+\.\d+(?:\.\d+)?\s*起|[^*]*[（(]\s*v?\d+\.\d+)/i.test(trimmed)) {
      errors.push(`README.md:${i + 1} 存在禁止的行首历史版本公告段：${trimmed}`);
    }
  }

  return errors;
}

test('DOC-README-01: README.md 最近更新区块与 package.json 当前版本同步且含 CHANGELOG/Release 链接', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version = String(pkg.version || '').trim();
  assert.ok(version, 'package.json 必须有非空 version');
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const errors = validateReadmeReleaseSync(readme, version);
  assert.deepEqual(errors, [], errors.join('\n'));
  // 明确确认已知旧版本化标题已全部移除
  assert.equal(/^##\s+架构[（(]v/m.test(readme), false, '不得残留「## 架构（v…」');
  assert.equal(/^###\s+副机模式[（(]v/m.test(readme), false, '不得残留「### 副机模式（v…」');
  assert.equal(/^###\s+维护通道[（(]v/m.test(readme), false, '不得残留「### 维护通道（v…」');
});

test('DOC-README-02: 版本升级未同步、任意版本化标题或行首历史公告段均被严格拦截', () => {
  const badReadme = [
    '# dsh-job-board',
    '',
    '## 最近更新（v2.10.2）',
    '- [CHANGELOG.md](https://github.com/shaot92-del/dsh-job-board/blob/main/CHANGELOG.md)',
    '- [Release](https://github.com/shaot92-del/dsh-job-board/releases/tag/v2.10.2)',
    '',
    '## 架构（v2.9.5）',
    '### 副机模式（v2.6.0，原 dsh-job-worker 并入）',
    '### 维护通道（v2.6.12，只读）',
    '**v2.7.0 起的行为变更（从旧版升级请先读这段）**',
    '**写通道首次使用（v2.8.0 分步）**',
  ].join('\n');

  const errors = validateReadmeReleaseSync(badReadme, '2.10.3');
  assert.ok(errors.some((e) => e.includes('## 最近更新（v2.10.3）')), `应捕获版本未同步：${errors.join('; ')}`);
  assert.ok(errors.some((e) => e.includes('## 架构（v2.9.5）')), `应捕获旧架构标题：${errors.join('; ')}`);
  assert.ok(errors.some((e) => e.includes('### 副机模式（v2.6.0')), `应捕获旧副机模式标题：${errors.join('; ')}`);
  assert.ok(errors.some((e) => e.includes('### 维护通道（v2.6.12')), `应捕获旧维护通道标题：${errors.join('; ')}`);
  assert.ok(errors.some((e) => e.includes('**v2.7.0 起的行为变更')), `应捕获行首历史公告段：${errors.join('; ')}`);
  assert.ok(errors.some((e) => e.includes('**写通道首次使用（v2.8.0')), `应捕获加粗版本分步标题：${errors.join('; ')}`);

  // 同版本但实质条目不足 5 条 -> 必须报错
  const sparseReadme = [
    '# dsh-job-board',
    '',
    '## 最近更新（v2.10.2）',
    '- 仅有一条摘要',
    '- [CHANGELOG.md](https://github.com/shaot92-del/dsh-job-board/blob/main/CHANGELOG.md)',
    '- [Release](https://github.com/shaot92-del/dsh-job-board/releases/tag/v2.10.2)',
    '',
    '## 架构',
  ].join('\n');
  const sparseErrors = validateReadmeReleaseSync(sparseReadme, '2.10.2');
  assert.ok(sparseErrors.some((e) => e.includes('至少需要 5 条实质更新条目')), `应拦截条目不足：${sparseErrors.join('; ')}`);
});

test('DOC-README-03: 文档事实边界锁（维护通道只读/写子进程边界、allowUntrustedPackages 例外、文件魔数 MIME、桌宠主题范围）', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');

  // 1) 维护通道安全边界必须限定只读动词免票/不 spawn，并说明 upgrade/restart 启动子进程
  assert.match(readme, /只读动词安全边界/, 'README 维护通道安全边界必须明确限定于只读动词');
  assert.match(readme, /upgrade.*restart.*子进程|restart.*upgrade.*子进程/, 'README 必须明确说明 upgrade/restart 会启动子进程');

  // 2) upgrade 白名单必须说明 allowUntrustedPackages: true 显式绕过例外
  assert.match(readme, /allowUntrustedPackages:\s*true/, 'README 必须准确说明 allowUntrustedPackages: true 显式绕过例外');

  // 3) 桌宠立绘 MIME 必须准确写为按文件魔数探测（不得写“按扩展名返回对应 MIME”）
  assert.match(readme, /文件魔数/, 'README 必须准确说明桌宠立绘按文件魔数探测 MIME');
  assert.match(changelog, /文件魔数/, 'CHANGELOG v2.10.2 必须准确说明桌宠立绘按文件魔数探测 MIME');
  const badMimeRe = /按(?:真实文件)?扩展名返回对应\s*MIME/;
  assert.equal(badMimeRe.test('按扩展名返回对应 MIME'), true, '负向正则自身必须命中含空格旧措辞');
  assert.equal(badMimeRe.test('按真实文件扩展名返回对应 MIME'), true, '负向正则自身必须命中带「真实文件」旧措辞');
  assert.equal(badMimeRe.test(readme), false, 'README 不得宣称按扩展名返回 MIME');
  assert.equal(badMimeRe.test(changelog), false, 'CHANGELOG 不得宣称按扩展名返回 MIME');

  // 4) 不得过度宣称收起悬浮条(.dsbp-strip)跟随主题
  assert.equal(/气泡与收起态标签跟随主题/.test(readme), false, 'README 不得过度宣称收起态悬浮条跟随主题');
  assert.equal(/修复收起态标签浅色主题样式/.test(changelog), false, 'CHANGELOG 不得过度宣称修复收起态悬浮条浅色样式');
});
