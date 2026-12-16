#!/usr/bin/env node
// 维护通道（v2.7）票据 CLI：给写动词签发一次性票据。
//
// 用法：
//   node scripts/maint-ticket.mjs keygen --out .\maint-key.json
//   node scripts/maint-ticket.mjs sign --key .\maint-key.json --payload .\goal.json --machine worker-1 --task-id <板上任务 id> --ttl 600
//   node scripts/maint-ticket.mjs verify --key .\maint-key.json --goal .\goal.txt --machine worker-1
//
// 约定（与 lib/worker/maint-ticket.js 保持一致）：
//   · --task-id 必填：票据里的 taskId 必须与板上任务 id（形如 bd-xxxx）严格一致，
//     副机校验不符即 maint-ticket-task-mismatch。CLI 不再自动生成默认值
//     （默认生成的 maint-<base36> 对不上板上任务，签出的票必然被拒；findings REL-24-03）。
//   · 任务书 = 第一段单行 JSON payload + 末尾一行 `ticket=<base64url>`
//   · payloadHash = sha256(payload 文本，去 ticket 行、去尾部空行) 的十六进制
//   · 票据字段：v / taskId / machine / verb / payloadHash / notBefore / notAfter / nonce
//   · 私钥只留在主控机；副机 profile 里只放公钥（worker.maintAuthPublicKeys）
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import {
  MAINT_TICKET_VERSION,
  canonicalTicketJson,
  exportPublicSpkiB64,
  importPublicSpki,
  generateEd25519KeyPair,
  payloadSha256,
  signTicket,
  verifySignature,
} from '../lib/worker/maint-ticket.js';
// v2.7.25（B-4）：宿主运行时写的密钥是 { v, alg, publicKey, privateKey }，本 CLI 以前只认
// { publicKeyB64, privateKeyB64 } —— 主控拿自己的宿主密钥签票会直接报「没有 privateKeyB64」。
// 两种历史格式都由 normalizeKeyRecord 统一认。
import { normalizeKeyRecord } from '../lib/worker/maint-key-store.js';

const TICKET_LINE = /^ticket=([A-Za-z0-9_-]+)\s*$/;

/** 把任务书拆成 payload 文本与票据串；没有票据行时 ticket 为 null。 */
export function splitGoal(raw) {
  const text = String(raw ?? '').replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  let last = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].trim() !== '') {
      last = i;
      break;
    }
  }
  if (last < 0) return { ok: false, error: 'goal 为空' };
  const m = TICKET_LINE.exec(lines[last].trim());
  if (!m) return { ok: false, error: '末尾没有 ticket= 行' };
  const payloadText = lines.slice(0, last).join('\n').trimEnd();
  if (!payloadText) return { ok: false, error: 'ticket= 之前没有 payload' };
  return { ok: true, payloadText, ticket: m[1] };
}

