import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CLIENT_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');

function makeDomNode(tag) {
  const children = [];
  return {
    tagName: String(tag || 'div').toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    tabIndex: -1,
    title: '',
    style: {},
    children,
    parentNode: null,
    classList: { add() {}, remove() {}, contains() { return false; } },
    setAttribute() {},
    getAttribute() { return null; },
    appendChild(c) { c.parentNode = this; children.push(c); return c; },
    removeChild(c) { const i = children.indexOf(c); if (i >= 0) children.splice(i, 1); return c; },
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll() { return []; },
  };
}

/**
 * 轻量但严格执行 React 18 Rules of Hooks（#300）与 class ErrorBoundary 语义的微型 Fiber 协调器：
 * - 每个函数组件 fiber 独立记录首次挂载的 hook 槽位总数；更新渲染若中途抛错被非 class 边界吞掉并返回元素，
 *   立即抛出模拟 React 18 的 `Minified React error #300` 并冒泡至外层 HostBoundary。
 * - 只有带 `static getDerivedStateFromError` 的 class 组件能安全捕获子树渲染异常，不破坏子 fiber hook 契约。
 */
function makeStrictReactRuntime() {
  let currentFiber = null;
  const pendingEffects = [];
  const fibers = new Map();

  class Component {
    constructor(props) {
      this.props = props || {};
      this.state = null;
    }
    setState(partial) {
      this.state = Object.assign({}, this.state || {}, typeof partial === 'function' ? partial(this.state, this.props) : partial);
    }
  }
  Component.prototype.isReactComponent = {};

  function getFiber(key, type) {
    let f = fibers.get(key);
    if (!f || f.type !== type) {
      f = { key, type, hooks: [], hookCount: -1, instance: null };
      fibers.set(key, f);
    }
    return f;
  }

  let rerenderCb = null;
  const React = {
    Component,
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(8) };
    },
    useState(init) {
      if (!currentFiber) throw new Error('Minified React error #321');
      const f = currentFiber;
      const idx = f.hookIdx++;
      if (idx >= f.hooks.length) {
        f.hooks.push(typeof init === 'function' ? init() : init);
      }
      const setter = (next) => {
        f.hooks[idx] = typeof next === 'function' ? next(f.hooks[idx]) : next;
        if (rerenderCb) rerenderCb();
      };
      return [f.hooks[idx], setter];
    },
    useRef(init) {
      if (!currentFiber) throw new Error('Minified React error #321');
      const f = currentFiber;
      const idx = f.hookIdx++;
      if (idx >= f.hooks.length) f.hooks.push({ current: init });
      return f.hooks[idx];
    },
    useEffect(fn, deps) {
      if (!currentFiber) throw new Error('Minified React error #321');
      const f = currentFiber;
      const idx = f.hookIdx++;
      const prev = f.hooks[idx];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, i) => d !== prev.deps[i]);
      if (changed) {
        f.hooks[idx] = { deps, cleanup: prev && prev.cleanup };
        pendingEffects.push({ fiber: f, idx, fn });
      }
    },
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
  };

  function renderNode(node, pathKey = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((c, i) => renderNode(c, `${pathKey}[${i}]`));
    }
    if (typeof node.type === 'function') {
      const isClass = Boolean(node.type.prototype && node.type.prototype.isReactComponent);
      const f = getFiber(pathKey, node.type);
      if (isClass) {
        if (!f.instance) f.instance = new node.type(node.props);
        f.instance.props = Object.assign({}, node.props, { children: node.children });
        try {
          const out = f.instance.render();
          return renderNode(out, `${pathKey}>c`);
        } catch (err) {
          if (typeof node.type.getDerivedStateFromError === 'function') {
            const nextState = node.type.getDerivedStateFromError(err);
            f.instance.setState(nextState);
            if (typeof f.instance.componentDidCatch === 'function') {
              f.instance.componentDidCatch(err, { componentStack: pathKey });
            }
            const fb = f.instance.render();
            return renderNode(fb, `${pathKey}>fb`);
          }
          throw err;
        }
      } else {
        const prevFiber = currentFiber;
        currentFiber = f;
        f.hookIdx = 0;
        let out;
        try {
          out = node.type(node.props);
        } finally {
          currentFiber = prevFiber;
        }
        // React 18 #300 不变量：函数组件若吞掉异常提前返回导致 hooks 减少，直接抛 #300
        if (f.hookCount >= 0 && f.hookIdx < f.hookCount) {
          throw new Error(`Minified React error #300: Rendered fewer hooks than expected (${f.hookIdx} < ${f.hookCount})`);
        }
        f.hookCount = f.hookIdx;
        return renderNode(out, `${pathKey}>f`);
      }
    }
    return {
      type: node.type,
      props: node.props,
      children: (node.children || []).map((c, i) => renderNode(c, `${pathKey}.${i}`)),
    };
  }

  function flushEffects() {
    while (pendingEffects.length) {
      const eff = pendingEffects.shift();
      if (eff.fiber.hooks[eff.idx]?.cleanup) {
        try { eff.fiber.hooks[eff.idx].cleanup(); } catch { /* ignore */ }
      }
      const cleanup = eff.fn();
      if (typeof cleanup === 'function') eff.fiber.hooks[eff.idx].cleanup = cleanup;
    }
  }

  return {
    React,
    mount(rootEl, onUpdate) {
      rerenderCb = onUpdate || null;
      const tree = renderNode(rootEl, 'root');
      flushEffects();
      return tree;
    },
    rerender(rootEl) {
      const tree = renderNode(rootEl, 'root');
      flushEffects();
      return tree;
    },
  };
}

