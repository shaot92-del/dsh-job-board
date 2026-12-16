import test from 'node:test'
import assert from 'node:assert/strict'

import { extractAgentAnswer } from '../../lib/worker/agent-answer.js'

test('agent-answer：从 note 的 answer="…" 段提取回答', () => {
  const note = 'worker:worker-1 inst:worker-1/1-abcdef12 stage=agent allow=any preset=standard budget=1/20 text=5ch answer="1+1=2"'
  assert.equal(extractAgentAnswer(note), '1+1=2')
})

test('agent-answer：回答里含引号/换行时取到结尾前的整段', () => {
  const note = 'x text=9ch answer="他说："好"\n第二行"'
  assert.equal(extractAgentAnswer(note), '他说："好"\n第二行')
})

test('agent-answer：没有 answer 段返回空串', () => {
  assert.equal(extractAgentAnswer('worker:worker-1 stage=agent text=0ch no-text'), '')
  assert.equal(extractAgentAnswer(''), '')
})

test('agent-answer：非字符串输入返回空串（不抛）', () => {
  assert.equal(extractAgentAnswer(null), '')
  assert.equal(extractAgentAnswer(undefined), '')
  assert.equal(extractAgentAnswer(42), '')
})
