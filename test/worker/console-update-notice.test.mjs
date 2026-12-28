import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { listenSafe } from './safe-port.mjs';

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
 * 真实追踪 fetch 请求、聚焦首个可聚焦按钮与关闭焦点回位。
 */
function mountPanel({
  initialDoctor = null,
  clipboardCalls = [],
  fetchCalls = [],
  fetchImpl = null,
  pluginNavigation = undefined,
} = {}) {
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
    fetch: async (url, init) => {
      fetchCalls.push({ url: String(url), method: (init && init.method) || 'GET' });
      if (typeof fetchImpl === 'function') return fetchImpl(String(url), init, fetchCalls.length);
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, token: 't', counts: {}, machines: [], tasks: [] }),
      };
    },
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
  const hostCtx = {
    slots: {
      inject(name, fn) { if (typeof fn === 'function') fn(); },
      register(def, comp) { if (def && def.name === 'main') PanelComp = comp; return () => {}; },
    },
    on() {},
  };
  // pluginNavigation === undefined 模拟旧宿主（连 ctx.get 都没有）；null/{} 模拟有 ctx.get 但无 openBundle
  if (pluginNavigation !== undefined) {
    hostCtx.get = (name) => (name === 'pluginNavigation' ? pluginNavigation : null);
  }
  modExports.apply(hostCtx);
  assert.ok(PanelComp, '应能从 client bundle 拿到 Panel 组件');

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

    // 绑定带 ref 的面板/对话框节点，并按真实文档顺序返回内部可聚焦控件
    const panels = findAll(rootEl, (n) => n.props && (n.props.role === 'dialog' || n.props.id === 'dsb-update-guide-panel'));
    for (const d of panels) {
      if (d.props.ref && typeof d.props.ref === 'object') {
        const focusables = findAll(
          d,
          (n) => (n.type === 'button' && !n.props?.disabled) || (n.type === 'a' && Boolean(n.props?.href)),
        ).map((n) => ({
          tagName: n.type.toUpperCase(),
          label: flattenText(n).join('').trim(),
          disabled: false,
          focus() { activeElement = this; },
        }));
        const focusEl = {
          tagName: 'DIV',
          role: d.props.role,
          focused: false,
          focus() {
            this.focused = true;
            activeElement = this;
          },
          querySelectorAll() { return focusables; },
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

test('CU-01: 有更新时点击/键盘 Enter/Space 打开可见升级指引（不压扁且 Esc 焦点回位）', async () => {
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
  assert.equal(findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel'), null, '初始不应显示升级指引面板');

  const triggerEl = {
    id: 'version-pill-trigger',
    focusCalls: 0,
    focus() {
      this.focusCalls += 1;
      app.setActiveElement(this);
    },
  };
  app.setActiveElement(triggerEl);

  // 通过键盘 Enter 打开
  let enterPrevented = false;
  pill.props.onKeyDown({
    key: 'Enter',
    currentTarget: triggerEl,
    preventDefault() { enterPrevented = true; },
    stopPropagation() {},
  });
  assert.equal(enterPrevented, true, 'Enter 触发版本 pill 应阻止默认事件');

  tree = app.render();
  const panel = findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel');
  assert.ok(panel, '按 Enter 后必须打开可见升级指引面板');
  assert.equal(panel.props.role, 'region');
  assert.equal(panel.props.style?.flex, '0 0 auto', '升级指引面板必须禁止 flex 压缩');
  assert.equal(panel.props.style?.maxHeight, 'none', '升级指引面板不得继承弹窗 maxHeight 截断');
  assert.equal(panel.props.style?.overflow, 'visible', '升级指引面板不得内部滚动藏标题/按钮');
  assert.equal(app.getActiveElement()?.label, '重新检查更新', '打开后首个聚焦按钮应位于顶部标题栏而非中部命令区');

  const panelText = flattenText(panel).join(' ');
  assert.match(panelText, /2\.9\.4/, '升级指引应显示当前运行版本');
  assert.match(panelText, /2\.10\.2/, '升级指引应显示最新版本');
  assert.match(panelText, /插件管理|插件市场|原生/, '升级指引应说明官方在线升级路径');
  assert.match(panelText, /GitHub Releases/, '升级指引应说明 GitHub Releases 离线包路径');
  assert.match(panelText, /dsh plugin --profile <你的profile> add @wfcj\/dsh-job-board@2\.10\.2/, '升级指引应提供通用 profile 占位的升级命令');
  assert.match(panelText, /desktop/, '升级指引应注明桌面端通常为 desktop');
  assert.equal(panelText.includes('--profile web add'), false, '升级指引不得硬编码 --profile web');

  // 复制命令按钮可用
  const copyBtn = findFirst(panel, (n) => n.type === 'button' && flattenText(n).join('').includes('复制升级命令'));
  assert.ok(copyBtn, '升级指引应包含「复制升级命令」按钮');
  await copyBtn.props.onClick();
  assert.deepEqual(clipboardCalls, ['dsh plugin --profile <你的profile> add @wfcj/dsh-job-board@2.10.2']);

  // GitHub Release 链接带安全属性
  const releaseLink = findFirst(panel, (n) => n.type === 'a' && String(n.props?.href || '').includes('/releases/tag/v2.10.2'));
  assert.ok(releaseLink, '升级指引应提供指向 v2.10.2 的 GitHub Release 链接');
  assert.equal(releaseLink.props.rel, 'noopener noreferrer');

  // Esc 关闭后焦点回位
  let escPrevented = false;
  panel.props.onKeyDown({
    key: 'Escape',
    preventDefault() { escPrevented = true; },
    stopPropagation() {},
  });
  assert.equal(escPrevented, true, '按 Esc 应阻止默认冒泡');
  tree = app.render();
  assert.equal(findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel'), null, '按 Esc 后升级指引面板应关闭');
  assert.equal(app.getActiveElement(), triggerEl, '关闭后焦点必须回到触发按钮');
  assert.ok(triggerEl.focusCalls >= 1, '关闭后应实际调用触发按钮 focus()');

  // 再用 Space 键重新打开
  const pillAgain = findFirst(tree, (n) => String(n.props?.className || '').includes('dsb-v'));
  pillAgain.props.onKeyDown({
    key: ' ',
    currentTarget: triggerEl,
    preventDefault() {},
    stopPropagation() {},
  });
  tree = app.render();
  assert.ok(findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel'), '按 Space 也应打开升级指引面板');
});

test('CU-02: 更新横幅提供可操作「查看升级指引」按钮，重新检查仅 GET 且关闭后焦点回位', () => {
  const fetchCalls = [];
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
    fetchCalls,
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
  const panel = findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel');
  assert.ok(panel, '点击横幅按钮应打开升级指引面板');

  // 点击「重新检查更新」只触发 GET 刷新并给出可见反馈
  const beforeCalls = fetchCalls.length;
  const recheckBtn = findFirst(panel, (n) => n.type === 'button' && flattenText(n).join('').trim() === '重新检查更新');
  assert.ok(recheckBtn, '升级指引面板应包含「重新检查更新」按钮');
  recheckBtn.props.onClick();
  tree = app.render();
  assert.ok(fetchCalls.length > beforeCalls, '点击重新检查更新应触发自检刷新请求');
  const newCalls = fetchCalls.slice(beforeCalls);
  assert.ok(newCalls.every((c) => c.method === 'GET'), '重新检查更新只允许发 GET 请求');
  assert.match(flattenText(findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel')).join(' '), /已重新触发版本自检/);

  // 点击关闭按钮后焦点回位
  const closeBtn = findFirst(tree, (n) => n.type === 'button' && flattenText(n).join('').trim() === '关闭');
  assert.ok(closeBtn, '升级指引面板应有「关闭」按钮');
  closeBtn.props.onClick();

  tree = app.render();
  assert.equal(findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel'), null, '点击关闭后面板应消失');
  assert.equal(app.getActiveElement(), triggerEl, '点击关闭后焦点应回到横幅触发按钮');
});

test('CU-03: 无更新/离线徽标点击触发自检 refetch，磁盘 skew 文案准确展示', () => {
  // 1) 无更新：不显示更新区块，点击 pill 触发 refetch
  const fetchNoUpdate = [];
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
    fetchCalls: fetchNoUpdate,
  });
  let tree = appNoUpdate.render();
  const allText = flattenText(tree).join(' ');
  assert.equal(allText.includes('查看升级指引'), false, '无更新时不应显示升级指引入口');
  assert.equal(allText.includes('发现新版本'), false, '无更新时不应显示新版本横幅');
  const pill = findFirst(tree, (n) => String(n.props?.className || '').includes('dsb-v'));
  assert.ok(pill, '无更新时仍应渲染版本 pill');
  assert.equal(flattenText(pill).join('').includes('↑ v'), false, '无更新时不应显示 ↑ vX');
  assert.match(String(pill.props['aria-label'] || ''), /点击重新自检/, '无更新时保留点击重新自检语义');
  const beforeNoUpd = fetchNoUpdate.length;
  pill.props.onClick({});
  appNoUpdate.render();
  assert.ok(fetchNoUpdate.length > beforeNoUpd, '无更新时点击版本 pill 应触发重新自检 refetch');

  // 2) 自检离线：显示离线文案，点击 pill 触发 refetch
  const fetchOffline = [];
  const appOffline = mountPanel({
    initialDoctor: {
      ok: false,
      error: 'timeout',
      checks: [],
    },
    fetchCalls: fetchOffline,
  });
  tree = appOffline.render();
  const offlinePill = findFirst(tree, (n) => String(n.props?.className || '').includes('dsb-v'));
  assert.ok(offlinePill, '自检离线时仍应渲染版本 pill');
  assert.match(flattenText(offlinePill).join(''), /自检离线/, '自检离线语义应保留');
  assert.equal(flattenText(tree).join(' ').includes('查看升级指引'), false, '自检离线时不应误显示更新区块');
  const beforeOff = fetchOffline.length;
  offlinePill.props.onClick({});
  appOffline.render();
  assert.ok(fetchOffline.length > beforeOff, '自检离线时点击版本 pill 应触发重新自检 refetch');

  // 3) 磁盘版本 skew：pill 与升级指引均明确展示磁盘已安装版本与重启提示
  const appSkew = mountPanel({
    initialDoctor: {
      ok: true,
      version: '2.9.4',
      installedVersion: '2.10.2',
      latestVersion: '2.10.2',
      updateAvailable: true,
      role: 'worker',
      checks: [],
    },
  });
  tree = appSkew.render();
  const skewPill = findFirst(tree, (n) => String(n.props?.className || '').includes('dsb-v'));
  assert.match(flattenText(skewPill).join(''), /→ 磁盘 v2\.10\.2/, '磁盘版本不同时 pill 应显示 → 磁盘 v2.10.2');
  assert.match(String(skewPill.props.title || ''), /重启 DSH 后生效/, '磁盘 skew 时 title 应提示重启生效');
  skewPill.props.onClick({});
  tree = appSkew.render();
  const skewPanelText = flattenText(findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel')).join(' ');
  assert.match(skewPanelText, /磁盘已安装：v2\.10\.2（重启 DSH 后生效）/, '升级指引内应展示磁盘 skew 文案');
});

function jsonResponse(body, status = 200) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
    json: async () => body,
  };
}

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushAsync() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

function mountDoctorQueue(initialDoctor, extra = {}) {
  const fetchCalls = [];
  const doctorRequests = [];
  const summaryRequests = [];
  const fetchImpl = (url) => {
    if (url.includes('/doctor')) {
      const d = makeDeferred();
      doctorRequests.push(d);
      return d.promise;
    }
    if (url.includes('/summary')) summaryRequests.push(url);
    if (url.includes('/session')) return Promise.resolve(jsonResponse({ ok: true, token: 't' }));
    return Promise.resolve(jsonResponse({ ok: true, counts: {}, machines: [], tasks: [] }));
  };
  const app = mountPanel({ initialDoctor, fetchCalls, fetchImpl, ...extra });
  return { app, fetchCalls, doctorRequests, summaryRequests };
}

function doctorOk(checkedAt) {
  return jsonResponse({
    ok: true,
    version: '2.10.5',
    installedVersion: '2.10.5',
    latestVersion: '2.10.5',
    updateAvailable: false,
    role: 'worker-pull',
    checks: [],
    checkedAt,
  });
}

const NO_UPDATE_DOCTOR = {
  ok: true,
  version: '2.10.5',
  installedVersion: '2.10.5',
  latestVersion: '2.10.5',
  updateAvailable: false,
  role: 'worker-pull',
  checks: [],
  checkedAt: new Date(2026, 11, 28, 8, 30, 0).getTime(),
};

const UPDATE_DOCTOR = {
  ok: true,
  version: '2.10.5',
  installedVersion: '2.10.5',
  latestVersion: '2.11.0',
  updateAvailable: true,
  role: 'worker',
  checks: [],
  checkedAt: new Date(2026, 11, 28, 8, 30, 0).getTime(),
};

function findPill(tree) {
  return findFirst(tree, (n) => String(n.props?.className || '').includes('dsb-v'));
}

function findSelfCheck(tree) {
  return findFirst(tree, (n) => n.props?.role === 'status' && String(n.props?.className || '').includes('dsb-selfcheck'));
}

test('CU-05: 无更新徽标点击即显自检中…/aria-busy，真实 doctor 成功按 checkedAt 显示已自检 · HH:mm，连点与旧响应不覆盖', async () => {
  const { app, fetchCalls, doctorRequests, summaryRequests } = mountDoctorQueue(NO_UPDATE_DOCTOR);
  let tree = app.render();
  let pill = findPill(tree);
  let statusEl = findSelfCheck(tree);
  assert.equal(pill.type, 'button', '无更新时徽标保持原生 button');
  assert.ok(statusEl, '徽标旁应常驻 role=status 状态容器');
  assert.equal(statusEl.props['aria-live'], 'polite');
  assert.equal(flattenText(statusEl).join(''), '', '空闲时状态容器为空（CSS :empty 不占位）');
  assert.equal(pill.props['aria-busy'], undefined, '空闲时不得带 aria-busy');
  assert.equal(doctorRequests.length, 1, '挂载时应有 1 个初始 doctor 请求');
  const initialSummaryCount = summaryRequests.length;
  const initialDoctorCount = doctorRequests.length;

  // 第一次点击：立即显示自检中… + aria-busy=true，并真正重新请求 summary/doctor
  pill.props.onClick({});
  pill.props.onClick({}); // 重渲染前极快连点：必须被在途锁合并
  tree = app.render();
  pill = findPill(tree);
  statusEl = findSelfCheck(tree);
  assert.equal(pill.type, 'button');
  assert.equal(pill.props['aria-busy'], 'true', '在途时按钮应设 aria-busy=true');
  assert.equal(flattenText(statusEl).join(''), '自检中…', '点击后应立即显示自检中…');
  assert.ok(String(statusEl.props.className).includes('dsb-selfcheck-pending'));
  const spinner = findFirst(statusEl, (n) => String(n.props?.className || '').includes('dsb-spin'));
  assert.ok(spinner, '在途状态应有装饰 spinner');
  assert.equal(spinner.props['aria-hidden'], 'true', 'spinner 必须对读屏隐藏');
  assert.equal(doctorRequests.length, initialDoctorCount + 1, '一次点击只应新增一个 doctor 请求');
  assert.equal(summaryRequests.length, initialSummaryCount + 1, '点击应同时重新请求 summary');
  assert.ok(
    fetchCalls.filter((c) => c.url.includes('/doctor') || c.url.includes('/summary')).every((c) => c.method === 'GET'),
    '自检只允许 GET',
  );

  // 在途时再次点击：忽略，不得新增请求
  pill.props.onClick({});
  tree = app.render();
  assert.equal(doctorRequests.length, initialDoctorCount + 1, '在途连点不得发第二个请求');
  assert.equal(flattenText(findSelfCheck(tree)).join(''), '自检中…');

  // 完成：真实 checkedAt → 本地 HH:mm，aria-busy 清除
  const firstAt = new Date(2026, 11, 28, 9, 5, 0).getTime();
  doctorRequests[1].resolve(doctorOk(firstAt));
  await flushAsync();
  tree = app.render();
  pill = findPill(tree);
  statusEl = findSelfCheck(tree);
  assert.equal(pill.props['aria-busy'], undefined, '完成后必须清除 aria-busy');
  assert.equal(flattenText(statusEl).join(''), '已自检 · 09:05', '成功文案应来自真实 checkedAt 的本地 HH:mm');
  assert.ok(String(statusEl.props.className).includes('dsb-selfcheck-ok'));
  assert.equal(findFirst(statusEl, (n) => String(n.props?.className || '').includes('dsb-spin')), null, '完成后不再渲染 spinner');

  // 旧请求（挂载时发出的慢请求）晚到（失败）：不得覆盖已成功状态
  doctorRequests[0].resolve(jsonResponse({ ok: false, error: 'late timeout', checks: [] }));
  await flushAsync();
  tree = app.render();
  statusEl = findSelfCheck(tree);
  assert.equal(flattenText(statusEl).join(''), '已自检 · 09:05', '旧响应晚到不得覆盖新状态');

  // 完成后再点（含 Enter 键盘路径）→ 新一轮 pending，仅认最新结果
  pill = findPill(tree);
  let prevented = false;
  pill.props.onKeyDown({ key: 'Enter', preventDefault() { prevented = true; }, stopPropagation() {} });
  assert.equal(prevented, true, 'Enter 仍应触发自检并阻止默认');
  pill.props.onClick({}); // 同轮连点第二次应被合并
  tree = app.render();
  assert.equal(doctorRequests.length, initialDoctorCount + 2, '完成后的 Enter 触发新一轮自检且合并连点');
  assert.equal(flattenText(findSelfCheck(tree)).join(''), '自检中…');
  const secondAt = new Date(2026, 11, 28, 18, 47, 0).getTime();
  doctorRequests[2].resolve(doctorOk(secondAt));
  await flushAsync();
  tree = app.render();
  assert.equal(flattenText(findSelfCheck(tree)).join(''), '已自检 · 18:47');
  assert.equal(findPill(tree).props['aria-busy'], undefined);

  // Space 键仍可用；pending 再成功一轮
  let spacePrevented = false;
  findPill(tree).props.onKeyDown({ key: ' ', preventDefault() { spacePrevented = true; }, stopPropagation() {} });
  assert.equal(spacePrevented, true, 'Space 仍应触发自检并阻止默认');
  tree = app.render();
  assert.equal(doctorRequests.length, initialDoctorCount + 3);
  doctorRequests[3].resolve(doctorOk(new Date(2026, 11, 28, 23, 59, 0).getTime()));
  await flushAsync();
  tree = app.render();
  assert.equal(flattenText(findSelfCheck(tree)).join(''), '已自检 · 23:59');

  // 样式与减少动效：可辨 hover/active、focus-visible、prefers-reduced-motion 取消 spinner 动画
  assert.match(CLIENT_SRC, /button\.dsb-v:hover\{[^}]*text-decoration:underline/);
  assert.match(CLIENT_SRC, /button\.dsb-v:active\{[^}]*transform:translateY\(1px\)/);
  assert.match(CLIENT_SRC, /@media \(prefers-reduced-motion:reduce\)\{\.dsb-spin\{animation:none/);
  assert.match(CLIENT_SRC, /\.dsb-root :focus-visible\{outline:2px solid var\(--dsb-accent\)/);
});

test('CU-06: doctor 抛错/离线/失败/缺 checkedAt 不误报成功，清除 aria-busy 且可重试至成功', async () => {
  const initialOffline = { ok: false, error: 'timeout', checks: [] };
  const { app, doctorRequests } = mountDoctorQueue(initialOffline);
  let tree = app.render();
  let pill = findPill(tree);
  assert.equal(pill.type, 'button');
  assert.equal(flattenText(findSelfCheck(tree)).join(''), '', '初始离线未点击时不预填成功/失败自检结果');

  // 1) 网络异常（fetch reject）
  pill.props.onClick({});
  tree = app.render();
  assert.equal(findPill(tree).props['aria-busy'], 'true');
  assert.equal(flattenText(findSelfCheck(tree)).join(''), '自检中…');
  doctorRequests[1].reject(new Error('network down'));
  await flushAsync();
  tree = app.render();
  let statusEl = findSelfCheck(tree);
  assert.equal(flattenText(statusEl).join(''), '自检离线 · 点击重试', '网络异常应显示离线并可重试');
  assert.ok(String(statusEl.props.className).includes('dsb-selfcheck-offline'));
  assert.equal(findPill(tree).props['aria-busy'], undefined, '失败后必须清除 aria-busy');

  // 旧挂载请求晚到成功也不得覆盖离线状态
  doctorRequests[0].resolve(doctorOk(new Date(2026, 11, 28, 9, 5, 0).getTime()));
  await flushAsync();
  tree = app.render();
  assert.equal(flattenText(findSelfCheck(tree)).join(''), '自检离线 · 点击重试', '旧成功响应不得把失败状态改成已自检');

  // 2) 离线回包（ok:false 且无 version）→ 可重试
  findPill(tree).props.onClick({});
  tree = app.render();
  assert.equal(flattenText(findSelfCheck(tree)).join(''), '自检中…');
  doctorRequests[2].resolve(jsonResponse({ ok: false, error: 'offline', checks: [] }));
  await flushAsync();
  tree = app.render();
  assert.equal(flattenText(findSelfCheck(tree)).join(''), '自检离线 · 点击重试');
  assert.equal(findPill(tree).props['aria-busy'], undefined);

  // 3) doctor 可达但 ok:false（有 version）→ 失败提示而非成功
  findPill(tree).props.onClick({});
  tree = app.render();
  doctorRequests[3].resolve(jsonResponse({ ok: false, version: '2.10.5', error: 'checks failed', checks: [] }));
  await flushAsync();
  tree = app.render();
  statusEl = findSelfCheck(tree);
  assert.equal(flattenText(statusEl).join(''), '自检失败 · 点击重试');
  assert.ok(String(statusEl.props.className).includes('dsb-selfcheck-fail'));
  assert.equal(findPill(tree).props['aria-busy'], undefined);

  // 4) ok:true 但缺 checkedAt → 不得误报已自检
  findPill(tree).props.onClick({});
  tree = app.render();
  doctorRequests[4].resolve(jsonResponse({ ok: true, version: '2.10.5', latestVersion: '2.10.5', updateAvailable: false, checks: [] }));
  await flushAsync();
  tree = app.render();
  assert.equal(flattenText(findSelfCheck(tree)).join(''), '自检失败 · 点击重试', '缺真实 checkedAt 时不得误报已自检');

  // 5) 再次点击重试 → 成功恢复
  findPill(tree).props.onClick({});
  tree = app.render();
  assert.equal(flattenText(findSelfCheck(tree)).join(''), '自检中…');
  doctorRequests[5].resolve(doctorOk(new Date(2026, 11, 28, 10, 7, 0).getTime()));
  await flushAsync();
  tree = app.render();
  assert.equal(flattenText(findSelfCheck(tree)).join(''), '已自检 · 10:07');
  assert.equal(findPill(tree).props['aria-busy'], undefined);
});

test('CU-07: 有更新分支保持升级指引，宿主提供 pluginNavigation.openBundle 时渲染原生详情按钮并正确调用', () => {
  const opened = [];
  const app = mountPanel({
    initialDoctor: UPDATE_DOCTOR,
    pluginNavigation: { openBundle(pkg) { opened.push(pkg); } },
  });
  let tree = app.render();
  const pill = findPill(tree);
  assert.equal(pill.type, 'button');
  assert.equal(pill.props['aria-busy'], undefined, '有更新时点击走升级指引，不进入自检 busy');
  pill.props.onClick({});
  tree = app.render();
  const panel = findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel');
  assert.ok(panel, '有更新时点击徽标仍打开升级指引');
  assert.equal(flattenText(findSelfCheck(tree)).join(''), '', '有更新分支不写自检状态');
  const nativeBtn = findFirst(panel, (n) => n.type === 'button' && flattenText(n).join('').trim() === '打开原生插件详情');
  assert.ok(nativeBtn, '宿主提供 pluginNavigation.openBundle 时应渲染原生详情按钮');
  nativeBtn.props.onClick();
  tree = app.render();
  assert.deepEqual(opened, ['@wfcj/dsh-job-board'], '应调用 openBundle 且包名正确');
  const panelText = flattenText(findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel')).join(' ');
  assert.match(panelText, /方式一/);
  assert.match(panelText, /方式二/);
  assert.match(panelText, /GitHub Releases/);
});

test('CU-08: 旧宿主/无 ctx.get 或无 openBundle 时不渲染原生详情按钮且保留原文档路径', () => {
  for (const [label, opts] of [
    ['旧宿主无 ctx.get', { initialDoctor: UPDATE_DOCTOR }],
    ['ctx.get 返回 null', { initialDoctor: UPDATE_DOCTOR, pluginNavigation: null }],
    ['nav 无 openBundle 方法', { initialDoctor: UPDATE_DOCTOR, pluginNavigation: { openList() {} } }],
  ]) {
    const app = mountPanel(opts);
    let tree = app.render();
    const pill = findPill(tree);
    assert.equal(pill.type, 'button', label);
    pill.props.onClick({});
    tree = app.render();
    const panel = findFirst(tree, (n) => n.props?.id === 'dsb-update-guide-panel');
    assert.ok(panel, `${label}: 升级指引仍应打开`);
    const nativeBtn = findFirst(panel, (n) => n.type === 'button' && flattenText(n).join('').trim() === '打开原生插件详情');
    assert.equal(nativeBtn, null, `${label}: 不应渲染原生详情按钮`);
    const panelText = flattenText(panel).join(' ');
    assert.match(panelText, /方式一：DSH 原生插件详情/);
    assert.match(panelText, /复制升级命令/);
    assert.match(panelText, /GitHub Releases/);
    assert.match(panelText, /插件管理 → 插件详情 \/ 插件市场/);
  }
});

function findHeadlessBrowser() {
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      ]
    : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

function buildBrowserHarnessHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
  #app { width: 100vw; height: 100vh; overflow: hidden; }
</style>
</head>
<body>
<div id="app"></div>
<script>
// 极简真实 DOM React 兼容层（零第三方依赖），加载真实 lib/client.js 与全部 CSS 并测量真实浏览器布局
(function () {
  var states = [], refs = [], effects = [], cleanups = [];
  var sIdx = 0, rIdx = 0, eIdx = 0, pendingEffects = [];
  var rootContainer = document.getElementById('app');
  var rootComp = null;
  var scheduled = false;

  function depsChanged(a, b) {
    if (!a || !b || a.length !== b.length) return true;
    for (var i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return true;
    return false;
  }

  function scheduleRender() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(function () {
      scheduled = false;
      renderNow();
    });
  }

  function toDom(vnode) {
    if (vnode == null || typeof vnode === 'boolean') return document.createTextNode('');
    if (typeof vnode === 'string' || typeof vnode === 'number') return document.createTextNode(String(vnode));
    if (Array.isArray(vnode)) {
      var frag = document.createDocumentFragment();
      for (var i = 0; i < vnode.length; i++) frag.appendChild(toDom(vnode[i]));
      return frag;
    }
    if (typeof vnode.type === 'function') {
      var next;
      if (vnode.type.prototype && typeof vnode.type.prototype.render === 'function') {
        var inst = new vnode.type(vnode.props || {});
        inst.props = Object.assign({}, vnode.props || {}, { children: vnode.children.length === 1 ? vnode.children[0] : vnode.children });
        next = inst.render();
      } else {
        next = vnode.type(vnode.props || {});
      }
      return toDom(next);
    }
    var el = document.createElement(vnode.type);
    var props = vnode.props || {};
    for (var k in props) {
      if (!Object.prototype.hasOwnProperty.call(props, k)) continue;
      var val = props[k];
      if (k === 'children' || k === 'key' || val == null || val === false) continue;
      if (k === 'ref') {
        if (typeof val === 'function') val(el);
        else if (typeof val === 'object') val.current = el;
      } else if (k === 'className') {
        el.className = String(val);
      } else if (k === 'style' && typeof val === 'object') {
        for (var sk in val) {
          if (val[sk] == null) continue;
          if (sk.indexOf('--') === 0) el.style.setProperty(sk, String(val[sk]));
          else el.style[sk] = typeof val[sk] === 'number' && !/^(opacity|zIndex|fontWeight|lineHeight|flex|flexGrow|flexShrink|order)$/.test(sk) ? (val[sk] + 'px') : String(val[sk]);
        }
      } else if (k.indexOf('on') === 0 && typeof val === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), val);
      } else if (k === 'tabIndex') {
        el.tabIndex = val;
      } else if (k === 'disabled') {
        el.disabled = Boolean(val);
      } else {
        el.setAttribute(k, val === true ? '' : String(val));
      }
    }
    for (var c = 0; c < vnode.children.length; c++) el.appendChild(toDom(vnode.children[c]));
    return el;
  }

  function renderNow() {
    if (!rootComp) return;
    sIdx = 0; rIdx = 0; eIdx = 0; pendingEffects = [];
    var prevFocusId = document.activeElement && document.activeElement.id ? document.activeElement.id : '';
    var prevFocusCls = document.activeElement && document.activeElement.className ? String(document.activeElement.className) : '';
    var dom = toDom(window.React.createElement(rootComp, {}));
    rootContainer.innerHTML = '';
    rootContainer.appendChild(dom);
    var toRun = pendingEffects.slice();
    pendingEffects = [];
    for (var i = 0; i < toRun.length; i++) {
      var eff = toRun[i];
      if (typeof cleanups[eff.idx] === 'function') { cleanups[eff.idx](); cleanups[eff.idx] = null; }
      effects[eff.idx] = { deps: eff.deps };
      var cl = eff.fn();
      if (typeof cl === 'function') cleanups[eff.idx] = cl;
    }
    // 若重渲染后原触发元素不在文档中且无新聚焦，保留文档焦点状态
    if (!document.activeElement || document.activeElement === document.body) {
      if (prevFocusId) { var el = document.getElementById(prevFocusId); if (el) el.focus(); }
      else if (prevFocusCls.indexOf('dsb-v') >= 0) { var p = document.querySelector('button.dsb-v'); if (p) p.focus(); }
    }
  }

  window.React = {
    createElement: function (type, props) {
      var children = [];
      for (var i = 2; i < arguments.length; i++) {
        var a = arguments[i];
        if (Array.isArray(a)) children = children.concat(a.flat(8));
        else if (a != null && a !== false) children.push(a);
      }
      return { type: type, props: props || {}, children: children };
    },
    useState: function (init) {
      var idx = sIdx++;
      if (!(idx in states)) states[idx] = typeof init === 'function' ? init() : init;
      return [states[idx], function (v) {
        var next = typeof v === 'function' ? v(states[idx]) : v;
        if (!Object.is(states[idx], next)) { states[idx] = next; scheduleRender(); }
      }];
    },
    useRef: function (init) {
      var idx = rIdx++;
      if (!(idx in refs)) refs[idx] = { current: init };
      return refs[idx];
    },
    useEffect: function (fn, deps) {
      var idx = eIdx++;
      var prev = effects[idx];
      if (!prev || depsChanged(prev.deps, deps)) pendingEffects.push({ idx: idx, fn: fn, deps: deps });
    },
    useMemo: function (fn) { return fn(); },
    useCallback: function (fn) { return fn; },
    Component: function Component(props) { this.props = props; },
  };

  window.fetch = function (url) {
    var u = String(url);
    if (u.indexOf('/doctor') >= 0) {
      return Promise.resolve(new Response(JSON.stringify({
        ok: true, version: '2.9.4', installedVersion: '2.9.4', latestVersion: '2.10.2', updateAvailable: true, role: 'worker', checks: []
      }), { status: 200, headers: { 'content-type': 'application/json' } }));
    }
    if (u.indexOf('/session') >= 0) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, token: 'test-token' }), { status: 200, headers: { 'content-type': 'application/json' } }));
    }
    return Promise.resolve(new Response(JSON.stringify({
      ok: true,
      counts: { queued: 1, running: 0, done: 2, bad: 0 },
      machines: [
        { id: 'host', online: true, caps: { cores: 8, memGB: 16, freeDiskGB: 100 } },
        { id: 'worker-1', online: true, caps: { cores: 8, memGB: 16, freeDiskGB: 100 } },
      ],
      tasks: [
        { id: 't1', title: 'demo-task-1', status: 'queued', machine: 'worker-1', createdAt: Date.now() },
        { id: 't2', title: 'demo-task-2', status: 'done', machine: 'worker-1', createdAt: Date.now() },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
  };

  window.__ModuleLoader__ = {
    load: function (spec) {
      var exp = spec.factory(function () { return window.React; });
      exp.apply({
        slots: {
          inject: function (name, fn) { if (typeof fn === 'function') fn(); },
          register: function (def, comp) { if (def && def.name === 'main') rootComp = comp; return function () {}; },
        },
        on: function () {},
      });
      renderNow();
      window.__HARNESS_READY__ = true;
    },
  };
})();
</script>
<script src="/client.js"></script>
</body>
</html>`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function execFileAsync(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, ...options }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function parseBrowserWsUrlFromText(text) {
  const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(text);
  return m ? m[1] : null;
}

function readDevToolsActivePort(userDataDir) {
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  try {
    if (!fs.existsSync(portFile)) return null;
    const lines = fs.readFileSync(portFile, 'utf8')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length < 2) return null;
    const port = Number(lines[0]);
    const wsPath = lines[1];
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    if (!wsPath.startsWith('/')) return null;
    return `ws://127.0.0.1:${port}${wsPath}`;
  } catch {
    return null;
  }
}

async function waitForBrowserCdp(proc, userDataDir, timeoutMs = 20000) {
  let buf = '';
  let launcherExitedZero = false;
  let fatalErr = null;
  const onData = (chunk) => {
    buf += chunk.toString('utf8');
    if (buf.length > 8192) buf = buf.slice(-4096);
  };
  const onError = (err) => {
    if (!fatalErr) fatalErr = new Error(`browser spawn error: ${err.message}`);
  };
  const onExit = (code, signal) => {
    if (code === 0 && !signal) {
      // Windows Edge 159 启动器会以 code 0 交接退出，真正无头根进程随后写入 DevToolsActivePort
      launcherExitedZero = true;
      return;
    }
    if (!fatalErr) {
      fatalErr = new Error(`browser exited early: code=${code} signal=${signal || 'none'}`);
    }
  };

  proc.stderr?.on('data', onData);
  proc.stdout?.on('data', onData);
  proc.once('error', onError);
  proc.once('exit', onExit);

  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      if (fatalErr) throw fatalErr;
      const wsUrl = parseBrowserWsUrlFromText(buf) || readDevToolsActivePort(userDataDir);
      if (wsUrl) return wsUrl;
      await sleep(100);
    }
    if (fatalErr) throw fatalErr;
    const hasPortFile = fs.existsSync(path.join(userDataDir, 'DevToolsActivePort'));
    throw new Error(
      `browser CDP startup timeout after ${timeoutMs}ms (launcherExitedZero=${launcherExitedZero}, hasDevToolsActivePort=${hasPortFile})`,
    );
  } finally {
    proc.stderr?.off('data', onData);
    proc.stdout?.off('data', onData);
    proc.off('error', onError);
    proc.off('exit', onExit);
  }
}

async function fetchPageTarget(httpBaseUrl, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = 'no page target yet';
  while (Date.now() < deadline) {
    const remaining = Math.max(500, deadline - Date.now());
    try {
      const res = await fetch(`${httpBaseUrl}/json/list`, {
        signal: AbortSignal.timeout(Math.min(2500, remaining)),
      });
      if (res.ok) {
        const targets = await res.json();
        const pageTarget = Array.isArray(targets)
          ? targets.find((t) => t && t.type === 'page' && t.webSocketDebuggerUrl)
          : null;
        if (pageTarget) return pageTarget;
        lastErr = `targets=${Array.isArray(targets) ? targets.length : typeof targets}`;
      } else {
        lastErr = `HTTP ${res.status}`;
      }
    } catch (err) {
      lastErr = err && err.message ? err.message : String(err);
    }
    await sleep(150);
  }
  throw new Error(`CDP page target timeout after ${timeoutMs}ms (${lastErr})`);
}

async function openCdpSocket(wsUrl, timeoutMs = 10000) {
  const ws = new WebSocket(wsUrl);
  try {
    await withTimeout(
      new Promise((resolve, reject) => {
        const onOpen = () => {
          cleanup();
          resolve();
        };
        const onError = (ev) => {
          cleanup();
          reject(new Error(`CDP WebSocket error: ${ev && ev.message ? ev.message : 'connection failed'}`));
        };
        const onClose = (ev) => {
          cleanup();
          reject(new Error(`CDP WebSocket closed before open: code=${ev ? ev.code : 'unknown'}`));
        };
        const cleanup = () => {
          ws.removeEventListener('open', onOpen);
          ws.removeEventListener('error', onError);
          ws.removeEventListener('close', onClose);
        };
        ws.addEventListener('open', onOpen, { once: true });
        ws.addEventListener('error', onError, { once: true });
        ws.addEventListener('close', onClose, { once: true });
      }),
      timeoutMs,
      'CDP WebSocket open',
    );
    return ws;
  } catch (err) {
    try { ws.close(); } catch {}
    throw err;
  }
}

async function listScopedBrowserPidsWin32(browserExe, userDataDir) {
  const psScript = [
    '$target = $env:DSH_CU_TARGET_DIR',
    '$exe = $env:DSH_CU_EXE_NAME',
    'if ([string]::IsNullOrEmpty($target) -or [string]::IsNullOrEmpty($exe)) { exit 0 }',
    '$escExe = $exe.Replace("\'", "\'\'")',
    '$all = @(Get-CimInstance Win32_Process -Filter "Name=\'$escExe\'" -ErrorAction SilentlyContinue | Select-Object ProcessId, ParentProcessId, CommandLine)',
    '$byParent = @{}',
    '$matched = [System.Collections.Generic.HashSet[int]]::new()',
    '$queue = [System.Collections.Generic.Queue[int]]::new()',
    'foreach ($p in $all) {',
    '  $ppid = [int]$p.ParentProcessId',
    '  if (-not $byParent.ContainsKey($ppid)) { $byParent[$ppid] = [System.Collections.Generic.List[int]]::new() }',
    '  $byParent[$ppid].Add([int]$p.ProcessId)',
    '  $cmd = [string]$p.CommandLine',
    '  if (-not [string]::IsNullOrEmpty($cmd)) {',
    '    $idx = $cmd.IndexOf($target, [System.StringComparison]::OrdinalIgnoreCase)',
    '    if ($idx -ge 0) {',
    '      $afterIdx = $idx + $target.Length',
    '      $okBoundary = ($afterIdx -ge $cmd.Length) -or (\' "\'\'\\/\'.IndexOf($cmd[$afterIdx]) -ge 0)',
    '      if ($okBoundary -and $matched.Add([int]$p.ProcessId)) { $queue.Enqueue([int]$p.ProcessId) }',
    '    }',
    '  }',
    '}',
    'while ($queue.Count -gt 0) {',
    '  $cur = $queue.Dequeue()',
    '  if ($byParent.ContainsKey($cur)) {',
    '    foreach ($child in $byParent[$cur]) {',
    '      if ($matched.Add($child)) { $queue.Enqueue($child) }',
    '    }',
    '  }',
    '}',
    'foreach ($id in $matched) { Write-Output $id }',
  ].join('\n');
  const env = {
    ...process.env,
    DSH_CU_TARGET_DIR: userDataDir,
    DSH_CU_EXE_NAME: path.basename(browserExe),
  };
  let stdout = '';
  try {
    ({ stdout } = await execFileAsync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psScript], {
      env,
      timeout: 5000,
    }));
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      ({ stdout } = await execFileAsync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psScript], {
        env,
        timeout: 5000,
      }).catch(() => ({ stdout: '' })));
    } else {
      return [];
    }
  }
  return stdout
    .split(/\r?\n/)
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
}

