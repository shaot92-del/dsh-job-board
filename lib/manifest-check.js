/**
 * doctor 的安装完整性诊断项（v2.8.0 · A3）。
 *
 * 抽成独立模块的原因有两个：
 * 1. `lib/index.js` 已经在第 44 行 `import { verifyInstall }`，启动自检也在用它；
 *    若在 doctor 的 handler 里再写一条 import，ESM 会因重复声明直接崩（SyntaxError）。
 * 2. doctor 的映射逻辑（ok=false → error、无清单 → warn、干净 → info）可以脱离 HTTP
 *    单测：`buildManifestCheck({ verify })` 注入假校验器即可覆盖三个分支。
 */
import { verifyInstall } from './install-manifest.js'

/**
 * @param {object} [opts]
 * @param {Function} [opts.verify=verifyInstall] 校验器（单测注入）
 * @param {string} opts.dir 包根目录
 * @param {object} opts.fsImpl fs 实现（单测注入）
 * @param {string} opts.version 运行中的版本号
 * @returns {{ id: string, level: 'info'|'warn'|'error', message: string, hint: string }}
 */
export function buildManifestCheck({ verify = verifyInstall, dir, fsImpl, version } = {}) {
  try {
    const chk = verify({ dir, fsImpl, packageVersion: version }) || {}
    if (!chk.ok) {
      return {
        id: 'install-manifest',
        level: 'error',
        message: '安装完整性异常：' + (chk.problems && chk.problems[0] ? chk.problems[0] : '关键文件不匹配'),
        hint: '检测到半覆盖或混合树安装，请重新运行安装包覆盖或执行 rollback 脚本',
      }
    }
    if (chk.problems && chk.problems.length) {
      return {
        id: 'install-manifest',
        level: 'warn',
        message: '安装清单提示：' + chk.problems[0],
        hint: '旧版安装无 manifest 清单，升级到新版后将自动具备完整校验',
      }
    }
    return {
      id: 'install-manifest',
      level: 'info',
      message: '安装完整性正常（已抽样核验 ' + (chk.checked || 0) + ' 个核心文件指纹）',
      hint: '',
    }
  } catch (e) {
    return {
      id: 'install-manifest',
      level: 'warn',
      message: '安装清单检查执行失败: ' + String((e && e.message) || e),
      hint: '',
    }
  }
}
