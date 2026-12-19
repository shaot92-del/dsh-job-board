#!/usr/bin/env node
// 内置凭证/令牌规则（P0-02，与后端 SEC-03 / tools/board_server.py 的 _SECRET_RULES 同源）。
//
// 设计原则：
//   1. 只收录「高置信」的凭证形态，避免把普通代码/文档里的变量名当秘密；
//   2. 内置规则不可关闭：check-identifiers / pack-check 在没有任何外部规则时也至少按本清单扫描；
//   3. 外部规则（DSH_INTERNAL_IDENTIFIERS / .internal-identifiers.local.json）在内置规则之上叠加，
//      --require-rules 只要求「外部规则非空」，不能用内置规则替代组织内部标识规则。
//
// 规则来源：
//   - tools/board_server.py `_SECRET_RULES`：nt_ / ghp_ / github_pat_ / sk- / AQ. / MC4CA… / PEM / key=value；
//   - 安全蓝队 SEC-03 建议：JWT / Authorization Bearer / AWS AKIA|ASIA / Slack xox / GitLab glpat /
//     npm_ / Stripe sk_live / URL userinfo；
//   - lib/worker/agent-gate.js `token-in-prompt`：JWT / PEM / Slack / GitHub 等高置信形态。

/**
 * @typedef {{ name: string, pattern: string, flags: string }} SecretPatternDef
 */

// 通用 key 名的大小写不敏感写法（不用 `i` 标志，避免把值的 `[A-Z]` 也变成不区分大小写）
const KEY_WORDS = String.raw`(?:[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]|[Pp][Aa][Ss][Ss][Ww][Dd]|[Pp][Ww][Dd]|[Ss][Ee][Cc][Rr][Ee][Tt]|[Tt][Oo][Kk][Ee][Nn]|[Aa][Pp][Ii][_-]?[Kk][Ee][Yy]|[Cc][Ll][Ii][Ee][Nn][Tt][_-]?[Ss][Ee][Cc][Rr][Ee][Tt]|[Aa][Uu][Tt][Hh][_-]?[Tt][Oo][Kk][Ee][Nn]|[Aa][Cc][Cc][Ee][Ss][Ss][_-]?[Tt][Oo][Kk][Ee][Nn])`;
// 明显占位/测试词（大小写不敏感写法），命中这些词的值不按凭证处理
const PLACEHOLDER_WORDS = String.raw`(?:[Tt][Oo][Kk][Ee][Nn]|[Ss][Ee][Cc][Rr][Ee][Tt]|[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]|[Pp][Aa][Ss][Ss][Ww][Dd]|[Tt][Ee][Ss][Tt]|[Ee][Xx][Aa][Mm][Pp][Ll][Ee]|[Pp][Ll][Aa][Cc][Ee][Hh][Oo][Ll][Dd][Ee][Rr]|[Rr][Ee][Dd][Aa][Cc][Tt][Ee][Dd]|[Ss][Aa][Vv][Ee][Dd]|[Ff][Aa][Kk][Ee]|[Dd][Uu][Mm][Mm][Yy]|[Ss][Aa][Mm][Pp][Ll][Ee]|[Cc][Hh][Aa][Nn][Gg][Ee][Mm][Ee])`;