async function killPidTreeWin32(pid) {
  try {
    await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 4000 });
  } catch {
    // 进程已退出或拒绝访问时忽略，外层循环会复核残留
  }
}

async function listScopedBrowserPidsPosix(userDataDir) {
  try {
    const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,args='], { timeout: 3000 });
    const pids = [];
    for (const line of stdout.split(/\r?\n/)) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const pid = Number(m[1]);
      if (pid > 0 && pid !== process.pid && m[2].includes(userDataDir)) {
        pids.push(pid);
      }
    }
    return pids;
  } catch {
    return [];
  }
}

async function cleanupBrowserProcesses(browserExe, userDataDir, proc, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  if (proc && proc.pid && proc.exitCode === null && proc.signalCode === null) {
    if (process.platform === 'win32') {
      await killPidTreeWin32(proc.pid);
    } else {
      try { proc.kill('SIGTERM'); } catch {}
    }
  }

  while (Date.now() < deadline) {
    const pids = process.platform === 'win32'
      ? await listScopedBrowserPidsWin32(browserExe, userDataDir)
      : await listScopedBrowserPidsPosix(userDataDir);
    if (pids.length === 0) return true;
    if (process.platform === 'win32') {
      await Promise.all(pids.map((pid) => killPidTreeWin32(pid)));
    } else {
      for (const pid of pids) {
        try { process.kill(pid, 'SIGKILL'); } catch {}
      }
    }
    await sleep(200);
  }
  return false;
}

