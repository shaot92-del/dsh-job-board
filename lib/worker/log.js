// 统一日志：白名单式脱敏 + 环形缓冲。
//
// 两条硬要求（handoff §3.3）：
//   · 永不打印 token —— 连日志行里出现的 token 子串都要打码；
//   · 错误文本里的路径/用户名要打码（%USERPROFILE% 替换），避免写进 board note
//     之后泄露到看板 UI。
//
// 环形缓冲存在内存里，worker_status 工具可以直接回看最近 N 行——副机上没有
// 终端可翻日志时，这是唯一的事后现场。

const LEVELS = ['debug', 'info', 'warn', 'error'];

/**
 * v2.10.3（SEC-03）：内置凭证模式 —— 与 tools/board_server.py 的 `_SECRET_RULES`、
 * lib/solo-board.mjs 的 `REDACT_RULES` 同源（Python 侧是权威，三处改动要同步）。
 *
 * 这些规则**不可关闭**：即使调用方没传 secrets（worker.js / exec-runner.js /
 * agent-runner.js / maintenance.js 的 mask 只带 config.token），也必须兜住日志里
 * 出现的 JWT / Bearer / AWS / Slack 等凭证形态。Authorization 规则必须最前整体替换，
 * 否则后面的通用 key=value 规则只吃掉 "Bearer" 而把真实 token 留在原地。
 */