function flattenText(node, out = []) {
  if (node == null || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const c of node) flattenText(c, out); return out; }
  if (node.children) for (const c of node.children) flattenText(c, out);
  return out;
}

function hasClass(node, cls) {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some((c) => hasClass(c, cls));
  const cn = String((node.props && node.props.className) || '');
  if (cn.split(/\s+/).includes(cls)) return true;
  return (node.children || []).some((c) => hasClass(c, cls));
}

function loadPanelWithStrictReact({ src = CLIENT_SRC, fetchImpl } = {}) {
  const rt = makeStrictReactRuntime();
  const body = makeDomNode('body');
  const head = makeDomNode('head');
  const doc = {
    hidden: false,
    body,
    head,
    createElement: (t) => makeDomNode(t),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const win = {
    React: rt.React,
    innerWidth: 1280,
    innerHeight: 800,
    location: { origin: 'http://127.0.0.1:8965', href: 'http://127.0.0.1:8965/' },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    CustomEvent: class {},
    __ModuleLoader__: {
      load(spec) {
        this._mod = spec.factory(() => rt.React);
      },
    },
  };
  const sandbox = {
    window: win,
    document: doc,
    React: rt.React,
    localStorage: win.localStorage,
    console: { log() {}, warn() {}, error() {} },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => { fn(); return 1; },
    MutationObserver: class { observe() {} disconnect() {} },
    fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({ ok: true, tasks: [], machines: [] }), text: async () => '{}' })),
    URL,
    URLSearchParams,
    encodeURIComponent,
    AbortController,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox, { filename: 'lib/client.js' });
  let PanelSafe = null;
  const slots = {
    inject(_s, fn) { if (typeof fn === 'function') fn(); return () => {}; },
    register(meta, comp) { if (meta && meta.name === 'main') PanelSafe = comp; return () => {}; },
  };
  const dispose = win.__ModuleLoader__._mod.apply({ slots, effect() {} });
  return { rt, PanelSafe, win, dispose };
}

