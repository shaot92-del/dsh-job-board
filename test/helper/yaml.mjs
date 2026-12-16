import { spawnSync } from 'node:child_process';

/**
 * Parse YAML text via Python PyYAML (yaml.safe_load).
 *
 * 解释器解析策略（P2 修复）：
 *   不再硬编码 'python'，而是按候选顺序逐个探测
 *     [process.env.PYTHON, 'python', (win ? 'py' : null), 'python3']
 *   取第一个「可执行且 `import yaml` 成功」的解释器。
 *   - 全部不可用 / 无 PyYAML 时，抛出带 `code='PYTHON_UNAVAILABLE'` 的错误，供调用方 skip；
 *   - YAML 文本非法时，仍抛出普通 Error（不当成环境缺失）。
 *
 * 显式按 UTF-8 解码 stdin：Windows 的 python 默认用系统 ANSI 代码页（简中机器是 cp936），
 * 直接 sys.stdin.read() 会把 UTF-8 中文注释解成 surrogateescape 的孤立代理字符，
 * PyYAML 的 Reader 随即报 "unacceptable character"。
 *
 * @param {string} text YAML 文本
 * @returns {true} 校验通过时返回 true
 */

const IS_WIN = process.platform === 'win32';

// 探测结果缓存：{ ok:boolean, exe:string|null, tried:string[] } | undefined
let probeResult;

/** 返回按优先级排列的解释器候选列表（去空）。 */
function candidateInterpreters() {
  return [process.env.PYTHON, 'python', IS_WIN ? 'py' : null, 'python3'].filter(Boolean);
}

/** 探测单个解释器：可执行且 `import yaml` 成功才算可用。 */
function probeInterpreter(exe) {
  const r = spawnSync(exe, ['-c', 'import yaml'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });
  if (r.error) return false;
  return r.status === 0;
}

/** 惰性解析一次可用解释器并缓存结果。 */
function resolveInterpreter() {
  if (probeResult) return probeResult;
  const tried = [];
  for (const exe of candidateInterpreters()) {
    tried.push(exe);
    if (probeInterpreter(exe)) {
      probeResult = { ok: true, exe, tried };
      return probeResult;
    }
  }
  probeResult = { ok: false, exe: null, tried };
  return probeResult;
}

/**
 * 判断错误是否为「Python + PyYAML 环境缺失」。
 *
 * 调用方在 `parseYamlWithPython(...)` 外层捕获错误后用它区分：
 *   - true  → 环境确实没有可用的 Python/PyYAML，用例应显式 t.skip()（skip 可见，避免假绿）；
 *   - false → 其它错误（尤其 YAML 文本非法），必须照常抛出，绝不能吞成 skip。
 *
 * @param {unknown} err 捕获到的错误
 * @returns {boolean}
 */
export function isPythonUnavailable(err) {
  return Boolean(err) && err.code === 'PYTHON_UNAVAILABLE';
}

/** 构造「环境缺失」错误：带 code='PYTHON_UNAVAILABLE'，调用方据此 skip。 */
function pythonUnavailableError(detail, tried) {
  const list = tried && tried.length ? tried.join(', ') : '(none)';
  const err = new Error(
    `Python + PyYAML 不可用，无法校验 YAML：${detail}。已尝试解释器：${list}。` +
      '请设置 PYTHON 环境变量指向带 PyYAML 的解释器，或安装 PyYAML。',
  );
  err.code = 'PYTHON_UNAVAILABLE';
  return err;
}

export function parseYamlWithPython(text) {
  const probe = resolveInterpreter();
  if (!probe.ok) {
    throw pythonUnavailableError('未找到可执行且能 import yaml 的 Python 解释器', probe.tried);
  }

  const script = 'import sys,yaml; yaml.safe_load(sys.stdin.buffer.read().decode("utf-8"))';
  const ret = spawnSync(probe.exe, ['-c', script], {
    input: String(text ?? ''),
    encoding: 'utf8',
    windowsHide: true,
  });

  if (ret.error) {
    // 探测阶段可用、真正调用时却起不来：视作环境缺失（可跳过），而非 YAML 非法。
    throw pythonUnavailableError(`调用 ${probe.exe} 失败：${ret.error.message}`, [probe.exe]);
  }
  if (ret.status !== 0) {
    // 解释器正常但校验返回非 0 —— YAML 文本非法（或 PyYAML 报错），抛普通错误。
    throw new Error(`PyYAML validation failed (exit ${ret.status}): ${ret.stderr || ret.stdout}`);
  }
  return true;
}
