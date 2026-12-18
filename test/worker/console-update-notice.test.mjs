import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CLIENT_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');

function flattenText(node, out = []) {
  if (node == null || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const c of node) flattenText(c, out);
    return out;
  }
  if (node && typeof node === 'object') {
    if (Array.isArray(node.children)) flattenText(node.children, out);
    else if (node.props && node.props.children != null) flattenText(node.props.children, out);
  }
  return out;
}

function findAll(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const c of node) findAll(c, pred, out);
    return out;
  }
  if (pred(node)) out.push(node);
  if (Array.isArray(node.children)) findAll(node.children, pred, out);
  else if (node.props && node.props.children != null) findAll(node.props.children, pred, out);
  return out;
}

function findFirst(node, pred) {
  return findAll(node, pred)[0] || null;
}

function makeFakeDomNode(tag) {
  const children = [];
  const attrs = new Map();
  const listeners = new Map();
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    style: {},
    children,
    parentNode: null,
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k); },
    appendChild(c) { c.parentNode = node; children.push(c); return c; },
    removeChild(c) {
      const i = children.indexOf(c);
      if (i >= 0) children.splice(i, 1);
      c.parentNode = null;
      return c;
    },
    addEventListener(t, fn) {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t).add(fn);
    },
    removeEventListener(t, fn) {
      if (listeners.has(t)) listeners.get(t).delete(fn);
    },
    querySelectorAll() { return []; },
  };
  return node;
}

/**
 * 轻量有状态 React 夹具：支持 useState / useRef / useEffect（含 deps 变化与 cleanup），
 * 真实渲染 Panel 并在点击 / 键盘事件后重新渲染，验证可见 UI 与焦点回位行为。
 */
function mountPanel({ initialDoctor = null, clipboardCalls = [] } = {}) {
  const DOCTOR_ANCHOR = 'const [doctor, setDoctor] = React.useState(null)';
  assert.ok(CLIENT_SRC.includes(DOCTOR_ANCHOR), 'lib/client.js 应包含 doctor state 锚点');
  const patchedSrc = initialDoctor
    ? CLIENT_SRC.replace(DOCTOR_ANCHOR, `const [doctor, setDoctor] = React.useState(${JSON.stringify(initialDoctor)})`)
    : CLIENT_SRC;

  const states = [];
  const refs = [];
  const effects = [];
  const cleanups = [];
  let stateIdx = 0;
  let refIdx = 0;
  let effectIdx = 0;
  let pendingEffects = [];
  let modExports = null;
  let activeElement = null;

  const body = makeFakeDomNode('body');
  const head = makeFakeDomNode('head');
  const doc = {
    hidden: false,
    body,
    head,
    get activeElement() { return activeElement; },
    set activeElement(v) { activeElement = v; },
    createElement: (tag) => makeFakeDomNode(tag),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };

  function depsChanged(prev, next) {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  const fakeReact = {
    createElement: (type, props, ...children) => ({
      type,
      props: props || {},
      children: children.flat(8).filter((c) => c !== null && c !== undefined && c !== false),
    }),
    useState(init) {
      const idx = stateIdx++;
      if (!(idx in states)) {
        states[idx] = typeof init === 'function' ? init() : init;
      }
      const setState = (val) => {
        states[idx] = typeof val === 'function' ? val(states[idx]) : val;
      };
      return [states[idx], setState];
    },
    useRef(init) {
      const idx = refIdx++;
      if (!(idx in refs)) refs[idx] = { current: init };
      return refs[idx];
    },
    useEffect(fn, deps) {
      const idx = effectIdx++;
      const prev = effects[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        pendingEffects.push({ idx, fn, deps });
      }
    },
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    Component: class {},
  };

  const win = {
    React: fakeReact,
    innerWidth: 1280,
    innerHeight: 800,
    location: { origin: 'http://127.0.0.1:8965', href: 'http://127.0.0.1:8965/' },
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    },
    __ModuleLoader__: {
      load(spec) {
        modExports = spec.factory(() => fakeReact);
      },
    },
  };

  const sandbox = {
    window: win,
    document: doc,
    React: fakeReact,
    navigator: {
      clipboard: {
        writeText: async (txt) => {
          clipboardCalls.push(String(txt));
        },
      },
    },
    localStorage: win.localStorage,
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame: () => {},
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, token: 't', counts: {}, machines: [], tasks: [] }),
    }),
    URL,
    Date,
    Math,
    Promise,
    JSON,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
  };

  vm.runInNewContext(patchedSrc, sandbox);
  let PanelComp = null;
  modExports.apply({
    slots: {
      inject(name, fn) { if (typeof fn === 'function') fn(); },
      register(def, comp) { if (def && def.name === 'main') PanelComp = comp; return () => {}; },
    },
    on() {},
  });
  assert.ok(PanelComp, '应能从 client bundle 拿到 Panel 组件');

  // 穿透 PanelSafe ErrorBoundary 拿到内部渲染函数
  function renderTree() {
    stateIdx = 0;
    refIdx = 0;
    effectIdx = 0;
    pendingEffects = [];

    let rootEl = (PanelComp.prototype && typeof PanelComp.prototype.render === 'function')
      ? new PanelComp({}).render()
      : PanelComp({});
    while (rootEl && typeof rootEl.type === 'function') {
      if (rootEl.type.prototype && typeof rootEl.type.prototype.render === 'function') {
        const inst = new rootEl.type(rootEl.props || {});
        inst.props = { ...(rootEl.props || {}), children: rootEl.children.length === 1 ? rootEl.children[0] : rootEl.children };
        rootEl = inst.render();
      } else {
        rootEl = rootEl.type(rootEl.props || {});
      }
    }

    // 绑定带 ref 的对话框节点为可聚焦 mock 元素
    const dialogs = findAll(rootEl, (n) => n.props && (n.props.role === 'dialog' || n.props.id === 'dsb-update-guide-panel'));
    for (const d of dialogs) {
      if (d.props.ref && typeof d.props.ref === 'object') {
        const focusEl = {
          tagName: 'DIV',
          role: 'dialog',
          focused: false,
          focus() {
            this.focused = true;
            activeElement = this;
          },
          querySelectorAll() { return []; },
        };
        d.props.ref.current = focusEl;
      }
    }

    const toRun = pendingEffects;
    pendingEffects = [];
    for (const eff of toRun) {
      if (typeof cleanups[eff.idx] === 'function') {
        cleanups[eff.idx]();
        cleanups[eff.idx] = null;
      }
      effects[eff.idx] = { deps: eff.deps };
      const cleanup = eff.fn();
      if (typeof cleanup === 'function') cleanups[eff.idx] = cleanup;
    }

    return rootEl;
  }

  return {
    render: renderTree,
    doc,
    getActiveElement: () => activeElement,
    setActiveElement: (el) => { activeElement = el; },
  };
}

