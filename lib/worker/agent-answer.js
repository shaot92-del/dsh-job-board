/**
 * agent-answer.js —— 从 worker 回写的 note 里提取模型回答。
 *
 * 背景：agent 任务完成时，worker 把回答放在 note 的 `answer="…"` 段
 * （agent-runner.js）。而面板快照为了控制体积，把 note 截到 120 字，
 * 回答经常正好落在截断之后 —— 用户看到「完成」却看不到答案（2.8.17 实测）。
 *
 * 这里在截断之前先把回答单独抠出来，快照里作为 `answer` 字段下发；
 * 面板详情直接渲染它，不再依赖 note 的剩余长度。
 */
const ANSWER_RE = /answer="([\s\S]*)"\s*$/

/**
 * @param {unknown} note 板子任务的 note 原文
 * @returns {string} 提取到的回答（可能为空串）
 */
export function extractAgentAnswer(note) {
  const text = typeof note === 'string' ? note : ''
  if (!text) return ''
  const m = text.match(ANSWER_RE)
  if (!m) return ''
  return String(m[1] || '').trim()
}
