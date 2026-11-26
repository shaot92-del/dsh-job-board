/**
 * 有界 Map 写入器（v2.8.0 · A2，v2.8.1 改为 LRU）。
 *
 * Host 进程里有几张按 taskId 记的长驻 Map（远程归属、回绑退避、派工退避…）。
 * 它们只在任务成功收尾时才删键，失败/丢失的任务会永久留在表里 —— 长跑几周就是一个
 * 只涨不缩的内存池。容量满且是全新键时先删最久未使用的键，再写入。
 *
 * LRU 而不是 FIFO：这些表的访问模式里「还在跑的任务」会被反复读写，而已经收尾/丢失的
 * 任务只留在表里占位。按插入序淘汰会把热键挤掉，按最近使用序淘汰才是对的。
 * 命中已有键时先删再写（Map 的迭代序因此变成「最近使用在最后」）。
 *
 * @param {Map} map 目标 Map（非 Map 原样返回，便于调用点不必判空）
 * @param {any} key 键
 * @param {any} value 值
 * @param {number} [cap=2000] 容量上限
 * @returns {Map} 同一个 map
 */
export function rememberBounded(map, key, value, cap = 2000) {
  if (!map || typeof map.set !== 'function' || typeof map.delete !== 'function') return map
  const n = Number(cap)
  const limit = Math.max(1, Number.isFinite(n) ? Math.floor(n) : 2000)
  if (map.has(key)) {
    map.delete(key)
  } else if (map.size >= limit) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, value)
  return map
}