/** @type {ReadonlyArray<SecretPatternDef>} */
export const SECRET_PATTERNS = Object.freeze([
  // ---- SEC-03 建议的通用凭证形态 ----
  {
    name: 'secret-jwt',
    // JWT：三段 base64url，签名段要求 ≥10 字符（避免把文档里的 eyJ 示例片段当成 token）
    pattern: String.raw`\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{10,}`,
    flags: 'g',
  },
  {
    name: 'secret-authorization',
    // Authorization: Bearer/Basic/Token <opaque>、任意自定义 scheme（ApiKey/Custom/...）或裸赋值；排除模板占位 ${...} 与 <token>
    pattern: String.raw`\bAuthorization\s*[:=]\s*(?:(?:Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}|(?:[A-Za-z][A-Za-z0-9._-]{1,31}\s+)?(?=[A-Za-z0-9._~+/=-]*[A-Za-z])(?=[A-Za-z0-9._~+/=-]*[0-9])(?![A-Za-z0-9._~+/=-]*${PLACEHOLDER_WORDS})[A-Za-z0-9._~+/=-]{16,})`,
    flags: 'gi',
  },
  {
    name: 'secret-board-session-header',
    // x-board-ui-session / x-board-token 真实令牌形态（≥16 字符且含数字，排除占位符）
    pattern: String.raw`\b(?:[Xx]-[Bb][Oo][Aa][Rr][Dd]-[Uu][Ii]-[Ss][Ee][Ss][Ss][Ii][Oo][Nn]|[Xx]-[Bb][Oo][Aa][Rr][Dd]-[Tt][Oo][Kk][Ee][Nn])\s*[:=]\s*['"]?(?=[A-Za-z0-9._~+/=-]{16,})(?=[A-Za-z0-9._~+/=-]*[0-9])(?![A-Za-z0-9._~+/=-]*${PLACEHOLDER_WORDS})[A-Za-z0-9._~+/=-]{16,}`,
    flags: 'g',
  },
  {
    name: 'secret-aws-access-key',
    pattern: String.raw`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`,
    flags: 'g',
  },
  {
    name: 'secret-aws-secret-key',
    pattern: String.raw`\baws_secret_access_key\b\s*[:=]\s*['"]?[A-Za-z0-9/+=]{20,}`,
    flags: 'gi',
  },
  {
    name: 'secret-slack',
    // Slack token 形态 xoxb-/xoxp-/xoxa-/xoxr-/xoxs-，主体通常 ≥30 字符
    pattern: String.raw`\bxox[baprs]-[A-Za-z0-9-]{30,}`,
    flags: 'g',
  },
  {
    name: 'secret-gitlab-pat',
    pattern: String.raw`\bglpat-[A-Za-z0-9_-]{20,}`,
    flags: 'g',
  },
  {
    name: 'secret-npm-token',
    pattern: String.raw`\bnpm_[A-Za-z0-9]{36,}`,
    flags: 'g',
  },
  {
    name: 'secret-stripe-live-key',
    pattern: String.raw`\b(?:sk|rk)_live_[A-Za-z0-9]{16,}`,
    flags: 'g',
  },
  {
    name: 'secret-url-userinfo',
    // scheme://<user>:<pass>@host —— 用户名 ≥3、密码 ≥8、其后必须是主机名；普通 URL 与 user:pass 示例不命中
    pattern: String.raw`://[^/\s:@]{3,64}:[^/\s@]{8,}@[A-Za-z0-9.-]{2,}`,
    flags: 'g',
  },
  {
    name: 'secret-generic-assignment-quoted',
    // 通用 key = "value"：要求 ≥20 字符、同时含大小写与数字，且不含明显占位/测试词
    pattern: String.raw`\b${KEY_WORDS}\b\s*[:=]\s*['"](?=[^'"]{20,}['"])(?=[^'"]*[a-z])(?=[^'"]*[A-Z])(?=[^'"]*[0-9])(?![^'"]*${PLACEHOLDER_WORDS})[^'"]{20,}['"]`,
    flags: 'g',
  },
  {
    name: 'secret-generic-assignment-bare',
    // 通用 key=value：无引号、≥24 字符凭证字符集、含大小写与数字；不匹配 config.token / UI_SESSION_TOKEN 这类表达式
    pattern: String.raw`\b${KEY_WORDS}\b\s*[:=]\s*(?!['"<\s$%{])(?=[A-Za-z0-9_\-+/=]{24,}(?![A-Za-z0-9_\-+/=]))(?=[A-Za-z0-9_\-+/=]*[a-z])(?=[A-Za-z0-9_\-+/=]*[A-Z])(?=[A-Za-z0-9_\-+/=]*[0-9])(?![A-Za-z0-9_\-+/=]*${PLACEHOLDER_WORDS})[A-Za-z0-9_\-+/=]{24,}(?![A-Za-z0-9_\-+/=])`,
    flags: 'g',
  },
  {
    name: 'secret-private-key-pem',
    // 私钥块头（真实 PEM 一定从行首开始；文档里行内引用的说明文字不会命中）
    pattern: String.raw`^-----BEGIN [A-Z ]*PRIVATE KEY-----`,
    flags: 'gm',
  },

  // ---- tools/board_server.py `_SECRET_RULES` 同源形态 ----
  {
    name: 'secret-notion-token',
    pattern: String.raw`\bnt_[0-9a-fA-F]{32}\b`,
    flags: 'g',
  },
  {
    name: 'secret-github-token',
    // ghp_/gho_/ghu_/ghs_/ghr_ 经典 PAT，主体 36 字符
    pattern: String.raw`\bgh[pousr]_[A-Za-z0-9]{36,}`,
    flags: 'g',
  },
  {
    name: 'secret-github-fine-grained-pat',
    pattern: String.raw`\bgithub_pat_[A-Za-z0-9_]{40,}`,
    flags: 'g',
  },
  {
    name: 'secret-sk-key',
    // 无段前缀的 sk- 密钥（OpenAI 传统形态），要求 ≥32 字符，避免误伤 sk- 开头的测试假值
    pattern: String.raw`\bsk-[A-Za-z0-9_-]{32,}`,
    flags: 'g',
  },
  {
    name: 'secret-sk-prefixed-key',
    // 带段前缀的 sk- 密钥（sk-test-/sk-live-/sk-proj-/sk-ant-...），用于捕获常见伪造探针
    pattern: String.raw`\bsk-(?:test|live|prod|proj|ant|dev)-[A-Za-z0-9_-]{8,}`,
    flags: 'gi',
  },
  {
    name: 'secret-google-aq',
    pattern: String.raw`\bAQ\.[A-Za-z0-9_-]{30,}`,
    flags: 'g',
  },
  {
    name: 'secret-mc4ca',
    pattern: String.raw`\bMC4CAQAwBQYDK2Vw[A-Za-z0-9+/=]{40,}`,
    flags: 'g',
  },
]);

/**
 * 把内置规则编译成与 loadIdentifierPatterns 返回值同构的规则对象。
 * @returns {Array<{ name: string, pattern: string, flags: string, re: () => RegExp }>}
 */
export function compileSecretPatterns() {
  return SECRET_PATTERNS.map((p) => {
    const flags = p.flags && p.flags.includes('g') ? p.flags : `${p.flags || ''}g`;
    return {
      name: p.name,
      pattern: p.pattern,
      flags,
      re: () => new RegExp(p.pattern, flags),
    };
  });
}