async function removeTempDirWithRetry(dirPath, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!fs.existsSync(dirPath)) return true;
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
    } catch {
      // 等待 Windows 释放文件句柄后重试
    }
    if (!fs.existsSync(dirPath)) return true;
    await sleep(150);
  }
  return !fs.existsSync(dirPath);
}

async function runCdpLayoutCheck(browserExe, clientSrc) {
  const srv = http.createServer((req, res) => {
    if (req.url === '/client.js') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      res.end(clientSrc);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(buildBrowserHarnessHtml());
  });
  const port = await withTimeout(listenSafe(srv), 5000, 'HTTP server listen');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cu-cdp-'));
  let proc = null;
  let ws = null;
  let send = null;
  try {
    proc = spawn(
      browserExe,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        '--window-size=1366,768',
        `http://127.0.0.1:${port}/`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    const wsUrl = await waitForBrowserCdp(proc, userDataDir, 20000);
    const httpBaseUrl = wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
    const pageTarget = await fetchPageTarget(httpBaseUrl, 10000);
    assert.ok(pageTarget, '应找到浏览器 page target');

    ws = await openCdpSocket(pageTarget.webSocketDebuggerUrl, 10000);

    let msgId = 0;
    const pending = new Map();
    const rejectAllPending = (reason) => {
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer);
        pending.delete(id);
        entry.reject(new Error(reason));
      }
    };
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        clearTimeout(entry.timer);
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else entry.resolve(msg.result);
      }
    });
    ws.addEventListener('close', () => rejectAllPending('CDP WebSocket closed'));
    ws.addEventListener('error', () => rejectAllPending('CDP WebSocket error'));

    send = (method, params = {}, timeoutMs = 10000) => new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`CDP WebSocket not open for ${method}`));
        return;
      }
      const id = ++msgId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
    const evalJs = async (expression, timeoutMs = 10000) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'JS eval error');
      return r.result ? r.result.value : undefined;
    };

    await send('Emulation.setDeviceMetricsOverride', {
      width: 1366,
      height: 768,
      deviceScaleFactor: 1,
      mobile: false,
    }, 10000);
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/` }, 10000);

    // 等待页面就绪且版本 pill 出现 ↑ v2.10.2
    const readyDeadline = Date.now() + 10000;
    let isReady = false;
    while (Date.now() < readyDeadline) {
      isReady = Boolean(await evalJs('Boolean(window.__HARNESS_READY__ && document.querySelector("button.dsb-v") && document.querySelector("button.dsb-v").textContent.includes("2.10.2"))', 5000));
      if (isReady) break;
      await sleep(100);
    }
    if (!isReady) {
      throw new Error('browser harness page did not become ready within 10000ms');
    }

    // 真实键盘 Enter 打开升级指引面板并测量真实 CSS 盒模型
    const metrics = await evalJs(`(async () => {
      const pill = document.querySelector('button.dsb-v');
      if (!pill) return { error: 'no pill' };
      pill.focus();
      pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 120));
      const panel = document.getElementById('dsb-update-guide-panel');
      if (!panel) return { error: 'panel did not open on Enter' };
      const pr = panel.getBoundingClientRect();
      const cs = getComputedStyle(panel);
      const btn = (label) => Array.from(panel.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === label) || null;
      const inside = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.top >= pr.top - 1 && r.bottom <= pr.bottom + 1 && r.top >= 0 && r.bottom <= window.innerHeight && r.left >= pr.left - 1 && r.right <= pr.right + 1;
      };
      const title = panel.querySelector('h3');
      const link = panel.querySelector('a');
      const copy = btn('复制升级命令');
      const recheck = btn('重新检查更新');
      const close = btn('关闭');
      const snap = {
        panelH: Math.round(pr.height),
        clientH: panel.clientHeight,
        scrollH: panel.scrollHeight,
        scrollTop: Math.round(panel.scrollTop),
        overflowY: cs.overflowY,
        flex: cs.flex,
        titleInside: inside(title),
        copyInside: inside(copy),
        linkInside: inside(link),
        recheckInside: inside(recheck),
        closeInside: inside(close),
      };
      // 按 Esc 关闭，再按 Space 打开
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 80));
      snap.closedOnEsc = !document.getElementById('dsb-update-guide-panel');
      const pillAfter = document.querySelector('button.dsb-v');
      pillAfter.focus();
      pillAfter.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 80));
      snap.reopenedOnSpace = Boolean(document.getElementById('dsb-update-guide-panel'));
      return snap;
    })()`, 10000);

    return metrics;
  } finally {
    if (send && ws && ws.readyState === WebSocket.OPEN) {
      await send('Browser.close', {}, 1500).catch(() => {});
    }
    try { if (ws) ws.close(); } catch {}
    await sleep(150);
    await cleanupBrowserProcesses(browserExe, userDataDir, proc, 8000);
    try { srv.closeIdleConnections?.(); } catch {}
    try { srv.closeAllConnections?.(); } catch {}
    await withTimeout(new Promise((resolve) => srv.close(() => resolve())), 3000, 'HTTP server close').catch(() => {});
    try { srv.unref?.(); } catch {}
    await removeTempDirWithRetry(userDataDir, 5000);
  }
}

test('CU-04: 真实无头浏览器 1366x768 布局回归（Enter/Space 打开、无压扁无内部滚动、标题与操作按钮全在可视区内）', async (t) => {
  const browserExe = findHeadlessBrowser();
  if (!browserExe) {
    t.skip('当前环境未检测到 Edge/Chrome 无头浏览器可执行文件');
    return;
  }
  const m = await runCdpLayoutCheck(browserExe, CLIENT_SRC);
  assert.equal(m.error, undefined, `浏览器布局探针失败：${m.error}`);
  assert.equal(m.overflowY, 'visible', `面板不得触发内部滚动，实得 overflowY=${m.overflowY}`);
  assert.ok(m.scrollH <= m.clientH + 2, `面板不得被压扁（scrollH=${m.scrollH} > clientH=${m.clientH}）`);
  assert.equal(m.scrollTop, 0, `打开后 scrollTop 必须为 0，实得 ${m.scrollTop}`);
  assert.equal(m.titleInside, true, '标题 h3 必须完整在面板可视矩形内');
  assert.equal(m.copyInside, true, '「复制升级命令」按钮必须完整在面板可视矩形内');
  assert.equal(m.linkInside, true, 'GitHub Releases 链接必须完整在面板可视矩形内');
  assert.equal(m.recheckInside, true, '「重新检查更新」按钮必须完整在面板可视矩形内');
  assert.equal(m.closeInside, true, '「关闭」按钮必须完整在面板可视矩形内');
  assert.equal(m.closedOnEsc, true, '按 Esc 必须关闭升级指引面板');
  assert.equal(m.reopenedOnSpace, true, '按 Space 必须可重新打开升级指引面板');
});
