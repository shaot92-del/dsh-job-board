/**
 * 有界 Map 写入器（v2.8.0 · A2）。
 *
 * Host 进程里有几张按 taskId 记的长驻 Map（远程归属、回绑退避、派工退避…）。
 * 它们只在任务成功收尾时才删键，失败/丢失的任务会永久留在表里 —— 长跑几周就是一个
 * 只涨不缩的内存池。这里用 Map 迭代器顺序（插入序）做 FIFO 淘汰：容量满且是全新键时
 * 先删最老的键，再写入。
 *
 * 只淘汰「新键」场景：覆盖已有键不会触发淘汰（否则热键会被自己挤掉）。
 *
 * @param {Map} map 目标 Map（非 Map 原样返回，便于调用点不必判空）
 * @param {any} key 键
 * @param {any} value 值
 * @param {number} [cap=2000] 容量上限
 * @returns {Map} 同一个 map
 */
export function rememberBounded(map, key, value, cap = 2000) {
  if (!map || typeof map.set !== 'function' || typeof map.delete !== 'function') return map
  const limit = Math.max(1, Number(cap) || 2000)
  if (map.size >= limit && !map.has(key)) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, value)
  return map
}
