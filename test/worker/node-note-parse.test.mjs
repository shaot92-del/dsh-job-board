// v2.7.25（安全审计 BLOCKER-2）：面板重启自证读 note 里的 inst —— worker 写的是
// `inst:<id>`，而面板只按 `inst=` 匹配 ⇒ before/after 恒空、verified 永远 false。
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseNodeNote } from '../../lib/index.js';

test('parseNodeNote：worker 写的 inst:<id> 必须解析出来（BLOCKER-2）', () => {
  const r = parseNodeNote('worker:worker-1 stage=maint verb=version ok=1 plugin=2.7.24 inst:worker-1-25200-d9cc');
  assert.equal(r.inst, 'worker-1-25200-d9cc');
  assert.equal(r.plugin, '2.7.24');
});

test('parseNodeNote：老日志 inst=<id> 继续兼容', () => {
  assert.equal(parseNodeNote('inst=worker-1-1').inst, 'worker-1-1');
});

test('parseNodeNote：没有 inst → 空串（不误抓其它字段）', () => {
  assert.equal(parseNodeNote('plugin=2.7.24').inst, '');
});