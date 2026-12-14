// v2.9.2（R1/R3/R9）：`agent/*` 事件订阅目标解析与 worker 会话 restrict 协同。
//
// 背景：DSH 0.3.0-rc.1（Cordis 4.2 + dsh-scope）起，`agent/created` / `agent/error`
// 按 agent 作用域派发：监听器 tag 必须等于派发键或其祖先，root（无 tag）全局放行。
// 插件的 ctx 与 agent 载体是兄弟作用域，直接 `ctx.on(...)` 收不到事件 —— 2.9.1 只
// 修了 host 半边，worker 的 restrict 与 agent/error 仍是静默 fail-open。
//
// 这里统一三件事：
//   1. 优先从 `Symbol.for('cordis.root')` 取根 ctx（symbol 读取不走 inject 检查）；
//   2. root `.on` 读取或调用抛错时回退插件 ctx，并把失败原因交给调用方记 trace；
//   3. 给 host 半边一个「worker restrict 成功后再补只读 shell 工具」的挂载点，
//      避免 host 抢在 restrict 之前把 sh_* 注册进 worker 会话。

const ROOT_SYMBOL = Symbol.for('cordis.root');

const restrictedAgents = new WeakSet();
const pendingAfterRestrict = new WeakMap();

const errText = (err) => String((err && err.message) || err || 'unknown');

/**
 * 解析事件订阅目标，不实际订阅。
 * @returns {{ ctx: object, isRoot: boolean, rootLookupError: string }}
 */
export function eventCtxOf(ctx, trace) {
  let root = null;
  let lookupError = '';
  try {
    root = ctx ? ctx[ROOT_SYMBOL] : null;
  } catch (err) {
    lookupError = errText(err);
    if (typeof trace === 'function') trace('root ctx lookup failed: ' + lookupError);
  }
  try {
    // v2.9.2 红线复审：单层宿主（root === ctx）本身就是 root 订阅，不能误判成 plugin/none。
    if (root && typeof root.on === 'function') {
      return { ctx: root, isRoot: true, rootLookupError: lookupError };
    }
  } catch (err) {
    // R9：root.on 的 getter 也可能抛（不只是调用）。这里同样回退插件 ctx 并留 trace。
    lookupError = errText(err);
    if (typeof trace === 'function') trace('root ctx .on lookup failed: ' + lookupError);
  }
  return { ctx, isRoot: false, rootLookupError: lookupError };
}

/**
 * 订阅事件：先 root，失败（读取/调用抛错、没有 on）再插件 ctx。
 * @returns {{ unsub: null|Function, kind: 'root'|'plugin'|'none', isRoot: boolean, error: string }}
 */
export function subscribeEvent(ctx, eventName, handler, opts = {}) {
  const trace = typeof opts.trace === 'function' ? opts.trace : () => {};
  const resolved = eventCtxOf(ctx, trace);
  const attempts = [];
  if (resolved.isRoot) {
    attempts.push({ target: resolved.ctx, kind: 'root' });
    if (ctx && typeof ctx.on === 'function') attempts.push({ target: ctx, kind: 'plugin' });
  } else if (ctx && typeof ctx.on === 'function') {
    attempts.push({ target: ctx, kind: 'plugin' });
  }

  let lastError = resolved.rootLookupError;
  for (const attempt of attempts) {
    try {
      const unsub = attempt.target.on(eventName, handler);
      if (attempt.kind === 'plugin' && resolved.isRoot) {
        trace(`${eventName} root 订阅失败，已回退插件 ctx（0.3.0 下该监听可能收不到事件）`);
      }
      return {
        unsub: typeof unsub === 'function' ? unsub : null,
        kind: attempt.kind,
        isRoot: attempt.kind === 'root',
        // 红线复审：回退到插件 ctx 后保留 root 失败原因，doctor/worker_status 才能显示具体异常。
        error: lastError || '',
      };
    } catch (err) {
      lastError = errText(err);
      trace(`${eventName} 订阅在 ${attempt.kind} ctx 上失败：${lastError}`);
    }
  }
  return { unsub: null, kind: 'none', isRoot: false, error: lastError || 'no event ctx available' };
}

/**
 * 登记「worker restrict 成功后要执行」的回调。
 * host 半边用它延后给 worker-* 会话注册 sh_read/sh_list；restrict 永远不成功时
 * 回调不会执行（fail-closed，不会提前把 shell 工具暴露给 worker 会话）。
 */
export function onAgentRestricted(agentCtx, fn) {
  if (!agentCtx || typeof agentCtx !== 'object' || typeof fn !== 'function') return;
  if (restrictedAgents.has(agentCtx)) {
    try {
      fn();
    } catch {
      /* ignore */
    }
    return;
  }
  const list = pendingAfterRestrict.get(agentCtx) || [];
  list.push(fn);
  pendingAfterRestrict.set(agentCtx, list);
}

/** worker 半边 restrict 成功后调用：标记并冲刷挂起回调。 */
export function markAgentRestricted(agentCtx) {
  if (!agentCtx || typeof agentCtx !== 'object') return;
  restrictedAgents.add(agentCtx);
  const list = pendingAfterRestrict.get(agentCtx);
  if (!list) return;
  pendingAfterRestrict.delete(agentCtx);
  for (const fn of list) {
    try {
      fn();
    } catch {
      /* 单个回调失败不影响 restrict 结论 */
    }
  }
}