export function keygen({ out, force = false }) {
  const { privateKey, publicKey } = generateEd25519KeyPair();
  const privateKeyB64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const publicKeyB64 = exportPublicSpkiB64(publicKey);
  const body = { version: MAINT_TICKET_VERSION, privateKeyB64, publicKeyB64 };
  if (out) {
    const abs = path.resolve(out);
    // v2.7.25（B-4）：以前 --out 指到已有文件就静默覆盖 —— 实测把它指到宿主的
    // maint-key.json 会直接换掉主控私钥（sha256 变了，旧票全废，且没人知道）。
    // 生成新钥是「一次性初始化」，绝不能踩现有密钥。
    if (fs.existsSync(abs)) {
      // v2.8.0（FIX-04）：确实要换钥时走 --force，且先把旧钥备份成 .bak-<ts>
      // （轮换流程需要「旧钥还在、能验证旧票」，备份文件不许自动删）。
      if (!force) {
        throw new Error(`拒绝覆盖已存在的密钥文件：${abs}（换一个 --out 路径，或先手动移走旧钥；确实要轮换请加 --force）`);
      }
      const bak = `${abs}.bak-${Date.now().toString(36)}`;
      fs.copyFileSync(abs, bak);
      try { fs.chmodSync(bak, 0o600); } catch { /* Windows no-op */ }
      process.stdout.write(`已备份旧钥：${bak}\n`);
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    // v2.6.28（U-7）：私钥文件权限跟随 umask，可能 0644。写时给 0o600，写后再
    // chmodSync 兜底（Windows 上 chmod 是 no-op，忽略错误）。
    fs.writeFileSync(abs, `${JSON.stringify(body, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(abs, 0o600); } catch { /* Windows 上 chmod 是 no-op，忽略 */ }
  }
  return body;
}

function readKeyFile(keyFile) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
  } catch {
    throw new Error(`密钥文件读不到或不是 JSON：${keyFile}`);
  }
  const rec = normalizeKeyRecord(parsed);
  if (!rec) throw new Error(`密钥文件认不出（需要 privateKey 或 privateKeyB64）：${keyFile}`);
  return rec;
}

function loadPrivateKey(keyFile) {
  const rec = readKeyFile(keyFile);
  return crypto.createPrivateKey({ key: Buffer.from(rec.privateKeyB64, 'base64'), format: 'der', type: 'pkcs8' });
}

export function loadPublicKeyB64(keyFile) {
  // v2.7.25（B-4）：公钥同样两种格式都认，且以私钥派生的公钥为准（declared 可能是旧的）。
  return readKeyFile(keyFile).publicKeyB64;
}

/** 公钥指纹：与宿主 maint-key-store 同一口径（publicKeyB64 末尾 12 字符）。 */
export function publicKeyFingerprint(publicKeyB64) {
  return String(publicKeyB64 || '').slice(-12);
}

/** 允许的时钟偏差：签发时把 notBefore 往前放这么多毫秒（只放宽生效，不放宽过期）。 */
export const CLOCK_SKEW_MS = 60_000;

/**
 * 签一张票据并把整份任务书返回来。
 *
 * `notBefore` 往前放 60 秒：主控与副机是两台机器，时钟差个几秒是常态；
 * 如果按「签发这一刻」当 notBefore，副机时钟稍慢就会把刚签的票判成 expired
 * （而且提示语会是「过期」，看起来像 TTL 配错了，极难排查）。往前的这 60 秒
 * 只放宽「还没到生效时间」，不延长 notAfter —— 有效期不被放大。
 * @param {{keyFile:string,payloadText:string,machine:string,verb:string,taskId?:string,ttlSec?:number,now?:number}} opts
 */
export function signGoal(opts) {
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const ttlSec = Number.isFinite(opts.ttlSec) ? Number(opts.ttlSec) : 600;
  const ttl = Math.max(30, Math.min(3600, ttlSec));
  const fields = {
    v: MAINT_TICKET_VERSION,
    taskId: String(opts.taskId || `maint-${now.toString(36)}`),
    machine: String(opts.machine || '').trim(),
    verb: String(opts.verb || '').trim(),
    payloadHash: payloadSha256(opts.payloadText),
    notBefore: now - CLOCK_SKEW_MS,
    notAfter: now + ttl * 1000,
    nonce: crypto.randomBytes(12).toString('base64url'),
  };
  if (!fields.machine) throw new Error('缺 --machine');
  // v2.6.28（U-6）：签发时校验 verb 白名单——空/错也能签出票，到副机才
  // maint-verb-unknown，白跑一趟。signGoal 本身加 throw（main 层另有 return 2 的友好错误）。
  const SIGN_VERBS = ['upgrade', 'config-set', 'restart'];
  if (!fields.verb || !SIGN_VERBS.includes(fields.verb)) {
    throw new Error(`verb 必须是 upgrade/config-set/restart，收到 ${JSON.stringify(fields.verb)}`);
  }
  const ticket = signTicket(fields, loadPrivateKey(opts.keyFile));
  const b64 = Buffer.from(JSON.stringify(ticket), 'utf8').toString('base64url');
  return { fields, ticket, goalText: `${opts.payloadText}\nticket=${b64}` };
}

/** 本地校验一份任务书（不写 nonce、只看签名/机器/时间/payload）。 */
export function verifyGoal(opts) {
  const split = splitGoal(opts.goalText);
  if (!split.ok) return { ok: false, error: split.error };
  let ticket;
  try {
    ticket = JSON.parse(Buffer.from(split.ticket, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, error: 'ticket 不是合法 base64url JSON' };
  }
  const publicKeyB64 = opts.publicKeyB64 || loadPublicKeyB64(opts.keyFile);
  if (!verifySignature(ticket, importPublicSpki(publicKeyB64))) return { ok: false, error: 'badsig' };
  if (Number(ticket.v) !== MAINT_TICKET_VERSION) return { ok: false, error: '版本不符' };
  if (String(ticket.machine || '').toLowerCase() !== String(opts.machine || '').toLowerCase()) {
    return { ok: false, error: 'wrongmachine' };
  }
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  if (now < Number(ticket.notBefore) || now > Number(ticket.notAfter)) return { ok: false, error: 'expired' };
  if (String(ticket.payloadHash) !== payloadSha256(split.payloadText)) return { ok: false, error: 'payload-mismatch' };
  return { ok: true, ticket, payloadText: split.payloadText, canonical: canonicalTicketJson(ticket) };
}

export function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  const args = {};
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const val = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[i + 1] : 'true';
      args[key] = val;
      if (val !== 'true') i += 1;
    }
  }
  if (cmd === 'keygen') {
    const body = keygen({ out: args.out, force: args.force === 'true' || args.force === true });
    process.stdout.write(`publicKeyB64: ${body.publicKeyB64}\n`);
    process.stdout.write(`fingerprint: ${publicKeyFingerprint(body.publicKeyB64)}\n`);
    if (args.out) process.stdout.write(`已写 ${args.out}（私钥只留在主控机）\n`);
    return 0;
  }
  if (cmd === 'public') {
    // 面板/文档让运维「把主控公钥贴到副机」时需要一串可直接复制的值 + 指纹。
    if (!args.key) {
      process.stderr.write('缺 --key <密钥文件>\n');
      return 2;
    }
    const publicKeyB64 = loadPublicKeyB64(args.key);
    process.stdout.write(`publicKeyB64: ${publicKeyB64}\n`);
    process.stdout.write(`fingerprint: ${publicKeyFingerprint(publicKeyB64)}\n`);
    return 0;
  }
  if (cmd === 'sign') {
    // v2.6.28（U-9）：--payload / --goal 读文件 / JSON.parse 失败时抛栈迹。try/catch 包住，
    // 输出「payload 文件读不到 / 不是合法 JSON」+ return 2。
    const payloadFile = args.payload || args.goal;
    let payloadText;
    try {
      payloadText = payloadFile
        ? fs.readFileSync(payloadFile, 'utf8').replace(/\r\n/g, '\n').trim()
        : String(args.text || '').trim();
    } catch (e) {
      process.stderr.write(`payload 文件读不到：${payloadFile}\n`);
      return 2;
    }
    if (!payloadText) {
      process.stderr.write('缺 --payload <文件>（或 --goal <文件>）或 --text <单行 JSON>\n');
      return 2;
    }
    let payload;
    try {
      payload = JSON.parse(payloadText);
    } catch (e) {
      process.stderr.write('payload 不是合法 JSON\n');
      return 2;
    }
    // v2.6.28（U-6）：签发时校验 payload.verb ∈ 白名单，否则 return 2（signGoal 本身也 throw）。
    const SIGN_VERBS = ['upgrade', 'config-set', 'restart'];
    const verb = String((payload && payload.verb) || '').trim();
    if (!verb || !SIGN_VERBS.includes(verb)) {
      process.stderr.write(`payload.verb 必须是 upgrade/config-set/restart，收到 ${JSON.stringify(verb)}\n`);
      return 2;
    }
    // REL-24-03：--task-id 必填。库层 signGoal 保留默认值（既有单测依赖它），但 CLI 绝不能
    // 拿默认值签票——默认 taskId 形如 maint-<base36>，永远对不上板上任务 id（bd-xxxx），
    // 副机校验会按 maint-ticket-task-mismatch 拒绝，票据等于白签。
    // 放在 payload/verb 校验之后：参数本身写错时先报更具体的错误；单独写 `--task-id`
    //（后面紧跟其它开关）时解析器会给出 'true'，同样按缺参处理。
    const taskId = args['task-id'];
    if (!taskId || taskId === 'true') {
      process.stderr.write(
        '必须显式 --task-id <板上任务 id>：未传时自动生成的 taskId（maint-<base36>）与板上任务 id（bd-xxxx）不匹配，票据会被副机按 maint-ticket-task-mismatch 拒绝。\n',
      );
      return 2;
    }
    const { goalText, fields } = signGoal({
      keyFile: args.key,
      payloadText,
      machine: args.machine,
      verb: payload.verb,
      taskId,
      ttlSec: args.ttl ? Number(args.ttl) : 600,
    });
    if (args.out) {
      // v2.8.0（FIX-04）：任务书含票据（一次性写授权），落盘就按私钥同级权限。
      fs.writeFileSync(args.out, `${goalText}\n`, { encoding: 'utf8', mode: 0o600 });
      try { fs.chmodSync(args.out, 0o600); } catch { /* Windows no-op */ }
    }
    process.stdout.write(`${goalText}\n`);
    process.stderr.write(
      `\n[ticket] task=${fields.taskId} machine=${fields.machine} verb=${fields.verb} ` +
        `window=${new Date(fields.notBefore).toISOString()}..${new Date(fields.notAfter).toISOString()}\n`,
    );
    return 0;
  }
  if (cmd === 'verify') {
    const goalText = fs.readFileSync(args.goal, 'utf8');
    const r = verifyGoal({ goalText, keyFile: args.key, machine: args.machine });
    process.stdout.write(`${JSON.stringify(r.ok ? { ok: true, ticket: r.ticket } : r, null, 2)}\n`);
    return r.ok ? 0 : 1;
  }
  process.stdout.write(
    [
      '用法：',
      '  node scripts/maint-ticket.mjs keygen --out .\\maint-key.json [--force]',
      '  node scripts/maint-ticket.mjs public --key .\\maint-key.json',
      '  node scripts/maint-ticket.mjs sign --key .\\maint-key.json --payload .\\goal.json --machine worker-1 --task-id <板上任务 id> [--ttl 600] [--out goal.txt]',
      '  node scripts/maint-ticket.mjs verify --key .\\maint-key.json --goal .\\goal.txt --machine worker-1',
      '',
      '说明：--goal 为 --payload 别名；--ttl 默认 600 秒（10 分钟，范围 30..3600）；--task-id 必填，必须与板上任务 id（bd-xxxx）一致，不传则拒绝签发。',
      'goal.json 示例：{"verb":"config-set","set":{"shellTimeoutMs":60000}}',
    ].join('\n') + '\n',
  );
  return cmd ? 1 : 0;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  // v2.7.25（B-4）：统一兜住抛错（keygen 拒绝覆盖、密钥认不出、verb 不合法…），
  // 只打一行人话 + exit 2，不要甩栈迹（运维看到栈迹只会以为是插件坏了）。
  try {
    process.exitCode = main();
  } catch (err) {
    process.stderr.write(`${(err && err.message) || err}\n`);
    process.exitCode = 2;
  }
}
