import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8');

test('client 审批 UI：按钮、32 位 fp 解析、确认框和路由契约存在', () => {
  assert.ok(source.includes('/api/board/ui/agent-approve'));
  assert.ok(source.includes('批准并执行'));
  assert.match(source, /fp=\(\[0-9a-f\]\{32\}\)/);
  assert.match(source, /window\.confirm\(/);
  assert.ok(source.includes('批准该 agent 任务？'));
  assert.doesNotMatch(source, /useCallback/);
});
