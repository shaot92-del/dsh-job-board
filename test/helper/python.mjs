import { spawnSync } from 'node:child_process';

function probePythonExe(cmd, prefixArgs = [], env = process.env) {
  try {
    const r = spawnSync(
      cmd,
      [...prefixArgs, '-c', 'import sys; print(sys.executable if sys.version_info[0] == 3 else "")'],
      {
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 10000,
      },
    );
    if (r.status === 0) {
      const exe = String(r.stdout || '').trim().split(/\r?\n/).pop() || '';
      if (exe) return exe;
    }
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * 解析本机可用的真实 Python 3 可执行文件路径：
 * 依次尝试 DSH_PYTHON → PYTHON → python/python3 → Windows `py -3`，
 * 自动跳过 WindowsApps 占位 stub（exit 9009）。
 */
export function resolvePythonExe(env = process.env, platform = process.platform) {
  const e = env || {};
  for (const key of ['DSH_PYTHON', 'PYTHON']) {
    const custom = String(e[key] || '').trim();
    if (custom) {
      const resolved = probePythonExe(custom, [], e);
      if (resolved) return resolved;
      return null;
    }
  }
  const candidates = platform === 'win32'
    ? [
        { cmd: 'python', args: [] },
        { cmd: 'python3', args: [] },
        { cmd: 'py', args: ['-3'] },
      ]
    : [
        { cmd: 'python3', args: [] },
        { cmd: 'python', args: [] },
      ];
  for (const cand of candidates) {
    const resolved = probePythonExe(cand.cmd, cand.args, e);
    if (resolved) return resolved;
  }
  return null;
}

export const PYTHON_EXE = resolvePythonExe() || (process.platform === 'win32' ? 'python.exe' : 'python3');