export const SECRET_PATTERNS = [
  // Authorization 任意 scheme（Bearer/Basic/Token/ApiKey/Custom/...）或裸值，必须最前整体替换
  /(\bauthorization["']?[ \t]*[:=][ \t]*["']?)(?:(?:[A-Za-z][A-Za-z0-9._-]{0,31}[ \t]+(?!(?:set-cookie|cookie|x-board-token|x-board-ui-session|authorization)\b))?(?:(?:[A-Za-z0-9._-]+(?:[ \t]+=[ \t]*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s'",;}]+)|=[ \t]*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')|=[^\s'",;}]+))|(?:[A-Za-z0-9._-]+:[ \t]*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s'",;}]+))|(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s'",;}]+))(?:(?:[ \t]*,?[ \t]*)(?!(?:set-cookie|cookie|x-board-token|x-board-ui-session|authorization)\b)[A-Za-z0-9._-]+(?:[ \t]+=[ \t]*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s'",;}]+)|=[ \t]*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')|=[^\s'",;}]+))*)/gi,
  /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
  /nt_[0-9a-fA-F]{32}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /sk-[A-Za-z0-9_-]{20,}/g,
  /AQ\.[A-Za-z0-9_-]{30,}/g,
  /MC4CAQAwBQYDK2Vw[A-Za-z0-9+/=]{40,}/g,
  /(?:--token|-token)\s+['"]?[^\s'",;}]+/gi,
  /(\b(?:private[_-]?key(?:b64)?|x-board-token|x-board-ui-session|session[_-]?token|session[_-]?id|nodetoken|node_token|access_token|api[_-]?key|token|secret|password|boardToken|workerToken|agentToken)\b\s*['"]?\s*[:=]\s*['"]?)[^\s'",;}]+/gi,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /(\baws_secret_access_key\b["']?[ \t]*[:=][ \t]*["']?)[^\s'",;}]+/gi,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /glpat-[A-Za-z0-9_-]{20,}/g,
  /npm_[A-Za-z0-9]{36}/g,
  /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/g,
  /:\/\/[^/\s:@]+:[^/\s@]+@/g,
  /((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?[ \t]*[:=][ \t]*["']?)[^\s,'";}]{6,}/gi,
  /(\bpwd["']?[ \t]*[:=][ \t]*["']?)[^\s,'";}]{6,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

/**
 * 把文本里出现的秘密与家目录打码。
 * @param {unknown} text
 * @param {{ secrets?: string[], home?: string }} [opts]
 * @returns {string}
 */
export function maskText(text, opts = {}) {
  let out = String(text ?? '');
  // v2.10.3（SEC-03）：内置凭证模式先于字面 secret 替换执行（即使 secrets 为空也生效）。
  // 注意每次 replace 前重置 lastIndex（全局正则对象在多次调用间共享，lastIndex 残留会漏匹配）。
  out = out.replace(/\b((?:set-)?cookie\s*[:=]\s*)[^\r\n]+/gi, '$1<redacted>');
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    out = out.replace(pattern, (m, prefix) => `${typeof prefix === 'string' ? prefix : ''}<redacted>`);
  }
  // v2.6.28（安全审计 S-10）：secret 替换必须先于 home 替换。旧顺序先做 home
  // 替换，secret 含家目录子串时该子串已变 %USERPROFILE%，split(secret) 匹配不上，
  // 该 secret 原样漏出。先 secret 后 home 保证两种形态都能打码。
  const secrets = (Array.isArray(opts.secrets) ? opts.secrets : [])
    .filter((s) => typeof s === 'string')
    .map((s) => s.trim())
    // v2.6.28（U-10）：阈值从 6 降到 1——短 token（如 4 位测试 key）原样泄露。
    // 空串特判跳过（trim 后为 '' 的 length=0 < 1 被过滤），避免把整段文本打成 ***。
    .filter((s) => s.length >= 1)
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets) {
    out = out.split(secret).join('***');
    // JSON 序列化会把反斜杠/引号转义：secret 出现在 key 名里时，序列化文本里是转义
    // 后的形态，原始串匹配不上（v2.6.18 补）。对普通文本替换转义形态无害。
    const escaped = JSON.stringify(secret).slice(1, -1);
    if (escaped !== secret) out = out.split(escaped).join('***');
  }
  const home = typeof opts.home === 'string' ? opts.home.trim() : '';
  if (home) {
    // 同一个家目录可能以三种形态出现在日志里：Windows 反斜杠、正斜杠（Node ESM 栈 /
    // 工具输出常见）、以及 file:/// 前缀的 URL。v2.6.18 之前只替换反斜杠形态，
    // `C:/Users/Alice` 与 `file:///C:/Users/Alice` 都会原样漏出去（子进程 stderr 拼进
    // note 后有生产路径）。
    //
    // 末尾的边界守卫防止前缀过度匹配：home 是 `C:\Users\Al` 时不能把 `C:\Users\Alice`
    // 打成 `%USERPROFILE%ice`。
    const homeBack = home.replace(/\//g, '\\');
    const variants = Array.from(new Set([homeBack.replace(/\\/g, '\\\\'), home, home.replace(/\\/g, '/'), homeBack])).sort((a, b) => b.length - a.length);
    for (const variant of variants) {
      if (!variant) continue;
      // 家目录大小写可能不一致（Windows 不敏感），统一按大小写不敏感替换
      const re = new RegExp(escapeRegExp(variant) + '(?![\\w$-])', 'gi');
      out = out.replace(re, '%USERPROFILE%');
    }
  }

  return out;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 序列化并打码：**在序列化之前**对每个字符串值打码。
 *
 * v2.6.16：以前是「JSON.stringify(extra) 之后再 maskText」，而 JSON 会把 Windows
 * 路径里的反斜杠转义成 `\\` —— 于是家目录 `C:\Users\Alice` 在序列化文本里变成
 * `C:\\Users\\Alice`，跟待替换的模式对不上，**extra 里的路径一直没被打码**
 * （看板是共享的，这叫信息泄露）。
 *
 * 用 replacer 而不是深拷贝：Date / Buffer / toJSON 的语义保持原样，只改字符串。
 * 外层再打一次码，兜住「秘密出现在 key 名里」这种边角（key 的转义形态由 maskText
 * 里的「转义变体替换」负责，v2.6.18 补）。
 */
function stringifyMasked(value, opts) {
  return maskText(
    JSON.stringify(value, (key, val) => {
      if (typeof val === 'string') return maskText(val, opts);
      // 数字形态的秘密：序列化后再按文本替换会把 JSON 打坏（`{"pin":***}`），
      // 所以在 replacer 里就地换成一个打码后的字符串。
      if (typeof val === 'number' || typeof val === 'bigint') {
        const raw = String(val);
        const masked = maskText(raw, opts);
        return masked === raw ? val : masked;
      }
      return val;
    }),
    opts,
  );
}

/**
 * 建一个 logger。sink 可选（默认不写 stdout：插件在 Host 进程里，console 会被
 * DSH 的启动日志吞掉/串行化；显式 sink 交给调用方决定）。
 */
export function createLogger(opts = {}) {
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : 200;
  const secrets = Array.isArray(opts.secrets) ? opts.secrets.filter(Boolean) : [];
  const home = typeof opts.home === 'string' ? opts.home : '';
  const sink = typeof opts.sink === 'function' ? opts.sink : null;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const minLevel = LEVELS.includes(opts.level) ? opts.level : 'info';
  const ring = [];
  let counter = 0;

  const record = (level, text, extra) => {
    if (LEVELS.indexOf(level) < LEVELS.indexOf(minLevel)) return;
    let extraText = '';
    if (extra && typeof extra === 'object') {
      try {
        extraText = stringifyMasked(extra, { secrets, home });
      } catch {
        // 序列化失败（BigInt、循环引用等）不能让日志本身抛错；兜底自己也可能抛
        // （对象自定义 toString 抛错），再兜一层。
        try {
          extraText = maskText(String(extra), { secrets, home });
        } catch {
          extraText = '[unserializable extra]';
        }
      }
    }
    const entry = {
      n: ++counter,
      at: now(),
      level,
      text: maskText(text, { secrets, home }),
      extra: extraText,
    };
    ring.push(entry);
    while (ring.length > limit) ring.shift();
    if (sink) {
      try {
        sink(`[dsh-job-board/worker] ${level.toUpperCase()} ${entry.text}${entry.extra ? ' ' + entry.extra : ''}`);
      } catch {
        /* 日志失败不能影响主循环 */
      }
    }
  };

  return {
    debug: (t, e) => record('debug', t, e),
    info: (t, e) => record('info', t, e),
    warn: (t, e) => record('warn', t, e),
    error: (t, e) => record('error', t, e),
    /** 最近 n 条（默认全部缓冲） */
    recent: (n) => (Number.isInteger(n) ? ring.slice(-n) : ring.slice()),
    /** 纯文本行，给工具/面板展示 */
    tail: (n = 20) => {
      const lines = (Number.isInteger(n) ? ring.slice(-n) : ring).map((x) => {
        const t = new Date(x.at).toISOString().slice(11, 19);
        return `${t} ${x.level.toUpperCase()} ${x.text}${x.extra ? ' ' + x.extra : ''}`;
      });
      return lines;
    },
    /**
     * 派生一个带前缀的 logger（同一个环形缓冲，前缀进 text 便于 grep）。
     * @param {string} prefix
     */
    child(prefix) {
      const p = String(prefix || '').trim();
      const wrap = (fn) => (t, e) => fn(p ? `${p} ${t}` : t, e);
      return {
        debug: wrap(record.bind(null, 'debug')),
        info: wrap(record.bind(null, 'info')),
        warn: wrap(record.bind(null, 'warn')),
        error: wrap(record.bind(null, 'error')),
        recent: this.recent,
        tail: this.tail,
      };
    },
  };
}

export { LEVELS };
