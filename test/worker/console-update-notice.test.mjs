import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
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
 * 真实追踪 fetch 请求、聚焦首个可聚焦按钮与关闭焦点回位。
 */
function mountPanel({ initialDoctor = null, clipboardCalls = [], fetchCalls = [] } = {}) {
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
  modExports.apply({
    slots: {
      inject(name, fn) { if (typeof fn === 'function') fn(); },
      register(def, comp) { if (def && def.name === 'main') PanelComp = comp; return () => {}; },
    },
    on() {},
  });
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
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cu-cdp-'));
  let proc = null;
  let ws = null;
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

    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('browser CDP startup timeout')), 15000);
      const onData = (chunk) => {
        buf += chunk.toString('utf8');
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      };
      proc.stderr.on('data', onData);
      proc.stdout.on('data', onData);
      proc.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`browser exited early: ${code}`));
      });
    });

    const targetsRes = await fetch(wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '/json/list'));
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    assert.ok(pageTarget, '应找到浏览器 page target');

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let msgId = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++msgId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evalJs = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'JS eval error');
      return r.result ? r.result.value : undefined;
    };

    await send('Emulation.setDeviceMetricsOverride', {
      width: 1366,
      height: 768,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });

    // 等待页面就绪且版本 pill 出现 ↑ v2.10.2
    for (let i = 0; i < 40; i += 1) {
      const ready = await evalJs('Boolean(window.__HARNESS_READY__ && document.querySelector("button.dsb-v") && document.querySelector("button.dsb-v").textContent.includes("2.10.2"))');
      if (ready) break;
      await new Promise((r) => setTimeout(r, 100));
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
    })()`);

    return metrics;
  } finally {
    try { if (ws) ws.close(); } catch {}
    try { if (proc) proc.kill(); } catch {}
    await new Promise((r) => srv.close(r));
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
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
