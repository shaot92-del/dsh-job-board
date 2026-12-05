import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SRC = readFileSync(resolve(ROOT, 'tools', 'board_server.py'), 'utf8')

test('board_server：单实例锁必须用上下文管理器读，不能裸 open().read()（3.1）', () => {
  assert.doesNotMatch(SRC, /open\(\s*lock_path\s*,\s*"r"/)
  assert.match(SRC, /def read_lock_pid\(/)
  assert.match(SRC, /def _lock_file_handle\(/)
  assert.match(SRC, /with _lock_file_handle\(/)
})

test('board_server：机器别名由 DSH_MACHINE_HOSTNAMES 注入，默认空映射（3.2）', () => {
  assert.match(SRC, /DSH_MACHINE_HOSTNAMES/)
  assert.match(SRC, /GP_BOARD_ALIASES_JSON/)
  assert.match(SRC, /DEFAULT_MACHINE_ALIASES/)
  assert.match(SRC, /DEFAULT_MACHINE_ALIASES = \{\}/)
  assert.match(SRC, /machine_raw\.strip\(\)\.lower\(\)/)
  assert.match(SRC, /host_key in aliases/)
  assert.match(SRC, /DSH_MACHINE_HOSTNAMES is authoritative/)
  assert.match(SRC, /MACHINE_ALIASES = _load_machine_aliases\(\)/)
})

test('board_server：指标/清单心跳走延迟写，后台有 30s flusher（3.3）', () => {
  assert.match(SRC, /def save_state\(immediate: bool = True\)/)
  assert.match(SRC, /_STATE_FLUSH_SEC = 30\.0/)
  assert.match(SRC, /def _state_flusher\(/)
  assert.match(SRC, /def _state_snapshot\(\)/)
  // 快照必须在锁内序列化为不可变字符串，不能把 STATE 引用交给锁外 dump
  assert.match(SRC, /with STATE_LOCK:[\s\S]{0,120}return json\.dumps\(STATE/)
  assert.match(SRC, /def do_metrics[\s\S]*?save_state\(immediate=False\)/)
  assert.match(SRC, /def do_caps[\s\S]*?save_state\(immediate=False\)/)
  // 关键写仍要同步落盘：加载迁移与关闭前 flush
  assert.match(SRC, /flush_state_if_dirty\(\)/)
})

test('board_server：2.7.25 的票据按机器剥离与 ?machine= 过滤必须仍在（回归）', () => {
  assert.match(SRC, /ticket_for_machine/)
  assert.match(SRC, /parse_qs/)
  assert.match(SRC, /maint_ticket/)
})

test('board_server：state 快照用唯一 tmp 名并重试 os.replace（F-05）', () => {
  assert.match(SRC, /os\.urandom\(4\)\.hex\(\)/)
  assert.doesNotMatch(SRC, /tmp = STATE_PATH \+ "\.tmp"/)
  assert.match(SRC, /for i in range\(5\)/)
  assert.match(SRC, /os\.replace\(tmp, STATE_PATH\)/)
})

// v2.8.15（N-02）：500 不能回显异常详情；只给 8 位 hex ref，traceback 写本机 stderr。
test('board_server：500 只回 internal+ref，traceback 写 stderr（N-02）', () => {
  assert.match(SRC, /ref = secrets\.token_hex\(4\)/)
  assert.match(SRC, /print\(f"\[board_server\] internal error ref=\{ref\}", file=sys\.stderr\)/)
  assert.match(SRC, /traceback\.print_exc\(file=sys\.stderr\)/)
  assert.match(SRC, /code, obj = 500, \{"error": "internal", "ref": ref\}/)
  assert.doesNotMatch(SRC, /code, obj = 500, \{"error": f"\{type\(e\)\.__name__\}/)
})

// v2.8.15（P3 裸 PEM）：多行私钥整段替换，与 lib/solo-board.mjs 的规则同步。
test('board_server：裸 PEM 多行规则存在且用 re.S（v2.8.15）', () => {
  assert.match(SRC, /-----BEGIN \[A-Z \]\*PRIVATE KEY-----\.\*\?-----END \[A-Z \]\*PRIVATE KEY-----", re\.S/)
})
