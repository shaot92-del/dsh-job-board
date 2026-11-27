import { spawnSync } from 'node:child_process';

/**
 * Parse YAML text via Python PyYAML (yaml.safe_load).
 * Fails immediately if python or PyYAML is unavailable or if YAML is invalid.
 */
export function parseYamlWithPython(text) {
  // 显式按 UTF-8 解码 stdin：Windows 的 python 默认用系统 ANSI 代码页（简中机器是 cp936），
  // 直接 sys.stdin.read() 会把 UTF-8 中文注释解成 surrogateescape 的孤立代理字符，
  // PyYAML 的 Reader 随即报 "unacceptable character"。
  const script = 'import sys,yaml; yaml.safe_load(sys.stdin.buffer.read().decode("utf-8"))';
  const ret = spawnSync('python', ['-c', script], {
    input: String(text ?? ''),
    encoding: 'utf8',
  });
  if (ret.error) {
    throw new Error(`Failed to run python for YAML validation: ${ret.error.message}`);
  }
  if (ret.status !== 0) {
    throw new Error(`PyYAML validation failed (exit ${ret.status}): ${ret.stderr || ret.stdout}`);
  }
  return true;
}
