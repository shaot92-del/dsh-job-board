// R-11（P2）：面板五项（R4–R8）守护测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');

test('R-11-R4/R5：行内「打回」排除 failed 且带 confirm 确认与 title', () => {
  const detailIdx = SRC.indexOf("'打回并留原因'");
  assert.ok(detailIdx > 0, '应存在详情区「打回并留原因」按钮');
  const doneIdx = SRC.indexOf("'完成',", detailIdx);
  assert.ok(doneIdx > 0, '应存在行内「完成」按钮');
  const idx = SRC.indexOf("'打回',", doneIdx);
  assert.ok(idx > 0, '应存在行内「打回」按钮');
  const slice = SRC.slice(doneIdx, idx + 40);
  assert.match(slice, /t\.status\s*!==\s*'failed'/, '行内「打回」条件必须排除 failed 状态');
  assert.match(slice, /window\.confirm\(['"]确认打回？任务会标记为 blocked 并停止执行['"]\)/, '行内「打回」必须先弹 window.confirm');
  assert.match(slice, /title:/, '行内「打回」应保留 title');
});

test('R-11-R6：打回备注 placeholder 明确必填，且 act(blocked) 校验非空原因', () => {
  assert.ok(SRC.includes("placeholder: '产物路径（交付可空）'"), '产物路径 placeholder 应改为「产物路径（交付可空）」');
  assert.ok(SRC.includes("placeholder: '打回原因（打回必填，交付可空）'"), '备注 placeholder 应改为「打回原因（打回必填，交付可空）」');
  const actStart = SRC.indexOf('const act = async (kind, task, extra) => {');
  assert.ok(actStart > 0);
  const actBody = SRC.slice(actStart, actStart + 1800);
  assert.match(actBody, /kind === 'blocked'[\s\S]{0,120}\.trim\(\)/, 'act(blocked) 前必须校验原因非空');
  assert.ok(actBody.includes("setNetErr('打回必须填写原因')"), '原因为空时必须 setNetErr(\'打回必须填写原因\')');
});

test('R-11-R7：首屏 data === null && !error 显示「加载中…」', () => {
  const idx = SRC.indexOf('const emptyText = error');
  assert.ok(idx > 0);
  const slice = SRC.slice(idx, idx + 400);
  assert.match(slice, /data === null[\s\S]{0,40}'加载中…'/, '首屏 data === null 时应显示「加载中…」');
});

test('R-11-R8：act 失败与异常提示均保留 hint', () => {
  const actStart = SRC.indexOf('const act = async (kind, task, extra) => {');
  assert.ok(actStart > 0);
  const actBody = SRC.slice(actStart, actStart + 2000);
  assert.match(actBody, /out\.hint\s*\?/, '操作失败提示应拼接 out.hint');
  assert.match(actBody, /e && e\.hint\s*\?/, '操作异常提示应拼接 e.hint');
});