test('EB-01: PanelSafe 为真实 React 类组件 ErrorBoundary，更新渲染中途抛错不触发 #300/#321 且不逸出到 HostBoundary', async () => {
  // 注入一个仅在更新渲染（第 1 个 hook 后、后续 hook 前）抛 TypeError 的故障点，精准复现 ui-render.md 的 #321/#300 机制
  const anchor = "const [data, setData] = React.useState(null)";
  assert.ok(CLIENT_SRC.includes(anchor));
  const patched = CLIENT_SRC.replace(
    anchor,
    `${anchor}\n      if (data && data.__boomMidRender) { throw new TypeError('simulated mid-render boom'); }`,
  );

  const { rt, PanelSafe, win, dispose } = loadPanelWithStrictReact({
    src: patched,
    fetchImpl: async (url) => {
      const u = String(url);
      const mkResp = (obj) => ({ ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) });
      if (u.endsWith('/summary')) return mkResp({ ok: true, __boomMidRender: true, tasks: [], machines: [] });
      return mkResp({ ok: true, token: 'sess-eb01' });
    },
  });

  // 1) 结构契约：必须是真正的 React 类组件 ErrorBoundary
  assert.equal(typeof PanelSafe, 'function');
  assert.ok(PanelSafe.prototype && PanelSafe.prototype.isReactComponent, 'PanelSafe 必须是 React.Component 子类');
  assert.equal(typeof PanelSafe.getDerivedStateFromError, 'function', 'PanelSafe 必须实现 static getDerivedStateFromError');
  assert.equal(typeof PanelSafe.prototype.componentDidCatch, 'function', 'PanelSafe 必须实现 componentDidCatch');

  // 2) 外层 HostBoundary 包裹 PanelSafe：若 PanelSafe 触发 #300/#321 就会逸出到 HostBoundary
  let hostCaught = null;
  class HostBoundary extends rt.React.Component {
    constructor(props) { super(props); this.state = { err: null }; }
    static getDerivedStateFromError(err) { hostCaught = err; return { err }; }
    render() {
      if (this.state && this.state.err) return rt.React.createElement('div', { className: 'host-err' }, 'HOST BOUNDARY CAUGHT: ' + String(this.state.err));
      return rt.React.createElement(PanelSafe, null);
    }
  }

  const rootEl = rt.React.createElement(HostBoundary, null);
  let latestTree = rt.mount(rootEl, () => { latestTree = rt.rerender(rootEl); });
  assert.equal(hostCaught, null, '初始挂载不得出错');
  assert.ok(hasClass(latestTree, 'dsb-root'), '初始挂载应正常渲染 .dsb-root');

  // 等待异步 fetch('/summary') 完成并触发更新渲染（在中途抛 TypeError）
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(hostCaught, null, `异常不得逸出到 HostBoundary（实际：${hostCaught}）`);
  assert.ok(!hasClass(latestTree, 'host-err'), '不得渲染 HOST BOUNDARY CAUGHT');
  assert.ok(hasClass(latestTree, 'dsb-panel-err'), '应由 PanelSafe 局部降级展示 .dsb-panel-err');

  const text = flattenText(latestTree).join(' ');
  assert.ok(text.includes('调度台渲染出错（已降级，未整槽白屏）'), text);
  assert.ok(!text.includes('TypeError') && !text.includes('simulated mid-render boom'), `降级文案不得暴露原始 TypeError/堆栈：${text}`);
  assert.ok(win.__dsbCrash && win.__dsbCrash.kind === 'panel-render', '应记录 window.__dsbCrash 诊断');
  if (typeof dispose === 'function') dispose();
});

test('EB-02: 畸形 /summary 回包（tasks/machines 非数组、null 项、nodeModels 含 null）更新渲染不崩且友好降级', async () => {
  const cases = [
    { name: 'tasks 为字符串', payload: { ok: true, tasks: 'bad', machines: [] } },
    { name: 'tasks 含 null 与非对象', payload: { ok: true, tasks: [null, 'oops', { id: 't1', status: 'queued', title: '正常任务' }], machines: [] } },
    { name: 'machines 为字符串', payload: { ok: true, tasks: [], machines: 'bad' } },
    {
      name: 'nodeModels 含 null 项与 models 含 null',
      payload: {
        ok: true,
        tasks: [],
        machines: [{ id: 'worker-1', online: true }],
        nodeModels: { 'worker-1': { models: [null, { model: 'qwen2.5', provider: 'local' }] }, 'worker-2': null },
      },
      openDispatch: true,
    },
  ];

  for (const c of cases) {
    let src = CLIENT_SRC;
    if (c.openDispatch) {
      src = src.replace('const [ask, setAsk] = React.useState(false)', 'const [ask, setAsk] = React.useState(true)');
    }
    const { rt, PanelSafe, dispose } = loadPanelWithStrictReact({
      src,
      fetchImpl: async (url) => {
        const u = String(url);
        const mkResp = (obj) => ({ ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) });
        if (u.endsWith('/summary')) return mkResp(c.payload);
        return mkResp({ ok: true, token: 'sess-eb02' });
      },
    });

    let hostCaught = null;
    class HostBoundary extends rt.React.Component {
      constructor(props) { super(props); this.state = { err: null }; }
      static getDerivedStateFromError(err) { hostCaught = err; return { err }; }
      render() {
        if (this.state && this.state.err) return rt.React.createElement('div', { className: 'host-err' }, 'HOST BOUNDARY CAUGHT');
        return rt.React.createElement(PanelSafe, null);
      }
    }

    const rootEl = rt.React.createElement(HostBoundary, null);
    let latestTree = rt.mount(rootEl, () => { latestTree = rt.rerender(rootEl); });
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(hostCaught, null, `[${c.name}] 不得逸出到 HostBoundary：${hostCaught}`);
    assert.ok(hasClass(latestTree, 'dsb-root'), `[${c.name}] 宿主槽位 .dsb-root 必须保持挂载`);
    const text = flattenText(latestTree).join(' ');
    assert.ok(text.includes('数据格式异常'), `[${c.name}] 应展示本地化局部降级提示，实得：${text.slice(0, 200)}`);
    assert.ok(!/TypeError|ReferenceError|Minified React error/i.test(text), `[${c.name}] 不得泄露原始异常细节`);
    if (typeof dispose === 'function') dispose();
  }
});
