// v2.10.3 UI 合并版行为级回归：
// U-01 布局/滚动/遮挡（解析真实注入的 CSS 规则 + 渲染断言）
// U-02 交互反馈与状态（弹窗内失败原因、成功回执、防重复提交、加载/空/离线/降级可区分、草稿保留、动作反馈）
// U-03 无障碍与真实可用性（假密码框移除、按钮层级、模型告警/错误语义、对比度、reduced-motion、畸形 payload 归一化、模型 key 稳定唯一）
// U-04 桌宠（浅色主题变量、收起态 Enter/Space/指针行为一致、拖动不误触气泡）
// 测试用增强版 React mock harness（同 ui-dialog-a11y.test.mjs 思路）+ 迷你 DOM + CSS 解析器，不依赖第三方包。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLIENT_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');

// ───────────────────────────── vnode helpers ─────────────────────────────

function flattenText(node, out = []) {
  if (node === null || node === undefined || node === false) return out;
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const n of node) flattenText(n, out);
    return out;
  }
  if (typeof node === 'object' && Array.isArray(node.children)) {
    for (const n of node.children) flattenText(n, out);
  }
  return out;
}

function findAll(node, pred, out = []) {
  if (node === null || node === undefined || node === false) return out;
  if (Array.isArray(node)) {
    for (const n of node) findAll(n, pred, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  if (pred(node)) out.push(node);
  for (const c of node.children || []) findAll(c, pred, out);
  return out;
}

function findNode(node, pred) {
  return findAll(node, pred, [])[0] || null;
}

function textOf(node) {
  return flattenText(node).join('');
}

function hasClass(node, cls) {
  return !!(node && node.props && String(node.props.className || '').split(/\s+/).includes(cls));
}

function byClass(root, cls) {
  return findNode(root, (n) => hasClass(n, cls));
}

function byAria(root, label) {
  return findNode(root, (n) => n.props && n.props['aria-label'] === label);
}

function buttonByText(root, label) {
  return findNode(root, (n) => n.type === 'button' && textOf(n).trim() === label);
}

function elHasClass(el, cls) {
  return String((el && el.className) || '').split(/\s+/).includes(cls);
}

function makeResp(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 15));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// ───────────────────────────── mini DOM (pet) ─────────────────────────────

function createMiniEl(tag, getSandbox) {
  let classes = new Set();
  let text = '';
  let html = '';
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    id: '',
    src: '',
    alt: '',
    title: '',
    tabIndex: -1,
    draggable: true,
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    _listeners: Object.create(null),
    _attrs: Object.create(null),
    get className() {
      return [...classes].join(' ');
    },
    set className(v) {
      classes = new Set(String(v === null || v === undefined ? '' : v).split(/\s+/).filter(Boolean));
    },
    get textContent() {
      return text;
    },
    set textContent(v) {
      text = String(v === null || v === undefined ? '' : v);
      for (const c of el.children) c.parentNode = null;
      el.children.length = 0;
    },
    get innerHTML() {
      return html;
    },
    set innerHTML(v) {
      html = String(v === null || v === undefined ? '' : v);
    },
    classList: {
      add(c) {
        classes.add(String(c));
      },
      remove(c) {
        classes.delete(String(c));
      },
      toggle(c) {
        if (classes.has(String(c))) classes.delete(String(c));
        else classes.add(String(c));
      },
      contains(c) {
        return classes.has(String(c));
      },
    },
    appendChild(child) {
      if (child) {
        child.parentNode = el;
        el.children.push(child);
      }
      return child;
    },
    removeChild(child) {
      const i = el.children.indexOf(child);
      if (i >= 0) el.children.splice(i, 1);
      if (child) child.parentNode = null;
      return child;
    },
    addEventListener(type, fn) {
      (el._listeners[type] = el._listeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      const a = el._listeners[type];
      if (!a) return;
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    },
    setAttribute(k, v) {
      el._attrs[k] = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(el._attrs, k) ? el._attrs[k] : null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 0, height: 0 };
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    focus() {
      const sb = getSandbox();
      if (sb && sb.document) sb.document.activeElement = el;
    },
    setPointerCapture() {},
    releasePointerCapture() {},
    dispatch(type, ev) {
      const list = (el._listeners[type] || []).slice();
      const base = {
        type,
        target: el,
        currentTarget: el,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
      };
      for (const fn of list) fn(Object.assign(base, ev || {}));
      return base;
    },
  };
  return el;
}

// ───────────────────────────── React mock harness ─────────────────────────────

function mountClient(opts = {}) {
  const states = [];
  const refs = [];
  const effects = [];
  let hookIdx = 0;
  let refIdx = 0;
  let effectIdx = 0;

  const React = {
    createElement(type, props, ...children) {
      return {
        $$typeof: Symbol.for('react.element'),
        type,
        props: props || {},
        children: children.flat(4).filter((c) => c !== null && c !== undefined && c !== false && c !== true),
      };
    },
    useState(init) {
      const i = hookIdx++;
      if (i >= states.length) states.push(typeof init === 'function' ? init() : init);
      return [
        states[i],
        (nv) => {
          states[i] = typeof nv === 'function' ? nv(states[i]) : nv;
        },
      ];
    },
    useRef(init) {
      const i = refIdx++;
      if (i >= refs.length) refs.push({ current: init });
      return refs[i];
    },
    useEffect(fn, deps) {
      const i = effectIdx++;
      const prev = effects[i];
      const changed =
        !prev ||
        !Array.isArray(deps) ||
        !Array.isArray(prev.deps) ||
        deps.length !== prev.deps.length ||
        deps.some((d, idx) => !Object.is(d, prev.deps[idx]));
      effects[i] = { fn, deps, dirty: changed, cleanup: prev && prev.cleanup };
    },
  };

  const ref = { sandbox: null };
  const getSandbox = () => ref.sandbox;
  const created = [];
  const storage = new Map(Object.entries(opts.localStorage || {}).map(([k, v]) => [String(k), String(v)]));
  const windowListeners = Object.create(null);
  const timers = [];
  const intervals = [];

  const body = createMiniEl('body', getSandbox);
  const head = createMiniEl('head', getSandbox);
  const html = createMiniEl('html', getSandbox);

  const emitWindow = (type, ev) => {
    const list = (windowListeners[type] || []).slice();
    const base = {
      type,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    const evt = Object.assign(base, ev || {});
    for (const fn of list) fn(evt);
    return evt;
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    React,
    AbortController,
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval: () => {},
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimeout: () => {},
    requestAnimationFrame: (fn) => {
      if (typeof fn === 'function') fn(0);
      return 1;
    },
    cancelAnimationFrame: () => {},
    fetch: opts.fetch,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    CustomEvent: class {
      constructor(type, init) {
        this.type = type;
        this.detail = init ? init.detail : undefined;
      }
    },
    document: {
      body,
      head,
      documentElement: html,
      activeElement: body,
      hidden: false,
      getElementById: (id) => created.find((e) => e.id === id) || null,
      createElement: (tag) => {
        const el = createMiniEl(tag, getSandbox);
        created.push(el);
        return el;
      },
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
    },
    navigator: { userAgent: 'ui-consolidated-v2103-test' },
    localStorage: {
      getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
      setItem: (k, v) => {
        storage.set(String(k), String(v));
      },
      removeItem: (k) => {
        storage.delete(String(k));
      },
    },
    matchMedia: (q) => ({
      matches: Boolean(opts.prefersLight) && String(q).indexOf('light') >= 0,
      addEventListener() {},
      removeEventListener() {},
    }),
    addEventListener: (type, fn) => {
      (windowListeners[type] = windowListeners[type] || []).push(fn);
    },
    removeEventListener: (type, fn) => {
      const a = windowListeners[type];
      if (!a) return;
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    },
    dispatchEvent: (ev) => {
      if (ev && ev.type) emitWindow(ev.type, ev);
      return true;
    },
    location: { href: 'http://127.0.0.1/', protocol: 'http:', host: '127.0.0.1' },
    innerWidth: opts.innerWidth || 1280,
    innerHeight: opts.innerHeight || 800,
    devicePixelRatio: 1,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  ref.sandbox = sandbox;
  sandbox.__module = null;
  sandbox.window.__ModuleLoader__ = {
    load({ factory }) {
      sandbox.__module = factory((name) => {
        if (name === 'react') return sandbox.React;
        throw new Error('unexpected require: ' + name);
      });
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(CLIENT_SRC, sandbox, { filename: 'client.js' });

  // 捕获 apply 阶段注入宿主的样式表（真实 CSS 文本）
  const styleInserts = [];
  const injected = [];
  const registered = [];
  sandbox.__module.apply({
    tools: { register: () => () => {} },
    slots: {
      inject(name, fn) {
        injected.push([name, fn]);
        return () => {};
      },
      register(spec, comp) {
        registered.push({ spec, comp });
        return () => {};
      },
    },
    get: (name) =>
      name === 'styles'
        ? {
            insert(css) {
              styleInserts.push(css);
              return () => {};
            },
          }
        : null,
    effect: () => {},
    logger: { info() {}, warn() {}, error() {} },
  });
  for (const [, fn] of injected) fn();

  const main = registered.find((r) => r.spec && r.spec.name === 'main');
  assert.ok(main && typeof main.comp === 'function', 'apply 应注册主面板组件');

  function collectFocusableDom(node, out = []) {
    if (!node || typeof node !== 'object') return out;
    const p = node.props || {};
    const tag = typeof node.type === 'string' ? node.type : '';
    const isFocusableTag =
      tag === 'button' ||
      tag === 'input' ||
      tag === 'select' ||
      tag === 'textarea' ||
      (tag === 'a' && Boolean(p.href));
    const tabIdx = p.tabIndex;
    const isTabbable = (isFocusableTag && !p.disabled) || (typeof tabIdx === 'number' && tabIdx >= 0);
    if (isTabbable) {
      out.push({
        tagName: tag.toUpperCase(),
        disabled: Boolean(p.disabled),
        props: p,
        focus() {
          sandbox.document.activeElement = this;
        },
      });
    }
    for (const c of node.children || []) collectFocusableDom(c, out);
    return out;
  }

  function attachRefs(tree) {
    const refNodes = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.props && n.props.ref && typeof n.props.ref === 'object') {
        const focusables = collectFocusableDom(n);
        const domObj = {
          tagName: String(n.type || 'DIV').toUpperCase(),
          focus() {
            sandbox.document.activeElement = this;
          },
          contains(el) {
            return el === this || focusables.includes(el);
          },
          querySelectorAll() {
            return focusables;
          },
        };
        n.props.ref.current = domObj;
        refNodes.push({ vnode: n, domObj, focusables });
      }
      for (const c of n.children || []) walk(c);
    };
    walk(tree);
    return refNodes;
  }

  function renderAndFlush() {
    hookIdx = 0;
    refIdx = 0;
    effectIdx = 0;
    const tree = main.comp();
    const refNodes = attachRefs(tree);
    for (const e of effects) {
      if (e && e.dirty) {
        e.dirty = false;
        if (typeof e.cleanup === 'function') e.cleanup();
        e.cleanup = e.fn();
      }
    }
    return { tree, refNodes };
  }

  return {
    sandbox,
    renderAndFlush,
    created,
    storage,
    emitWindow,
    windowListeners,
    timers,
    intervals,
    styleText: styleInserts.join('\n'),
  };
}

// ───────────────────────────── board fetch stub ─────────────────────────────

function makeBoardStub(initialHandlers = {}) {
  const handlers = Object.assign({}, initialHandlers);
  const calls = [];
  const defaultSummary = () =>
    makeResp(200, {
      ok: true,
      tasks: [],
      machines: [],
      nodeModels: {},
      counts: { queued: 0, running: 0, done: 0, bad: 0, stale: 0 },
    });
  // 与真实 fetch 一致始终返回 Promise：client 里既有 await fetch(...) 也有 fetch(...).then(...)
  const fetchStub = async (url, init) => {
    const u = String(url);
    const method = (init && init.method) || 'GET';
    let body;
    if (init && typeof init.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    calls.push({ url: u, method, body, headers: (init && init.headers) || {} });
    if (u.endsWith('/session')) return makeResp(200, { ok: true, token: 'sess-ui-consolidated' });
    if (u.endsWith('/summary')) return handlers.summary ? handlers.summary(calls) : defaultSummary();
    if (u.endsWith('/identity')) return handlers.identity ? handlers.identity(calls) : makeResp(200, { ok: true, machine: 'host-node' });
    if (u.endsWith('/doctor')) return makeResp(200, { ok: true, checks: [] });
    if (u.endsWith('/pair')) return handlers.pair ? handlers.pair(calls) : makeResp(200, { ok: true });
    if (u.endsWith('/create')) return handlers.create ? handlers.create(calls) : makeResp(200, { ok: true, task_id: 't-created' });
    if (u.endsWith('/claim')) return handlers.claim ? handlers.claim(calls) : makeResp(200, { ok: true });
    if (u.endsWith('/release')) return handlers.release ? handlers.release(calls) : makeResp(200, { ok: true });
    if (u.endsWith('/retry')) return handlers.retry ? handlers.retry(calls) : makeResp(200, { ok: true });
    return makeResp(200, { ok: true });
  };
  return { handlers, calls, fetchStub };
}

async function boot(stub, opts = {}) {
  const h = mountClient(Object.assign({ fetch: stub.fetchStub }, opts));
  h.renderAndFlush();
  await flushMicrotasks();
  const tree = h.renderAndFlush().tree;
  return { h, tree };
}

async function settle(h) {
  await flushMicrotasks();
  return h.renderAndFlush().tree;
}

// 触发 setTick 之类的状态后：先重渲染跑 dirty effect（其内部发起 fetch），
// 再等微任务落地，最后再渲染一次取到最新树。
async function reload(h) {
  h.renderAndFlush();
  await flushMicrotasks();
  await flushMicrotasks();
  return h.renderAndFlush().tree;
}

// ───────────────────────────── dispatch modal helpers ─────────────────────────────

function goalInput(tree) {
  return findNode(tree, (n) => n.type === 'input' && n.props && n.props['aria-label'] === '一句话派工目标');
}

function setGoal(h, tree, value) {
  const input = goalInput(tree);
  assert.ok(input, '应有「一句话派工目标」输入框');
  input.props.onChange({ target: { value } });
  return h.renderAndFlush().tree;
}

function openDispatch(h, tree, goal = '检查构建产物') {
  let t = setGoal(h, tree, goal);
  const btn = buttonByText(t, '派工');
  assert.ok(btn, '应有「派工」按钮');
  assert.equal(btn.props.disabled, false, '填了目标后「派工」应可点');
  btn.props.onClick();
  t = h.renderAndFlush().tree;
  return t;
}

function dispatchDialog(tree) {
  return findNode(tree, (n) => hasClass(n, 'dsb-card') && textOf(n).includes('派给谁？'));
}

function dispatchWrapper(tree) {
  return findNode(
    tree,
    (n) =>
      n.type === 'div' &&
      n.props &&
      typeof n.props.onKeyDown === 'function' &&
      typeof n.props.onClick === 'function' &&
      (n.children || []).some((c) => c && c.props && String(c.props.className || '').includes('dsb-card')),
  );
}

function confirmDispatchButton(tree) {
  const dialog = dispatchDialog(tree);
  assert.ok(dialog, '派工弹窗应打开');
  return findNode(dialog, (n) => n.type === 'button' && textOf(n).trim() === '确认派工');
}

function modelSelect(tree) {
  const dialog = dispatchDialog(tree);
  assert.ok(dialog, '派工弹窗应打开');
  return findNode(dialog, (n) => n.type === 'select' && n.props && n.props['aria-label'] === '派工模型');
}

function pickCard(tree, textPart) {
  const dialog = dispatchDialog(tree);
  assert.ok(dialog, '派工弹窗应打开');
  return findNode(dialog, (n) => hasClass(n, 'dsb-pick') && textOf(n).includes(textPart));
}

// 选机器卡：排除「自动」卡（其推荐文案里也可能出现机器名）
function pickMachine(tree, name) {
  const dialog = dispatchDialog(tree);
  assert.ok(dialog, '派工弹窗应打开');
  return findNode(
    dialog,
    (n) => hasClass(n, 'dsb-pick') && !textOf(n).includes('自动（最闲的在线副机）') && textOf(n).includes(name),
  );
}

function optionNodes(select) {
  return findAll(select, (n) => n.type === 'option');
}

function optionSummary(select) {
  return optionNodes(select).map((o) => ({
    key: o.props.key,
    value: o.props.value,
    disabled: Boolean(o.props.disabled),
    text: textOf(o),
  }));
}

function assertKeysStableAndUnique(select, label) {
  const groups = findAll(select, (n) => n.type === 'optgroup');
  const options = optionNodes(select);
  const all = [...groups, ...options];
  assert.ok(options.length >= 1, `${label}: 至少应有选项`);
  const seen = new Set();
  for (const n of all) {
    const k = n.props ? n.props.key : undefined;
    assert.ok(typeof k === 'string' && k.length > 0, `${label}: ${n.type} 缺少非空 key（${textOf(n)}）`);
    assert.equal(seen.has(k), false, `${label}: key 重复 → ${k}`);
    seen.add(k);
  }
  const enabledValues = options.filter((o) => !o.props.disabled && o.props.value !== '').map((o) => o.props.value);
  assert.equal(new Set(enabledValues).size, enabledValues.length, `${label}: option value 应去重`);
  return { groups, options };
}

// ───────────────────────────── CSS parsing helpers ─────────────────────────────

function splitTop(text, sep) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function parseCssStyles(css) {
  const src = String(css).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const parseDecls = (body) => {
    const decls = {};
    for (const part of splitTop(body, ';')) {
      const i = part.indexOf(':');
      if (i < 0) continue;
      const prop = part.slice(0, i).trim().toLowerCase();
      const val = part.slice(i + 1).trim();
      if (prop) decls[prop] = val;
    }
    return decls;
  };
  const walk = (text, conds) => {
    let i = 0;
    while (i < text.length) {
      while (i < text.length && /[\s;]/.test(text[i])) i += 1;
      if (i >= text.length) break;
      const open = text.indexOf('{', i);
      if (open < 0) break;
      const preludeRaw = text.slice(i, open);
      const semi = preludeRaw.indexOf(';');
      const prelude = (semi >= 0 ? preludeRaw.slice(0, semi) : preludeRaw).trim();
      let depth = 1;
      let j = open + 1;
      while (j < text.length && depth > 0) {
        const ch = text[j];
        if (ch === '{') depth += 1;
        else if (ch === '}') depth -= 1;
        j += 1;
      }
      const body = text.slice(open + 1, j - 1);
      if (prelude.charAt(0) === '@') {
        if (/^@(media|container|supports|layer)\b/.test(prelude)) walk(body, conds.concat(prelude));
      } else if (prelude) {
        rules.push({
          conditions: conds,
          selectors: splitTop(prelude, ',').map((s) => s.replace(/\s+/g, ' ').trim()),
          decls: parseDecls(body),
        });
      }
      i = j;
    }
  };
  walk(src, []);
  return rules;
}

function rulesWithSelector(rules, selector, condPred) {
  return rules.filter(
    (r) => r.selectors.includes(selector) && (!condPred ? r.conditions.length === 0 : r.conditions.some(condPred)),
  );
}

function mergedDecls(rules, selector, condPred) {
  const out = {};
  for (const r of rulesWithSelector(rules, selector, condPred)) Object.assign(out, r.decls);
  return out;
}

const media900 = (c) => /^@media\s*\(max-width:\s*900px\)$/.test(c);
const container900 = (c) => /^@container\s*\(max-width:\s*900px\)$/.test(c);
const media1100 = (c) => /^@media\s*\(max-width:\s*1100px\)$/.test(c);
const container1100 = (c) => /^@container\s*\(max-width:\s*1100px\)$/.test(c);
const media640 = (c) => /^@media\s*\(max-width:\s*640px\)$/.test(c);

function hexToRgb(hex) {
  const h = String(hex).replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}

function relLuminance(hex) {
  const f = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const [r, g, b] = hexToRgb(hex).map(f);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
  const la = relLuminance(a);
  const lb = relLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function colorFallback(value) {
  const s = String(value || '').trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
  const m = /,\s*(#[0-9a-fA-F]{3,8})\s*\)\s*$/.exec(s);
  return m ? m[1] : '';
}

// ───────────────────────────── fixtures ─────────────────────────────

function fitMachine(id, score, extra) {
  return Object.assign(
    {
      id,
      online: true,
      busy: 0,
      fit: { machine: id, score, reasons: ['在线', '负载低'] },
      caps: { machine: id, os: 'Windows 11', cores: 8, memGB: 16, features: { pwsh: '7', ffmpeg: true } },
    },
    extra || {},
  );
}

function queuedTask(id, title, extra) {
  return Object.assign({ id, title, goal: title, status: 'queued', machine: 'worker-1', claimable: true }, extra || {});
}

// ═══════════════════════════════════════════════════════════════════════════
// U-01 布局 / 滚动 / 遮挡
// ═══════════════════════════════════════════════════════════════════════════

test('U-01 布局与遮挡：面板整页可滚、主区保底高度与桌宠安全区、窄屏隐藏桌宠且头部回归文档流', async () => {
  const stub = makeBoardStub({
    summary: () => makeResp(200, { ok: true, tasks: [queuedTask('t-1', '布局检查任务')], machines: [fitMachine('worker-1', 80)], nodeModels: {} }),
  });
  const { h, tree } = await boot(stub);
  assert.ok(h.styleText.includes('.dsb-main'), '应捕获到真实注入的样式表');
  const rules = parseCssStyles(h.styleText);

  // 桌面端：root 自己可滚动，主区不再被压成 0 高，底部给桌宠留出安全区
  const root = mergedDecls(rules, '.dsb-root');
  assert.equal(root.display, 'flex');
  assert.equal(root['flex-direction'], 'column');
  assert.equal(root['overflow-y'], 'auto', '根容器应可纵向滚动');
  assert.equal(root['overflow-x'], 'hidden', '根容器不应出现横向滚动条');
  assert.equal(root['min-height'], '0');
  const main = mergedDecls(rules, '.dsb-main');
  assert.equal(main.flex, '1 0 auto', '主区应按内容撑开而非被压扁');
  assert.equal(main['min-height'], '240px', '主区应保留最小高度');
  assert.equal(main.overflow, 'visible');
  assert.equal(main['padding-bottom'], '116px', '主区底部应为桌宠留出安全区');

  // 1100px 以下（媒体查询 + 容器查询）：整页滚动、机器卡单列、主区按内容撑开
  for (const [label, pred] of [
    ['@media 1100', media1100],
    ['@container 1100', container1100],
  ]) {
    const r = mergedDecls(rules, '.dsb-root', pred);
    assert.equal(r.display, 'block', `${label}: root 应改为块级整页滚动`);
    assert.equal(r['overflow-y'], 'auto', `${label}: root 纵向可滚`);
    assert.equal(r['overflow-x'], 'hidden', `${label}: root 不出现横向滚动`);
    const m = mergedDecls(rules, '.dsb-main', pred);
    assert.equal(m.flex, 'none', `${label}: main 不应再参与 flex 压缩`);
    assert.equal(m.overflow, 'visible', `${label}: main 内容完全可见`);
  }

  // 900px 以下（媒体查询 + 容器查询）：隐藏桌宠，避免遮挡操作按钮
  for (const [label, pred] of [
    ['@media 900', media900],
    ['@container 900', container900],
  ]) {
    const pet = mergedDecls(rules, '.dsbp', pred);
    assert.equal(String(pet.display || '').replace(/\s+/g, ''), 'none!important', `${label}: 窄屏必须隐藏桌宠`);
    const m = mergedDecls(rules, '.dsb-main', pred);
    assert.equal(m['padding-bottom'], '24px', `${label}: 窄屏桌宠隐藏后收窄底部留白`);
  }

  // 640px 以下：头部不再吸顶占屏
  const head640 = mergedDecls(rules, '.dsb-root>.dsb-head:first-child', media640);
  assert.equal(head640.position, 'static', '≤640px 头部应回到文档流');

  // 渲染侧：机器区标题行留白（padding 0 18px），任务照常渲染
  const machTitle = findNode(
    tree,
    (n) =>
      n.type === 'div' &&
      n.props &&
      n.props.style &&
      typeof n.props.style.padding === 'string' &&
      textOf(n).includes('机器 · 1 台'),
  );
  assert.ok(machTitle, '应渲染带标题行留白的「机器 · 1 台」容器');
  assert.equal(machTitle.props.style.padding, '0 18px');
  assert.ok(textOf(tree).includes('布局检查任务'));
});

// ═══════════════════════════════════════════════════════════════════════════
// U-02 派工失败 / 异常 / 成功 / 防重复提交
// ═══════════════════════════════════════════════════════════════════════════

test('U-02 派工失败反馈：建单失败或网络异常时原因留在弹窗内（role=alert）、关联确认按钮，且锁会释放可重试', async () => {
  const stub = makeBoardStub({
    summary: () =>
      makeResp(200, {
        ok: true,
        tasks: [],
        machines: [fitMachine('worker-1', 80)],
        nodeModels: { 'worker-1': { models: [{ provider: 'p', model: 'm1', name: 'M1' }] } },
      }),
    create: () => makeResp(200, { ok: false, error: '板子拒绝建单（磁盘已满）' }),
  });
  const { h, tree } = await boot(stub);
  let t = openDispatch(h, tree, '整理日志');
  let dialog = dispatchDialog(t);
  assert.ok(dialog, '填好目标点「派工」应打开弹窗');
  assert.equal(dialog.props.role, 'dialog');
  assert.equal(dialog.props['aria-modal'], 'true');
  assert.equal(dialog.props['aria-labelledby'], 'dsb-ask-title');

  // 1) 业务失败：ok:false
  let confirm = confirmDispatchButton(t);
  assert.ok(confirm, '弹窗内应有「确认派工」');
  assert.equal(confirm.props.disabled, false);
  confirm.props.onClick();
  t = await settle(h);
  dialog = dispatchDialog(t);
  assert.ok(dialog, '建单失败后弹窗必须保持打开，失败原因不能被藏在弹窗背后');
  const alert = findNode(dialog, (n) => n.props && n.props.id === 'dsb-ask-err');
  assert.ok(alert, '弹窗内应有 #dsb-ask-err 错误区');
  assert.equal(alert.props.role, 'alert');
  assert.equal(alert.props['aria-live'], 'assertive');
  assert.ok(textOf(alert).includes('建单失败'), '应说明是建单失败');
  assert.ok(textOf(alert).includes('板子拒绝建单（磁盘已满）'), '应展示具体失败原因');
  assert.ok(textOf(dialog).includes('板子拒绝建单（磁盘已满）'), '原因应可见于弹窗文本');
  confirm = confirmDispatchButton(t);
  assert.equal(confirm.props['aria-describedby'], 'dsb-ask-err', '失败后确认按钮应通过 aria-describedby 关联错误说明');
  // 全局条同样保留原因（但不作为唯一可见位置）
  const globalNet = findNode(t, (n) => hasClass(n, 'dsb-neterr'));
  assert.ok(globalNet && textOf(globalNet).includes('建单失败'));
  // 失败后锁已释放：把 /create 改成成功，再点一次确认应能发出并成功
  stub.handlers.create = () => makeResp(200, { ok: true, task_id: 't-after-fail' });
  confirmDispatchButton(t).props.onClick();
  t = await settle(h);
  assert.equal(dispatchDialog(t), null, '重试成功应关闭弹窗');
  assert.ok(findNode(t, (n) => n.props && n.props.id === 'dsb-ask-err') === null || !dispatchDialog(t));
  const notice = byClass(t, 'dsb-notice');
  assert.ok(notice && textOf(notice).includes('已派发：t-after-fail'), '成功应有明确回执');
  const creates = stub.calls.filter((c) => c.url.endsWith('/create'));
  assert.equal(creates.length, 2, '第一次失败 + 第二次成功 = 两次建单请求');
});

test('U-02 派工异常反馈：fetch 抛错时提示「派工异常：…」在弹窗内可见，派发中禁止 Esc/遮罩关闭且不重复建单', async () => {
  const stub = makeBoardStub({
    summary: () =>
      makeResp(200, { ok: true, tasks: [], machines: [fitMachine('worker-1', 80)], nodeModels: {} }),
    create: () => {
      throw new Error('socket hang up');
    },
  });
  const { h, tree } = await boot(stub);
  let t = openDispatch(h, tree, '网络抖动测试');
  confirmDispatchButton(t).props.onClick();
  t = await settle(h);
  let dialog = dispatchDialog(t);
  assert.ok(dialog, '异常后弹窗应保持打开');
  let alert = findNode(dialog, (n) => n.props && n.props.id === 'dsb-ask-err');
  assert.ok(alert, '异常应在弹窗内显示');
  assert.ok(textOf(alert).includes('派工异常：socket hang up'), '应展示异常原因，而非只留全局条');

  // 重新准备一个未决的成功请求，验证派发中的锁定
  const gate = deferred();
  let createCalls = 0;
  stub.handlers.create = () => {
    createCalls += 1;
    return gate.promise;
  };
  let confirm = confirmDispatchButton(t);
  confirm.props.onClick();
  confirm.props.onClick(); // 同一渲染节点的旧闭包再次触发
  await flushMicrotasks();
  assert.equal(createCalls, 1, '派发中重复点击不应重复建单');
  t = h.renderAndFlush().tree;
  dialog = dispatchDialog(t);
  assert.ok(dialog, '派发中弹窗不能消失');
  const sendingBtn = findNode(dialog, (n) => n.type === 'button' && textOf(n).trim() === '派发中…');
  assert.ok(sendingBtn, '派发中确认按钮文案应为「派发中…」');
  assert.equal(sendingBtn.props.disabled, true, '派发中确认按钮应禁用');
  const cancelBtn = buttonByText(dialog, '取消');
  assert.equal(cancelBtn.props.disabled, true, '派发中取消按钮应禁用');
  sendingBtn.props.onClick();
  assert.equal(createCalls, 1, '派发中再次点击「派发中…」也不应再发请求');

  // 派发中：Esc（弹窗 onKeyDown 与 window 级）与点遮罩都不得关闭
  const wrapper = dispatchWrapper(t);
  assert.ok(wrapper, '应能定位派工弹窗遮罩层');
  wrapper.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  wrapper.props.onKeyDown({ key: 'Tab', shiftKey: false, preventDefault() {}, stopPropagation() {} });
  wrapper.props.onClick({ target: wrapper, currentTarget: wrapper });
  h.emitWindow('keydown', { key: 'Escape' });
  t = h.renderAndFlush().tree;
  assert.ok(dispatchDialog(t), '派发中 Esc / 点遮罩不得关闭弹窗');
  assert.ok(textOf(t).includes('派发中…'));

  // 完成后：成功回执、目标清空、弹窗关闭
  gate.resolve(makeResp(200, { ok: true, task_id: 't-gate-1' }));
  await flushMicrotasks();
  await flushMicrotasks();
  t = h.renderAndFlush().tree;
  assert.equal(dispatchDialog(t), null, '派发完成后弹窗应关闭');
  const notice = byClass(t, 'dsb-notice');
  assert.ok(notice, '成功应有通知回执');
  assert.ok(textOf(notice).includes('已派发：t-gate-1'), '回执应带新任务号');
  assert.ok(textOf(notice).includes('worker-1'), '回执应说明目标机器');
  assert.equal(goalInput(t).props.value, '', '派发成功后目标输入框应清空');
  assert.equal(createCalls, 1, '整个等待期间只有一次建单请求');
  const creates = stub.calls.filter((c) => c.url.endsWith('/create'));
  assert.equal(creates.length, 2, '先前抛错一次 + 锁定窗口内只成功发出一次');
  const lastCreate = creates[creates.length - 1];
  assert.equal(lastCreate.body.machine, 'worker-1');
  assert.equal(lastCreate.body.dispatch, 'auto');
  assert.equal(lastCreate.body.mode, 'agent');
  assert.equal(lastCreate.body.goal, '网络抖动测试');
});

// ═══════════════════════════════════════════════════════════════════════════
// U-02 状态区分 / 草稿保留 / 降级
// ═══════════════════════════════════════════════════════════════════════════

test('U-02 状态区分：加载中 / 空态 / 离线可辨识，重连后不静默清空未提交草稿', async () => {
  // 1) 加载中：summary 未返回时为空态节点 loading + aria-busy=true
  const firstGate = deferred();
  let summaryMode = 'pending';
  const stub = makeBoardStub({
    summary: () => {
      if (summaryMode === 'pending') return firstGate.promise;
      if (summaryMode === 'empty') return makeResp(200, { ok: true, tasks: [], machines: [], nodeModels: {} });
      if (summaryMode === 'task') return makeResp(200, { ok: true, tasks: [queuedTask('t-old', '旧任务仍在')], machines: [fitMachine('worker-1', 80)], nodeModels: {} });
      if (summaryMode === 'offline') return makeResp(200, { ok: false, error: '板子离线（503）' });
      if (summaryMode === 'throw') throw new Error('ECONNREFUSED');
      return makeResp(200, { ok: true, tasks: [], machines: [] });
    },
  });
  const h = mountClient({ fetch: stub.fetchStub });
  let t = h.renderAndFlush().tree;
  let empty = byClass(t, 'dsb-empty');
  assert.ok(empty, '首次加载应渲染空态占位');
  assert.equal(empty.props['data-state'], 'loading', '数据未到时应为 loading 态');
  assert.equal(empty.props['aria-busy'], 'true');
  assert.equal(textOf(empty), '加载中…');
  assert.equal(empty.props.role, 'status');
  assert.equal(empty.props['aria-live'], 'polite');
  assert.equal(findNode(t, (n) => hasClass(n, 'dsb-err')), null, '加载中不应出现错误条');

  // 2) 空态：正常返回但没有任务
  summaryMode = 'empty';
  firstGate.resolve(makeResp(200, { ok: true, tasks: [], machines: [], nodeModels: {} }));
  t = await settle(h);
  empty = byClass(t, 'dsb-empty');
  assert.ok(empty);
  assert.equal(empty.props['data-state'], 'empty', '正常空数据应为 empty 态');
  assert.equal(empty.props['aria-busy'], 'false');
  assert.equal(textOf(empty), '没有任务');
  assert.equal(findNode(t, (n) => hasClass(n, 'dsb-err')), null, '正常空态不应出现错误条');

  // 3) 有数据后再断线（业务失败）：保留旧数据但明示可能过期
  const retryViaPoll = async () => {
    const iv = h.intervals.find((x) => x.ms === 8000);
    assert.ok(iv, '应存在 8s 轮询');
    iv.fn();
    await flushMicrotasks();
    await flushMicrotasks();
    return h.renderAndFlush().tree;
  };
  summaryMode = 'task';
  t = await retryViaPoll();
  assert.ok(textOf(t).includes('旧任务仍在'), '恢复后应显示任务');
  assert.equal(byClass(t, 'dsb-empty'), null);

  summaryMode = 'offline';
  t = await retryViaPoll();
  let errBar = findNode(t, (n) => hasClass(n, 'dsb-err') && textOf(n).includes('板子离线'));
  assert.ok(errBar, '业务失败应显示错误条与原因');
  assert.equal(errBar.props.role, 'alert');
  assert.ok(textOf(errBar).includes('（当前显示的是上次成功获取的数据，可能已过期）'), '保留旧数据时应提示可能过期');
  assert.ok(textOf(t).includes('旧任务仍在'), '断线后不应静默清空已有数据');
  assert.equal(byClass(t, 'dsb-empty'), null, '有旧数据可显示时不应显示空态');

  // 4) 未提交草稿：输入目标后刷新失败 / 重连成功都不应清空
  t = setGoal(h, t, '未提交的派工草稿');
  assert.equal(goalInput(t).props.value, '未提交的派工草稿');

  summaryMode = 'throw';
  const retryBtn = findNode(errBar, (n) => n.type === 'button' && textOf(n).trim() === '重试');
  assert.ok(retryBtn, '错误条应有「重试」按钮');
  retryBtn.props.onClick();
  t = await reload(h);
  errBar = findNode(t, (n) => hasClass(n, 'dsb-err') && textOf(n).includes('连接板子失败：ECONNREFUSED'));
  assert.ok(errBar, '网络异常应显示「连接板子失败：…」');
  assert.ok(textOf(errBar).includes('（当前显示的是上次成功获取的数据，可能已过期）'), '网络异常保留旧数据时也应提示可能过期');
  assert.ok(textOf(t).includes('旧任务仍在'), '网络异常不应清空已有任务');
  assert.equal(goalInput(t).props.value, '未提交的派工草稿', '刷新失败不得清空未提交的目标草稿');

  summaryMode = 'task';
  const retryBtn2 = findNode(errBar, (n) => n.type === 'button' && textOf(n).trim() === '重试');
  retryBtn2.props.onClick();
  t = await reload(h);
  assert.equal(findNode(t, (n) => hasClass(n, 'dsb-err') && textOf(n).includes('可能已过期')), null, '重连成功后过期提示应消失');
  assert.equal(goalInput(t).props.value, '未提交的派工草稿', '重连后不应静默清空未提交草稿');
  assert.ok(textOf(t).includes('旧任务仍在'));
});

test('U-02/U-03 首次离线：空态为 offline、aria-busy=false、文案「板子连不上」，不显示过期提示', async () => {
  const stub = makeBoardStub({
    summary: () => {
      throw new Error('connect ECONNREFUSED');
    },
  });
  const { tree } = await boot(stub);
  const empty = byClass(tree, 'dsb-empty');
  assert.ok(empty, '首次离线应渲染空态占位');
  assert.equal(empty.props['data-state'], 'offline', '离线空态应可辨识');
  assert.equal(empty.props['aria-busy'], 'false');
  assert.equal(textOf(empty), '板子连不上');
  const errBar = findNode(tree, (n) => hasClass(n, 'dsb-err') && textOf(n).includes('连接板子失败：connect ECONNREFUSED'));
  assert.ok(errBar, '应显示网络失败原因');
  assert.equal(textOf(errBar).includes('可能已过期'), false, '没有旧数据时不应提示「可能已过期」');
});

test('U-03 畸形 payload 归一化：降级提示不误判离线，合法条目照常渲染且整页不崩', async () => {
  let mode = 'garbage';
  const stub = makeBoardStub({
    summary: () => {
      if (mode === 'garbage') {
        return makeResp(200, { ok: true, tasks: 'not-an-array', machines: { bad: true }, nodeModels: ['x'], counts: { queued: 'NaN' } });
      }
      return makeResp(200, {
        ok: true,
        tasks: [
          queuedTask('t-good', '正常任务'),
          null,
          'bad-row',
          { id: 7, title: '数字ID任务', status: 'queued', machine: 'worker-1' },
        ],
        machines: [fitMachine('worker-1', 80), 42, { online: true, fit: { score: 60, reasons: ['在线'] } }],
        nodeModels: { 'worker-1': { models: [{ provider: 'p', model: 'm1', name: 'M1' }, null] } },
        counts: { queued: 'x' },
      });
    },
  });
  const { h, tree } = await boot(stub);
  // 第一轮：全坏数据 → 降级提示 + 正常 empty 空态（不是 offline，不是加载中）
  let errBar = findNode(tree, (n) => hasClass(n, 'dsb-err') && textOf(n).includes('数据格式异常'));
  assert.ok(errBar, '畸形 payload 应显示「数据格式异常」降级提示');
  assert.ok(textOf(errBar).includes('部分字段已自动降级忽略，未影响面板使用'));
  assert.equal(textOf(errBar).includes('可能已过期'), false, '降级成功响应不是离线，不应带过期提示');
  const empty = byClass(tree, 'dsb-empty');
  assert.ok(empty, '全坏数据归一化后应为空列表，显示空态而非崩溃');
  assert.equal(empty.props['data-state'], 'empty', '降级成功响应不是离线，空态应为 empty');
  assert.equal(empty.props['aria-busy'], 'false');
  assert.equal(textOf(empty), '没有任务');

  // 点击「重试」拿回部分可用的畸形 payload：合法条目保留、坏条目跳过、仍有降级提示
  mode = 'partial';
  const retry = findNode(errBar, (n) => n.type === 'button' && textOf(n).trim() === '重试');
  assert.ok(retry, '降级提示条应可重试');
  retry.props.onClick();
  const t = await reload(h);
  errBar = findNode(t, (n) => hasClass(n, 'dsb-err') && textOf(n).includes('数据格式异常'));
  assert.ok(errBar, '部分畸形数据仍应提示降级');
  assert.ok(textOf(t).includes('正常任务'), '合法任务应渲染');
  assert.ok(textOf(t).includes('数字ID任务'), '数字 id 应被归一化为字符串后正常渲染');
  assert.equal(textOf(t).includes('bad-row'), false, '非对象任务条目应被跳过');
  assert.equal(byClass(t, 'dsb-empty'), null, '有合法任务时不应显示空态');
  assert.ok(textOf(t).includes('worker-1'), '合法机器应渲染');
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'bad'), false, '不得发生原型污染');
  assert.equal({}.bad, undefined, '普通对象不应被注入属性');
});

// ═══════════════════════════════════════════════════════════════════════════
// U-02 任务动作反馈
// ═══════════════════════════════════════════════════════════════════════════

test('U-02 任务动作反馈：失败原因带提示显示在页面、成功有回执、空原因打回被拦下且不发请求', async () => {
  let claimMode = 'fail';
  const stub = makeBoardStub({
    summary: () =>
      makeResp(200, {
        ok: true,
        tasks: [queuedTask('t-ui-1', '可认领任务'), { id: 't-ui-2', title: '需打回任务', status: 'queued', machine: 'worker-1' }],
        machines: [fitMachine('worker-1', 80)],
        nodeModels: {},
      }),
    claim: () => {
      if (claimMode === 'fail') return makeResp(409, { ok: false, error: 'task already running', hint: '刷新后重试' });
      return makeResp(200, { ok: true });
    },
    release: () => makeResp(200, { ok: true }),
  });
  const { h, tree } = await boot(stub);
  let t = tree;

  // 找第一个可认领任务的「认领」按钮
  const row1 = findNode(t, (n) => hasClass(n, 'dsb-row') && textOf(n).includes('可认领任务'));
  assert.ok(row1, '应渲染任务行');
  const claimBtn = findNode(row1, (n) => n.type === 'button' && textOf(n).trim() === '认领');
  assert.ok(claimBtn, '可认领任务应有「认领」按钮');
  claimBtn.props.onClick();
  t = await settle(h);
  let actBar = findNode(t, (n) => hasClass(n, 'dsb-err') && textOf(n).includes('操作失败：task already running'));
  assert.ok(actBar, '动作失败应显示在页面错误条中');
  assert.ok(textOf(actBar).includes('刷新后重试'), 'hint 应一并展示（全角空格分隔）');
  assert.equal(actBar.props.role, 'alert');

  // 成功路径：/claim 成功 → 顶部 notice 有明确回执
  claimMode = 'ok';
  t = h.renderAndFlush().tree;
  const row1b = findNode(t, (n) => hasClass(n, 'dsb-row') && textOf(n).includes('可认领任务'));
  const claimBtn2 = findNode(row1b, (n) => n.type === 'button' && textOf(n).trim() === '认领');
  claimBtn2.props.onClick();
  t = await settle(h);
  const notice = byClass(t, 'dsb-notice');
  assert.ok(notice, '成功动作应有通知回执');
  assert.ok(textOf(notice).includes('已认领：t-ui-1'));

  // 空原因打回：直接拦下，不调用 /release，且给出具体原因
  const beforeRelease = stub.calls.filter((c) => c.url.endsWith('/release')).length;
  const row2 = findNode(t, (n) => hasClass(n, 'dsb-row') && textOf(n).includes('需打回任务'));
  assert.ok(row2);
  const blockBtn = findNode(row2, (n) => n.type === 'button' && textOf(n).trim() === '打回');
  assert.ok(blockBtn, '进行中任务应有「打回」按钮');
  blockBtn.props.onClick();
  t = await settle(h);
  const afterRelease = stub.calls.filter((c) => c.url.endsWith('/release')).length;
  assert.equal(afterRelease, beforeRelease, '空原因打回不应发 /release 请求');
  assert.ok(
    findNode(t, (n) => hasClass(n, 'dsb-err') && textOf(n).includes('打回必须填写原因')),
    '空原因打回应在页面显示「打回必须填写原因」',
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// U-03 模型列表边界：重复 / 缺失 / __proto__ / constructor / # / noModels
// ═══════════════════════════════════════════════════════════════════════════

function modelBoundarySummary() {
  const nodeModels = JSON.parse(
    '{"worker-1":{"models":[' +
      '{"provider":"p","model":"m1","name":"M1"},' +
      '{"provider":"p","model":"m1","name":"M1 重复"},' +
      '{"model":"m2","name":"M2","location":"local"},' +
      '{"provider":"p"},' +
      '{"provider":"","model":""},' +
      '{"model":"constructor","name":"Ctor model"},' +
      '{"provider":"__proto__","model":"constructor","name":"Proto ctor"},' +
      '{"model":"#hash","name":"Hash model"},' +
      '{"model":"constructor","name":"Ctor model 重复"}' +
      ']},"worker-2":{"models":[{"provider":"p","model":"m1","name":"M1"},{"provider":"p","model":"m2","name":"M2 w2"}]},' +
      '"__proto__":{"models":[{"provider":"proto","model":"g1","name":"Proto G1"}]},' +
      '"constructor":{"models":[{"model":"ctor-m","name":"Ctor M"}]}}',
  );
  return {
    ok: true,
    tasks: [],
    machines: [fitMachine('worker-1', 80), fitMachine('worker-2', 50), fitMachine('host', 99), fitMachine('worker-off', 40, { online: false })],
    nodeModels,
    defaultModel: 'team-default',
  };
}

test('U-03 模型列表边界：重复 / 缺失 / __proto__ / constructor / # 下 option 值去重、React key 稳定唯一，缺清单有占位', async () => {
  const stub = makeBoardStub({ summary: () => makeResp(200, modelBoundarySummary()) });
  const { h, tree } = await boot(stub);
  let t = openDispatch(h, tree, '模型边界测试');
  let dialog = dispatchDialog(t);
  assert.ok(dialog);
  assert.ok(textOf(dialog).includes('派给谁？'));

  // 初始：openDispatchModal 选中推荐分最高的在线副机 worker-1
  let sel = modelSelect(t);
  assert.ok(sel, '弹窗应有派工模型下拉');
  assert.equal(sel.props.value, '');
  let info = assertKeysStableAndUnique(sel, 'worker-1');
  let opts = optionSummary(sel);
  // follow + 去重后的 4 个模型（m1 重复只留一项、空 provider/model 跳过、constructor 重复只留一项）
  assert.deepEqual(
    opts.map((o) => o.value),
    ['', 'm2', 'p/m1', 'constructor', '__proto__/constructor', '#hash'],
    'worker-1 下拉应按顺序列出 follow、本机组 m2、其他组 p/m1 及特殊值模型且去重',
  );
  assert.equal(opts[0].key, 'mv:__follow__');
  assert.ok(opts[0].text.includes('团队默认 team-default'), '跟随默认应展示团队默认模型');
  assert.equal(opts.filter((o) => o.value === 'constructor').length, 1, '重复的 constructor 模型应只出现一次');
  assert.ok(info.groups.some((g) => g.props.key === 'mg:local' && textOf(g).includes('M2')));
  assert.ok(info.groups.some((g) => g.props.key === 'mg:other' && textOf(g).includes('Proto ctor')));

  // 渲染稳定性：无改动重渲染，key 与顺序保持稳定
  const firstSnapshot = JSON.stringify(opts);
  t = h.renderAndFlush().tree;
  sel = modelSelect(t);
  assert.equal(JSON.stringify(optionSummary(sel)), firstSnapshot, '重复渲染时 option 的 key/value/顺序应稳定');

  // 选择特殊值模型 '__proto__/constructor' 与 'constructor' 都保持原值且不触发告警
  sel.props.onChange({ target: { value: '__proto__/constructor' } });
  t = h.renderAndFlush().tree;
  sel = modelSelect(t);
  assert.equal(sel.props.value, '__proto__/constructor');
  assert.equal(findNode(dispatchDialog(t), (n) => n.props && n.props.id === 'dsb-model-warn'), null, '已上报模型不应告警');
  sel.props.onChange({ target: { value: 'constructor' } });
  t = h.renderAndFlush().tree;
  sel = modelSelect(t);
  assert.equal(sel.props.value, 'constructor');
  assert.ok(optionSummary(sel).some((o) => o.value === 'constructor' && o.key === 'mv:constructor'));
  assert.equal(findNode(dispatchDialog(t), (n) => n.props && n.props.id === 'dsb-model-warn'), null);
  assertKeysStableAndUnique(sel, '选中 constructor 后');

  // 切到「自动」卡片：只列在线副机交集 + 各键专属模型（含 __proto__ / constructor 组）
  const autoCard = pickCard(t, '自动（最闲的在线副机）');
  assert.ok(autoCard, '应有「自动」机器卡');
  autoCard.props.onClick();
  t = h.renderAndFlush().tree;
  sel = modelSelect(t);
  assertKeysStableAndUnique(sel, '自动模式');
  opts = optionSummary(sel);
  const values = opts.map((o) => o.value);
  assert.ok(opts.some((o) => o.key === 'mv:__follow__' && o.value === ''));
  assert.equal(values.filter((v) => v === 'p/m1').length, 1, '两台在线副机的交集模型 p/m1 只应出现一次');
  assert.ok(values.includes('p/m2'), 'worker-2 专属模型应列出');
  assert.ok(values.includes('m2'), 'worker-1 专属模型应列出');
  assert.ok(values.includes('__proto__/constructor'), '特殊值模型应列出');
  assert.ok(values.includes('constructor'));
  assert.ok(values.includes('#hash'));
  assert.ok(values.includes('proto/g1'), '__proto__ 键下的模型应作为普通自有键列出');
  assert.ok(values.includes('ctor-m'), 'constructor 键下的模型应作为普通自有键列出');
  assert.equal(values.includes('__dsb_no_models__'), false, '有模型时不应出现缺清单占位');
  // 专属分组：四个自有键各成一组，且 key 使用 mx:N（不使用 __proto__ 作为 React key）
  const groupKeys = findAll(sel, (n) => n.type === 'optgroup').map((g) => g.props.key);
  assert.deepEqual(groupKeys, ['mg:other', 'mx:0', 'mx:1', 'mx:2', 'mx:3']);
  const groupLabels = findAll(sel, (n) => n.type === 'optgroup').map((g) => g.props.label);
  assert.ok(groupLabels.includes('worker-1 · 专属'));
  assert.ok(groupLabels.includes('worker-2 · 专属'));
  assert.ok(groupLabels.includes('__proto__ · 专属'));
  assert.ok(groupLabels.includes('constructor · 专属'));
  // 再次渲染仍然稳定
  const autoSnapshot = JSON.stringify(optionSummary(sel));
  t = h.renderAndFlush().tree;
  assert.equal(JSON.stringify(optionSummary(modelSelect(t))), autoSnapshot, '自动模式重渲染 key 应稳定');
  // 选择列表中的 '#hash'、'constructor' 等值仍能正常保留
  sel = modelSelect(t);
  sel.props.onChange({ target: { value: '#hash' } });
  t = h.renderAndFlush().tree;
  assert.equal(modelSelect(t).props.value, '#hash');
  assertKeysStableAndUnique(modelSelect(t), '自动模式选中 #hash 后');
  // 没有历史记忆污染：普通对象原型没被 __proto__ 组污染
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'proto'), false);
});

test('U-03 模型清单缺失 / 非数组 / 机器缺 ID：显示缺清单占位而非静默隐藏，anon 机器仍可选且 key 唯一', async () => {
  const stub = makeBoardStub({
    summary: () =>
      makeResp(200, {
        ok: true,
        tasks: [],
        // 第二台机器缺 id → 归一化为 anon-m2；nodeModels 的 models 非数组 → 归一化为 []
        machines: [fitMachine('worker-1', 70), { online: true, fit: { score: 60, reasons: ['在线'] } }],
        nodeModels: { 'worker-1': { models: 'not-an-array' } },
      }),
  });
  const { h, tree } = await boot(stub);
  // 有降级提示但不影响使用
  assert.ok(findNode(tree, (n) => hasClass(n, 'dsb-err') && textOf(n).includes('数据格式异常')));
  let t = openDispatch(h, tree, '缺清单测试');
  let dialog = dispatchDialog(t);
  assert.ok(dialog, '降级场景下派工弹窗仍应能打开');
  // 缺 id 的机器归一化为 anon-m2，并出现在机器卡中
  const anonCard = pickMachine(t, 'anon-m2');
  assert.ok(anonCard, '缺 ID 的在线机器应归一化为 anon-m2 并渲染为可选卡片');
  // worker-1 已选中、模型清单被归一化为空 → 缺清单占位（disabled sentinel）
  let sel = modelSelect(t);
  let opts = optionSummary(sel);
  assert.deepEqual(opts.map((o) => o.value), ['', '__dsb_no_models__'], '没有可选模型时应给出 follow + 置灰占位');
  assert.equal(opts[0].key, 'mv:__follow__');
  assert.equal(opts[1].key, 'mv:__none__');
  assert.equal(opts[1].disabled, true, '缺清单占位应为 disabled');
  assert.ok(opts[1].text.includes('该机器未上报模型清单（跟随默认）'));
  assertKeysStableAndUnique(sel, 'worker-1 缺清单');
  // 切到缺 ID 的 anon-m2：无 nodeModels 条目 → 同样给占位，不崩溃
  pickMachine(t, 'anon-m2').props.onClick();
  t = h.renderAndFlush().tree;
  sel = modelSelect(t);
  opts = optionSummary(sel);
  assert.deepEqual(opts.map((o) => o.value), ['', '__dsb_no_models__']);
  assertKeysStableAndUnique(sel, 'anon-m2 缺清单');
  assert.equal(pickMachine(t, 'anon-m2').props['aria-pressed'], true, '点击后 anon-m2 应为选中态');
  // 选中一个已被归一化丢弃的模型值（模拟旧选择残留）→ 保留值 + 告警 + 已选模型 option（key 不与 follow 冲突）
  sel.props.onChange({ target: { value: 'p/m1' } });
  t = h.renderAndFlush().tree;
  sel = modelSelect(t);
  opts = optionSummary(sel);
  assert.equal(sel.props.value, 'p/m1', '未知模型值不应被静默清空');
  assert.equal(sel.props['aria-invalid'], 'true');
  assert.equal(sel.props['aria-describedby'], 'dsb-model-warn');
  assert.ok(opts.some((o) => o.value === 'p/m1' && o.key === 'mv:__selected__:p/m1'), '应追加「已选模型（当前目标未上报）」选项');
  assertKeysStableAndUnique(sel, 'anon-m2 已选模型未上报');
  const warn = findNode(dispatchDialog(t), (n) => n.props && n.props.id === 'dsb-model-warn');
  assert.ok(warn && textOf(warn).includes('所选模型 p/m1 不在当前目标机器的模型清单中'));
  assert.equal(warn.props.role, 'status');
  assert.equal(warn.props['aria-live'], 'polite');
});

// ═══════════════════════════════════════════════════════════════════════════
// U-02/U-03 切换机器保留已选模型 + 显式告警 + 键盘操作
// ═══════════════════════════════════════════════════════════════════════════

test('U-02/U-03 切换目标机器不清空已选模型：不可用时保留值并显式告警，可用时告警消失；键盘可选中机器卡', async () => {
  const stub = makeBoardStub({
    summary: () =>
      makeResp(200, {
        ok: true,
        tasks: [],
        machines: [fitMachine('worker-1', 80), fitMachine('worker-2', 50)],
        nodeModels: {
          'worker-1': { models: [{ provider: 'p', model: 'm1', name: 'M1' }, { model: 'w1-only', name: 'W1 Only' }] },
          'worker-2': { models: [{ provider: 'p', model: 'm1', name: 'M1' }] },
        },
      }),
  });
  const { h, tree } = await boot(stub);
  let t = openDispatch(h, tree, '切机保留模型草稿');
  assert.ok(dispatchDialog(t));
  assert.equal(textOf(pickMachine(t, 'worker-1')).includes('worker-1'), true);
  // 默认选中 worker-1；选一个只有 worker-1 才有的模型
  let sel = modelSelect(t);
  assert.equal(pickMachine(t, 'worker-1').props['aria-pressed'], true, '初始应推荐并选中 worker-1');
  sel.props.onChange({ target: { value: 'w1-only' } });
  t = h.renderAndFlush().tree;
  sel = modelSelect(t);
  assert.equal(sel.props.value, 'w1-only');
  assert.equal(findNode(dispatchDialog(t), (n) => n.props && n.props.id === 'dsb-model-warn'), null, '在 worker-1 上可用，不应告警');
  assertKeysStableAndUnique(sel, 'worker-1 选中 w1-only');

  // 鼠标点击 worker-2：模型值保留不动，但出现显式告警（不再静默回落「跟随默认」）
  pickMachine(t, 'worker-2').props.onClick();
  t = h.renderAndFlush().tree;
  sel = modelSelect(t);
  assert.equal(pickMachine(t, 'worker-2').props['aria-pressed'], true, '点击后 worker-2 应为选中态');
  assert.equal(pickMachine(t, 'worker-1').props['aria-pressed'], false);
  assert.equal(sel.props.value, 'w1-only', '切换机器后已选模型不得被静默清空');
  assert.equal(sel.props['aria-invalid'], 'true');
  assert.equal(sel.props['aria-describedby'], 'dsb-model-warn');
  let warn = findNode(dispatchDialog(t), (n) => n.props && n.props.id === 'dsb-model-warn');
  assert.ok(warn, '模型在新目标不可用时应显式告警');
  assert.ok(textOf(warn).includes('所选模型 w1-only 不在当前目标机器的模型清单中'));
  assert.equal(warn.props.role, 'status');
  assert.equal(warn.props['aria-live'], 'polite');
  assertKeysStableAndUnique(sel, 'worker-2 保留 w1-only 告警态');
  assert.ok(optionSummary(sel).some((o) => o.value === 'w1-only' && o.key === 'mv:__selected__:w1-only'), '应显示已选模型占位 option');
  const confirm = confirmDispatchButton(t);
  assert.ok(confirm && confirm.props.disabled === false, '切到在线的 worker-2 后应仍可确认派工（保留用户选择并告警，而非拦死）');
  assert.equal(goalInput(t).props.value, '切机保留模型草稿', '顶部目标草稿不应被切机清空');

  // 键盘（空格）选回 worker-1：键盘与鼠标同路径，模型值仍保留、告警消失
  const w1 = pickMachine(t, 'worker-1');
  let prevented = false;
  w1.props.onKeyDown({ key: ' ', preventDefault() { prevented = true; } });
  assert.equal(prevented, true, '空格选卡应 preventDefault 防页面滚动');
  t = h.renderAndFlush().tree;
  sel = modelSelect(t);
  assert.equal(pickMachine(t, 'worker-1').props['aria-pressed'], true, '键盘空格应选中 worker-1');
  assert.equal(sel.props.value, 'w1-only', '键盘切机后已选模型同样保留');
  assert.equal(sel.props['aria-invalid'], undefined);
  assert.equal(sel.props['aria-describedby'], undefined);
  assert.equal(findNode(dispatchDialog(t), (n) => n.props && n.props.id === 'dsb-model-warn'), null, '回到可用机器后告警应消失');
  assertKeysStableAndUnique(sel, 'worker-1 恢复可用');

  // 键盘（Enter）切到「自动」：仍保留已选模型值（自动模式下 w1-only 在各机专属分组里可选）
  const auto = pickCard(t, '自动（最闲的在线副机）');
  let prevented2 = false;
  auto.props.onKeyDown({ key: 'Enter', preventDefault() { prevented2 = true; } });
  assert.equal(prevented2, true);
  t = h.renderAndFlush().tree;
  sel = modelSelect(t);
  assert.equal(pickCard(t, '自动（最闲的在线副机）').props['aria-pressed'], true, 'Enter 应选中自动卡');
  assert.equal(sel.props.value, 'w1-only', '切到自动模式也不应静默清空已选模型');
  assert.ok(optionSummary(sel).some((o) => o.value === 'w1-only'), '自动模式的专属分组应仍包含 w1-only');
  assert.equal(findNode(dispatchDialog(t), (n) => n.props && n.props.id === 'dsb-model-warn'), null, '自动模式分组中包含该模型，不应告警');
  assert.ok(textOf(dispatchDialog(t)).includes('切机保留模型草稿'), '弹窗内仍应展示目标草稿');

  // Esc 关闭弹窗后目标草稿仍保留，可重新打开继续
  const wrapper = dispatchWrapper(t);
  wrapper.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  t = h.renderAndFlush().tree;
  assert.equal(dispatchDialog(t), null, 'Esc 应关闭派工弹窗');
  assert.equal(goalInput(t).props.value, '切机保留模型草稿', '取消弹窗不应清空未提交目标');
  const reopenBtn = buttonByText(t, '派工');
  reopenBtn.props.onClick();
  t = h.renderAndFlush().tree;
  assert.ok(dispatchDialog(t), '再次点派工应能重新打开弹窗');
  assert.equal(goalInput(t).props.value, '切机保留模型草稿', '重新打开弹窗后顶部仍未提交的目标草稿应保留');
  assert.ok(textOf(dispatchDialog(t)).includes('切机保留模型草稿'), '重开后弹窗内仍展示目标草稿');
});

// ═══════════════════════════════════════════════════════════════════════════
// U-03 假密码框 / 按钮层级 / 语义
// ═══════════════════════════════════════════════════════════════════════════

test('U-03 真实可用性：配对弹窗不再渲染假密码框，机器卡「安装更新」降级为普通按钮，派工弹窗错误/告警语义完整', async () => {
  const stub = makeBoardStub({
    summary: () =>
      makeResp(200, {
        ok: true,
        tasks: [],
        machines: [fitMachine('worker-1', 80)],
        nodeModels: { 'worker-1': { models: [{ provider: 'p', model: 'm1', name: 'M1' }] } },
      }),
    identity: () => makeResp(200, { ok: true, machine: 'host-node' }),
    pair: () =>
      makeResp(200, {
        ok: true,
        role: 'operator',
        code: 'UI03OK',
        svg: '<svg>OK</svg>',
        expires_at: Math.floor(Date.now() / 1000) + 120,
        payload: { u: 'http://192.168.1.10:8965' },
      }),
  });
  const { h, tree } = await boot(stub);
  let t = tree;

  // 1) 机器卡「安装更新」：在线副机卡片上存在，但不再带 primary 高权重
  const updateBtn = buttonByText(t, '安装更新');
  assert.ok(updateBtn, '在线副机卡片应显示「安装更新」按钮（ident.machine=host-node 与 worker-1 不同）');
  assert.equal(hasClass(updateBtn, 'dsb-btn'), true);
  assert.equal(hasClass(updateBtn, 'primary'), false, '「安装更新」不应再是主 CTA（primary）');

  // 2) 扫码配对弹窗：无假密码框/掩码值，改为如实说明
  const pairBtn = findNode(t, (n) => n.type === 'button' && hasClass(n, 'dsb-pair-btn'));
  assert.ok(pairBtn, '应有扫码配对按钮');
  pairBtn.props.onClick();
  await flushMicrotasks();
  await flushMicrotasks();
  t = h.renderAndFlush().tree;
  const pairModal = findNode(t, (n) => hasClass(n, 'dsb-modal') && textOf(n).includes('手机扫码配对'));
  assert.ok(pairModal, '应打开手机扫码配对弹窗');
  const pairInputs = findAll(pairModal, (n) => n.type === 'input');
  assert.equal(pairInputs.some((i) => i.props && i.props.type === 'password'), false, '不应存在 type=password 的假密码框');
  assert.equal(pairInputs.some((i) => /^\*{6,}$/.test(String((i.props && i.props.value) || ''))), false, '不应存在掩码星号值输入框');
  assert.equal(textOf(pairModal).includes('****************'), false, '不应渲染硬编码的假密码掩码');
  assert.ok(textOf(pairModal).includes('一次性设备令牌仅在手机扫码兑换成功后下发'), '应显示如实的令牌说明');
  assert.ok(textOf(pairModal).includes('UI03OK'), '正常配对码应照常展示');
  // 关闭配对弹窗，继续后面的断言
  const closePair = findNode(pairModal, (n) => n.type === 'button' && textOf(n).trim() === '关闭');
  assert.ok(closePair);
  closePair.props.onClick();
  t = h.renderAndFlush().tree;

  // 3) 派工弹窗的告警/错误语义：role=status / role=alert + aria 关联（此处选一个未上报的模型触发 status）
  t = openDispatch(h, t, '语义检查');
  let sel = modelSelect(t);
  sel.props.onChange({ target: { value: 'unknown-model' } });
  t = h.renderAndFlush().tree;
  sel = modelSelect(t);
  const warn = findNode(dispatchDialog(t), (n) => n.props && n.props.id === 'dsb-model-warn');
  assert.ok(warn && warn.props.role === 'status' && warn.props['aria-live'] === 'polite');
  assert.equal(sel.props['aria-invalid'], 'true');
  assert.equal(sel.props['aria-describedby'], 'dsb-model-warn');
  assertKeysStableAndUnique(sel, '未知模型告警态');
});

// ═══════════════════════════════════════════════════════════════════════════
// U-03 对比度 / 主题变量 / reduced-motion
// ═══════════════════════════════════════════════════════════════════════════

test('U-03 对比度与主题：浅色下桌宠气泡/状态条/危险按钮满足 WCAG AA，离线态不靠透明降权，respects prefers-reduced-motion', async () => {
  const stub = makeBoardStub();
  const { h } = await boot(stub);
  const rules = parseCssStyles(h.styleText);
  assert.ok(rules.length > 50, '应解析出真实 CSS 规则');

  // 1) 浅色危险按钮（离线卡的「移除」/清理入口）：#82071e on #ffffff
  const danger = mergedDecls(rules, '.dsb-root[data-theme="light"] .dsb-btn.danger');
  assert.ok(danger.color, '应有浅色主题 danger 按钮颜色规则');
  const dangerColor = colorFallback(danger.color);
  assert.ok(/^#[0-9a-fA-F]{6}$/.test(dangerColor), 'light danger 颜色应为显式高对比色值');
  assert.ok(contrastRatio(dangerColor, '#ffffff') >= 4.5, `light danger 文本对比度应 ≥4.5（实际 ${contrastRatio(dangerColor, '#ffffff').toFixed(2)}）`);

  // 2) 浅色桌宠状态条变量与对比度
  const petLight = mergedDecls(rules, '.dsbp[data-theme="light"]');
  const stripBg = petLight['--dsbp-strip-bg'];
  const stripFg = petLight['--dsbp-strip-fg'];
  assert.ok(/^#[0-9a-fA-F]{6}$/.test(stripBg) && /^#[0-9a-fA-F]{6}$/.test(stripFg));
  assert.ok(contrastRatio(stripFg, stripBg) >= 4.5, '浅色状态条正文对比度应 ≥4.5');
  for (const k of ['--dsbp-strip-q', '--dsbp-strip-r', '--dsbp-strip-b', '--dsbp-strip-d', '--dsbp-strip-x']) {
    const c = petLight[k];
    assert.ok(c && /^#[0-9a-fA-F]{6}$/.test(c), `浅色桌宠应定义 ${k}`);
    assert.ok(contrastRatio(c, stripBg) >= 4.5, `${k} 在浅色状态条上对比度应 ≥4.5（实际 ${contrastRatio(c, stripBg).toFixed(2)}）`);
  }
  // 状态条与气泡的配色必须走变量，不能把深色写死
  const bubbleBase = mergedDecls(rules, '.dsbp-bubble');
  assert.equal(String(bubbleBase.background || '').replace(/\s+/g, ''), 'var(--dsbp-bubble-bg)');
  assert.equal(String(bubbleBase.color || '').replace(/\s+/g, ''), 'var(--dsbp-bubble-fg)');
  const stripBase = mergedDecls(rules, '.dsbp-strip');
  assert.equal(String(stripBase.background || '').replace(/\s+/g, ''), 'var(--dsbp-strip-bg)');
  assert.equal(String(stripBase.color || '').replace(/\s+/g, ''), 'var(--dsbp-strip-fg)');
  assert.equal(String(mergedDecls(rules, '.dsbp-strip span').color || '').replace(/\s+/g, ''), 'var(--dsbp-strip-fg)');

  // 3) 浅色桌宠气泡：正文与次要文字对比度
  const bubbleLight = mergedDecls(rules, '.dsbp[data-theme="light"] .dsbp-bubble');
  const bBg = colorFallback(petLight['--dsbp-bubble-bg']) || colorFallback(bubbleLight.background);
  const bFg = colorFallback(petLight['--dsbp-bubble-fg']) || colorFallback(bubbleLight.color);
  assert.ok(/^#[0-9a-fA-F]{6}$/.test(bBg) && /^#[0-9a-fA-F]{6}$/.test(bFg), '浅色气泡应有明确定义的背景/前景兜底色');
  assert.ok(contrastRatio(bFg, bBg) >= 4.5, `浅色气泡正文对比度应 ≥4.5（实际 ${contrastRatio(bFg, bBg).toFixed(2)}）`);
  // 气泡正文颜色变量在 .dsbp[data-theme="light"] 上定义了浅色前景（若宿主未注入 --dsw-alias-* 则用兜底浅色）
  const bFgLightVar = colorFallback(petLight['--dsbp-bubble-fg']);
  assert.equal(bFgLightVar.toLowerCase(), '#1f2328', '浅色气泡前景兜底应为深色文字');
  const sub = mergedDecls(rules, '.dsbp[data-theme="light"] .dsbp-bubble .m');
  assert.equal(sub.opacity, '1', '浅色气泡次要文字不应再叠加透明度降低对比度');
  const subColor = colorFallback(sub.color);
  assert.ok(subColor && contrastRatio(subColor, bBg) >= 4.5, `浅色气泡 .m 次要文字对比度应 ≥4.5（实际 ${subColor ? contrastRatio(subColor, bBg).toFixed(2) : 'N/A'}）`);
  const chip = mergedDecls(rules, '.dsbp[data-theme="light"] .dsbp-bubble .row');
  assert.equal(String(chip.opacity), '1');
  // 浅色 chip 配色对比度（.q/.r/.b/.d）
  for (const cls of ['q', 'r', 'b', 'd']) {
    const cRule = mergedDecls(rules, `.dsbp[data-theme="light"] .dsbp-chip.${cls}`);
    const fg = colorFallback(cRule.color);
    const bg = colorFallback(cRule.background);
    assert.ok(fg && bg, `应有浅色 chip.${cls} 配色`);
    assert.ok(contrastRatio(fg, bg) >= 4.5, `浅色 chip.${cls} 对比度应 ≥4.5（实际 ${contrastRatio(fg, bg).toFixed(2)}）`);
  }

  // 4) 离线 / 关闭态不再靠低透明度“变淡”：opacity:1 + 语义色
  const offline = mergedDecls(rules, '.dsb-empty[data-state="offline"]');
  assert.equal(offline.opacity, '1', '离线空态 opacity 应为 1（不以透明降权牺牲对比度）');
  assert.ok(String(offline.color || '').includes('var(--dsb-bad)'), '离线空态应使用错误语义色');
  const loading = mergedDecls(rules, '.dsb-empty[data-state="loading"]');
  assert.equal(loading.opacity, '1');
  const emptyState = mergedDecls(rules, '.dsb-empty[data-state="empty"]');
  assert.ok(Number(emptyState.opacity) >= 0.8, '空态轻量降权但不过度变淡');
  assert.equal(mergedDecls(rules, '.dsb-pill.off').opacity, '1');
  assert.equal(mergedDecls(rules, '.dsb-tag.st-off').opacity, '1');
  // 浅色主题下 .dsb-empty 等不应再被额外压到 opacity:1（已被更具体规则覆盖）—— 此处校验浅色浮层文字覆盖规则存在
  const lightNote = mergedDecls(rules, '.dsb-root[data-theme="light"] .dsb-note');
  assert.equal(lightNote.opacity, '1');

  // 5) 全局 :focus-visible 焦点环
  const focusRing = mergedDecls(rules, '.dsb-root :focus-visible');
  assert.ok(String(focusRing.outline || '').includes('2px solid'));

  // 6) prefers-reduced-motion：禁用动画与过渡，且覆盖桌宠
  const rmRules = rules.filter((r) => r.conditions.some((c) => /prefers-reduced-motion\s*:\s*reduce/.test(c)));
  assert.ok(rmRules.length >= 1, '应存在 prefers-reduced-motion 媒体查询规则');
  const rmSelectors = new Set();
  const rmDecls = {};
  for (const r of rmRules) {
    for (const s of r.selectors) rmSelectors.add(s);
    Object.assign(rmDecls, r.decls);
  }
  assert.ok(rmSelectors.has('.dsbp'), 'reduced-motion 应覆盖桌宠本体');
  assert.ok(rmSelectors.has('.dsbp *'), 'reduced-motion 应覆盖桌宠子元素');
  assert.ok(rmSelectors.has('.dsb-root *'), 'reduced-motion 应覆盖面板内元素');
  assert.equal(String(rmDecls.animation || '').replace(/\s+/g, ''), 'none!important');
  assert.equal(String(rmDecls.transition || '').replace(/\s+/g, ''), 'none!important');
  assert.equal(String(rmDecls['scroll-behavior'] || '').replace(/\s+/g, ''), 'auto!important');
});

// ═══════════════════════════════════════════════════════════════════════════
// U-04 桌宠：主题跟随
// ═══════════════════════════════════════════════════════════════════════════

test('U-04 桌宠主题：跟随已保存主题 / 系统 prefers-color-scheme，主题事件即时切换 data-theme', async () => {
  const stub = makeBoardStub();
  const findPet = (h) => {
    const pet = h.created.find((e) => e.id === 'dsb-pet-root');
    assert.ok(pet, 'mountPet 应把 #dsb-pet-root 挂到 document.body');
    return pet;
  };

  // 1) 已保存 light 优先于系统 dark
  let { h } = await boot(stub, { localStorage: { 'dsh-board-theme': 'light' } });
  let pet = findPet(h);
  assert.equal(pet.getAttribute('data-theme'), 'light', '已保存 light 主题应生效');
  assert.equal(pet.getAttribute('role'), 'button');
  assert.equal(pet.tabIndex, 0);

  // 2) 已保存 dark 优先于系统 light
  ({ h } = await boot(stub, { localStorage: { 'dsh-board-theme': 'dark' }, prefersLight: true }));
  pet = findPet(h);
  assert.equal(pet.getAttribute('data-theme'), 'dark', '已保存 dark 应优先于系统浅色');

  // 3) 未保存时跟随 prefers-color-scheme: light
  ({ h } = await boot(stub, { prefersLight: true }));
  pet = findPet(h);
  assert.equal(pet.getAttribute('data-theme'), 'light', '未保存时应跟随系统浅色');

  // 4) 未保存且系统非浅色 → dark；主题事件 detail 立即切换；detail 缺失时重新解析
  ({ h } = await boot(stub, { prefersLight: false }));
  pet = findPet(h);
  assert.equal(pet.getAttribute('data-theme'), 'dark', '默认应为深色');
  h.emitWindow('dsh-board-theme-change', { detail: 'light' });
  assert.equal(pet.getAttribute('data-theme'), 'light', '主题事件 detail=light 应即时切换');
  h.emitWindow('dsh-board-theme-change', { detail: 'dark' });
  assert.equal(pet.getAttribute('data-theme'), 'dark', '主题事件 detail=dark 应即时切换');
  h.storage.set('dsh-board-theme', 'light');
  h.emitWindow('dsh-board-theme-change', { detail: null });
  assert.equal(pet.getAttribute('data-theme'), 'light', 'detail 缺失时应按当前保存/系统偏好重新解析');
  // 只认 light/dark，其它 detail 回退到解析结果
  h.storage.set('dsh-board-theme', 'dark');
  h.emitWindow('dsh-board-theme-change', { detail: 'bogus' });
  assert.equal(pet.getAttribute('data-theme'), 'dark', '非法 detail 应回退到 resolvePetTheme');
});

// ═══════════════════════════════════════════════════════════════════════════
// U-04 桌宠：收起态键盘 / 指针行为一致 + 气泡开关 + 拖动阈值
// ═══════════════════════════════════════════════════════════════════════════

function petParts(h) {
  const pet = h.created.find((e) => e.id === 'dsb-pet-root');
  assert.ok(pet, '应存在 #dsb-pet-root');
  const bubble = pet.children.find((c) => elHasClass(c, 'dsbp-bubble'));
  const strip = pet.children.find((c) => elHasClass(c, 'dsbp-strip'));
  assert.ok(bubble, '桌宠应有气泡元素');
  assert.ok(strip, '桌宠应有状态条元素');
  return { pet, bubble, strip };
}

test('U-04 桌宠收起态：Enter / 空格 / 轻点指针都能一致展开（不直接弹气泡），再次按键/点击切换气泡，Esc 与右键行为保持', async () => {
  const stub = makeBoardStub();
  const { h } = await boot(stub, { localStorage: { 'dsh-board-pet-collapsed': '1' } });
  const { pet, bubble, strip } = petParts(h);
  const COL = 'dsh-board-pet-collapsed';

  // 初始：收起态（26×34、opacity .75、状态条与气泡隐藏）
  assert.equal(pet.style.width, '26px');
  assert.equal(pet.style.height, '34px');
  assert.equal(pet.style.opacity, '0.75');
  assert.equal(strip.style.display, 'none');
  assert.equal(bubble.style.display, 'none');
  assert.equal(h.storage.get(COL), '1');

  const assertExpandedNoBubble = (label) => {
    assert.equal(pet.style.width, '134px', `${label}: 应恢复到默认宽度`);
    assert.equal(pet.style.height, '180px', `${label}: 应恢复到默认高度`);
    assert.equal(pet.style.opacity, '1', `${label}: 应恢复不透明`);
    assert.equal(strip.style.display, 'flex', `${label}: 展开后状态条恢复显示`);
    assert.equal(h.storage.get(COL), '0', `${label}: 收起状态应持久化为展开`);
    assert.equal(bubble.style.display, 'none', `${label}: 收起态展开不应顺带弹出气泡（与展开态点击切换气泡保持一致的两步语义）`);
  };
  const collapseByContextMenu = () => {
    const ev = pet.dispatch('contextmenu', {});
    assert.equal(ev.defaultPrevented, true, '右键应收起/展开并由桌宠处理默认菜单');
    assert.equal(pet.style.width, '26px');
    assert.equal(strip.style.display, 'none');
    assert.equal(bubble.style.display, 'none');
    assert.equal(h.storage.get(COL), '1');
  };

  // (a) 收起态 Enter → 展开，不直接弹气泡
  let ev = pet.dispatch('keydown', { key: 'Enter' });
  assert.equal(ev.defaultPrevented, true, 'Enter 应 preventDefault');
  assertExpandedNoBubble('Enter');

  // 展开态：Enter 切换气泡显示；再按 Enter 收起；空格同语义；Esc 收起气泡
  ev = pet.dispatch('keydown', { key: 'Enter' });
  assert.equal(ev.defaultPrevented, true);
  assert.equal(bubble.style.display, 'block', '展开态 Enter 应打开气泡');
  ev = pet.dispatch('keydown', { key: 'Enter' });
  assert.equal(bubble.style.display, 'none', '再次 Enter 应关闭气泡');
  ev = pet.dispatch('keydown', { key: ' ' });
  assert.equal(ev.defaultPrevented, true, '空格应 preventDefault 防页面滚动');
  assert.equal(bubble.style.display, 'block', '展开态空格应打开气泡');
  pet.dispatch('keydown', { key: 'Escape' });
  assert.equal(bubble.style.display, 'none', 'Esc 应收起气泡');
  assert.equal(pet.style.width, '134px', 'Esc 只收起气泡，不收起桌宠本体');

  // (b) 收起态空格 → 展开，不直接弹气泡
  collapseByContextMenu();
  ev = pet.dispatch('keydown', { key: ' ' });
  assert.equal(ev.defaultPrevented, true, '收起态空格也应 preventDefault');
  assertExpandedNoBubble('空格');

  // (c) 收起态轻点指针（移动 <6px）→ 展开，不直接弹气泡
  collapseByContextMenu();
  const down = pet.dispatch('pointerdown', { button: 0, clientX: 400, clientY: 300, pointerId: 3 });
  assert.equal(down.defaultPrevented, true, 'pointerdown 应 preventDefault 防选中');
  assert.equal(pet.classList.contains('dragging'), true);
  h.emitWindow('pointerup', { clientX: 401, clientY: 300, pointerId: 3 });
  assert.equal(pet.classList.contains('dragging'), false, 'pointerup 后应移除 dragging 类');
  assertExpandedNoBubble('指针轻点');

  // 展开态指针轻点：切换气泡开/关（原先良好交互保留）
  pet.dispatch('pointerdown', { button: 0, clientX: 500, clientY: 400, pointerId: 4 });
  h.emitWindow('pointerup', { clientX: 501, clientY: 400, pointerId: 4 });
  assert.equal(bubble.style.display, 'block', '展开态轻点应打开气泡');
  pet.dispatch('pointerdown', { button: 0, clientX: 500, clientY: 400, pointerId: 5 });
  h.emitWindow('pointerup', { clientX: 500, clientY: 401, pointerId: 5 });
  assert.equal(bubble.style.display, 'none', '展开态再次轻点应关闭气泡');
  // 非左键 pointerdown 不进入拖拽/点击逻辑
  const rightDown = pet.dispatch('pointerdown', { button: 2, clientX: 500, clientY: 400, pointerId: 6 });
  assert.equal(rightDown.defaultPrevented, false, '非左键 pointerdown 应直接忽略');
  h.emitWindow('pointerup', { clientX: 500, clientY: 400, pointerId: 6 });
  assert.equal(bubble.style.display, 'none', '非左键拖拽序列不应改变气泡');

  // 收起态轻点后再次空格（此时已展开）→ 打开气泡
  collapseByContextMenu();
  pet.dispatch('pointerdown', { button: 0, clientX: 600, clientY: 500, pointerId: 7 });
  h.emitWindow('pointerup', { clientX: 600, clientY: 500, pointerId: 7 });
  assert.equal(pet.style.width, '134px');
  assert.equal(bubble.style.display, 'none');
  pet.dispatch('keydown', { key: ' ' });
  assert.equal(bubble.style.display, 'block', '收起→轻点展开→空格应打开气泡');
});

test('U-04 桌宠拖动：超过阈值的拖动移动位置不误触气泡；收起态拖动不展开；非左键与拖后 pointerup 不切换', async () => {
  const stub = makeBoardStub();
  const { h } = await boot(stub);
  const { pet, bubble, strip } = petParts(h);
  assert.equal(pet.style.width, '134px');
  assert.equal(pet.style.height, '180px');
  assert.equal(pet.style.opacity, '1');
  assert.equal(strip.style.display, 'flex');
  assert.equal(bubble.style.display, 'none');
  // 初始位置：右下角（1280 - 134 - 18 = 1128；800 - 180 - 18 = 602）
  assert.equal(pet.style.left, '1128px');
  assert.equal(pet.style.top, '602px');

  // 拖动 40/20px：位置更新、气泡不弹、不触发收起/展开
  pet.dispatch('pointerdown', { button: 0, clientX: 500, clientY: 300, pointerId: 1 });
  h.emitWindow('pointermove', { clientX: 460, clientY: 280 });
  assert.equal(pet.style.left, '1088px', '拖动中位置应跟随指针');
  assert.equal(pet.style.top, '582px');
  h.emitWindow('pointerup', { clientX: 460, clientY: 280, pointerId: 1 });
  assert.equal(pet.style.left, '1088px');
  assert.equal(pet.style.top, '582px');
  assert.equal(bubble.style.display, 'none', '拖动后不应误触气泡开关');
  assert.equal(pet.classList.contains('dragging'), false);
  const savedPos = JSON.parse(h.storage.get('dsh-board-pet-pos') || 'null');
  assert.ok(savedPos && savedPos.left === 1088 && savedPos.top === 582, '拖动后位置应持久化');

  // 拖动被边界钳制：横向最多移出 40% 宽度（仍可抓回），纵向不得移出屏幕上方
  pet.dispatch('pointerdown', { button: 0, clientX: 100, clientY: 100, pointerId: 2 });
  h.emitWindow('pointermove', { clientX: -5000, clientY: -5000 });
  const clampedLeft = parseInt(pet.style.left, 10);
  const clampedTop = parseInt(pet.style.top, 10);
  assert.ok(clampedLeft >= -54 && clampedLeft <= 1280, `横向应钳制在 [-W*0.4, innerWidth-W*0.6] 内，实际 ${clampedLeft}`);
  assert.ok(clampedTop >= 0 && clampedTop <= 800, `纵向应钳制在可视区内，实际 ${clampedTop}`);
  h.emitWindow('pointerup', { clientX: -5000, clientY: -5000, pointerId: 2 });
  assert.equal(bubble.style.display, 'none');

  // 收起态拖动（移动 >= 6px）：只移动不展开
  const COL = 'dsh-board-pet-collapsed';
  pet.dispatch('contextmenu', {});
  assert.equal(pet.style.width, '26px');
  pet.dispatch('pointerdown', { button: 0, clientX: 300, clientY: 300, pointerId: 8 });
  h.emitWindow('pointermove', { clientX: 360, clientY: 340 });
  h.emitWindow('pointerup', { clientX: 360, clientY: 340, pointerId: 8 });
  assert.equal(pet.style.width, '26px', '收起态拖动不应展开桌宠');
  assert.equal(h.storage.get(COL), '1');
  assert.equal(bubble.style.display, 'none');

  // 未按下时收到的 pointermove / pointerup 应被忽略
  const leftBefore = pet.style.left;
  const strayMove = h.emitWindow('pointermove', { clientX: 900, clientY: 500 });
  h.emitWindow('pointerup', { clientX: 900, clientY: 500, pointerId: 9 });
  assert.equal(strayMove.defaultPrevented, false);
  assert.equal(pet.style.left, leftBefore, '未开始拖拽时 pointermove 不应改变位置');
});