test('CU-01: 有更新时点击顶部版本徽标应打开可见升级指引（不得静默无变化）', async () => {
  const clipboardCalls = [];
  const app = mountPanel({
    initialDoctor: {
      ok: true,
      version: '2.9.4',
      installedVersion: '2.9.4',
      latestVersion: '2.10.2',
      updateAvailable: true,
      role: 'worker',
      checks: [],
    },
    clipboardCalls,
  });

  let tree = app.render();
  const pill = findFirst(tree, (n) => String(n.props?.className || '').includes('dsb-v'));
  assert.ok(pill, '应渲染版本 pill');
  assert.equal(pill.type, 'button', '有更新的版本 pill 应为真实 button 元素而非 span role=button');
  assert.equal(pill.props['aria-expanded'], 'false', '未展开时 aria-expanded 应为 false');

  // 初始未打开弹窗
  assert.equal(
    findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel'),
    null,
    '初始不应显示升级指引弹窗',
  );

  // 模拟触发按钮获得焦点并点击
  const triggerEl = {
    id: 'version-pill-trigger',
    focusCalls: 0,
    focus() {
      this.focusCalls += 1;
      app.setActiveElement(this);
    },
  };
  app.setActiveElement(triggerEl);
  pill.props.onClick({ currentTarget: triggerEl, preventDefault() {}, stopPropagation() {} });

  tree = app.render();
  const dialog = findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel');
  assert.ok(dialog, '点击有更新的版本 pill 后必须打开可见升级指引面板');
  assert.equal(dialog.props.role, 'region');

  const dialogText = flattenText(dialog).join(' ');
  assert.match(dialogText, /2\.9\.4/, '升级指引应显示当前运行版本');
  assert.match(dialogText, /2\.10\.2/, '升级指引应显示最新版本');
  assert.match(dialogText, /插件管理|插件市场|原生/, '升级指引应说明官方在线升级路径');
  assert.match(dialogText, /GitHub Releases/, '升级指引应说明 GitHub Releases 离线包路径');
  assert.match(dialogText, /dsh plugin --profile web add @wfcj\/dsh-job-board@2\.10\.2/, '升级指引应提供可复制的升级命令');

  // 复制命令按钮可用
  const copyBtn = findFirst(dialog, (n) => n.type === 'button' && flattenText(n).join('').includes('复制升级命令'));
  assert.ok(copyBtn, '升级指引应包含「复制升级命令」按钮');
  await copyBtn.props.onClick();
  assert.deepEqual(clipboardCalls, ['dsh plugin --profile web add @wfcj/dsh-job-board@2.10.2']);

  // GitHub Release 链接带安全属性
  const releaseLink = findFirst(dialog, (n) => n.type === 'a' && String(n.props?.href || '').includes('/releases/tag/v2.10.2'));
  assert.ok(releaseLink, '升级指引应提供指向 v2.10.2 的 GitHub Release 链接');
  assert.equal(releaseLink.props.rel, 'noopener noreferrer');

  // Esc 关闭后弹窗消失且焦点回到触发按钮
  assert.equal(typeof dialog.props.onKeyDown, 'function', '升级指引面板应支持键盘事件');
  let prevented = false;
  dialog.props.onKeyDown({
    key: 'Escape',
    preventDefault() { prevented = true; },
    stopPropagation() {},
  });
  assert.equal(prevented, true, '按 Esc 应阻止默认冒泡');

  tree = app.render();
  assert.equal(findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel'), null, '按 Esc 后升级指引面板应关闭');
  assert.equal(app.getActiveElement(), triggerEl, '关闭后焦点必须回到触发按钮');
  assert.ok(triggerEl.focusCalls >= 1, '关闭后应实际调用触发按钮 focus()');
});

test('CU-02: 更新横幅提供可操作「查看升级指引」按钮，点关闭按钮后同样焦点回位', () => {
  const app = mountPanel({
    initialDoctor: {
      ok: true,
      version: '2.9.4',
      installedVersion: '2.9.4',
      latestVersion: '2.10.2',
      updateAvailable: true,
      role: 'worker',
      checks: [],
    },
  });

  let tree = app.render();
  const bannerBtn = findFirst(tree, (n) => n.type === 'button' && flattenText(n).join('').includes('查看升级指引'));
  assert.ok(bannerBtn, '更新横幅应提供可点击的「查看升级指引」按钮');

  const triggerEl = {
    id: 'banner-trigger',
    focusCalls: 0,
    focus() {
      this.focusCalls += 1;
      app.setActiveElement(this);
    },
  };
  app.setActiveElement(triggerEl);
  bannerBtn.props.onClick({ currentTarget: triggerEl, preventDefault() {}, stopPropagation() {} });

  tree = app.render();
  const dialog = findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel');
  assert.ok(dialog, '点击横幅按钮应打开升级指引面板');

  const closeBtn = findFirst(dialog, (n) => n.type === 'button' && flattenText(n).join('').trim() === '关闭');
  assert.ok(closeBtn, '升级指引 dialog 应有「关闭」按钮');
  closeBtn.props.onClick();

  tree = app.render();
  assert.equal(findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel'), null, '点击关闭后面板应消失');
  assert.equal(app.getActiveElement(), triggerEl, '点击关闭后焦点应回到横幅触发按钮');
});

test('CU-03: 无更新或自检离线时不显示更新区块且保留版本 pill 原有语义', () => {
  // 1) 无更新
  const appNoUpdate = mountPanel({
    initialDoctor: {
      ok: true,
      version: '2.10.2',
      installedVersion: '2.10.2',
      latestVersion: '2.10.2',
      updateAvailable: false,
      role: 'owner',
      checks: [],
    },
  });
  let tree = appNoUpdate.render();
  const allText = flattenText(tree).join(' ');
  assert.equal(allText.includes('查看升级指引'), false, '无更新时不应显示升级指引入口');
  assert.equal(allText.includes('发现新版本'), false, '无更新时不应显示新版本横幅');
  const pill = findFirst(tree, (n) => String(n.props?.className || '').includes('dsb-v'));
  assert.ok(pill, '无更新时仍应渲染版本 pill');
  assert.equal(flattenText(pill).join('').includes('↑ v'), false, '无更新时不应显示 ↑ vX');
  assert.match(String(pill.props['aria-label'] || ''), /点击重新自检/, '无更新时保留点击重新自检语义');

  // 2) 自检离线
  const appOffline = mountPanel({
    initialDoctor: {
      ok: false,
      error: 'timeout',
      checks: [],
    },
  });
  tree = appOffline.render();
  const offlinePill = findFirst(tree, (n) => String(n.props?.className || '').includes('dsb-v'));
  assert.ok(offlinePill, '自检离线时仍应渲染版本 pill');
  assert.match(flattenText(offlinePill).join(''), /自检离线/, '自检离线语义应保留');
  assert.equal(flattenText(tree).join(' ').includes('查看升级指引'), false, '自检离线时不应误显示更新区块');
});
