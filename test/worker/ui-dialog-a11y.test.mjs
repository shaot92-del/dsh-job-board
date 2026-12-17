import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLIENT_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');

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

function findNode(node, pred) {
  if (!node || typeof node !== 'object') return null;
  if (pred(node)) return node;
  const kids = Array.isArray(node) ? node : node.children || [];
  for (const k of kids) {
    const got = findNode(k, pred);
    if (got) return got;
  }
  return null;
}

function collectFocusableDom(node, sandbox, out = []) {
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
  for (const c of node.children || []) collectFocusableDom(c, sandbox, out);
  return out;
}

function mountClient(fetchStub) {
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

  const makeEl = () => ({
    id: '',
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {},
    removeChild() {},
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
    remove() {},
    focus() {
      sandbox.document.activeElement = this;
    },
  });

  const body = makeEl();
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    React,
    AbortController,
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    fetch: fetchStub,
    MutationObserver: class { observe() {} disconnect() {} },
    CustomEvent: class { constructor(type) { this.type = type; } },
    document: {
      body,
      head: makeEl(),
      documentElement: makeEl(),
      activeElement: body,
      getElementById: () => null,
      createElement: () => makeEl(),
      querySelectorAll: () => [],
    },
    navigator: { userAgent: 'ui-dialog-a11y-test' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.addEventListener = () => {};
  sandbox.window.removeEventListener = () => {};
  sandbox.window.dispatchEvent = () => true;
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

  const injected = [];
  const registered = [];
  modApply(sandbox.__module, injected, registered);
  const main = registered.find((r) => r.spec && r.spec.name === 'main');
  assert.ok(main && typeof main.comp === 'function');

  function attachRefs(tree) {
    const refNodes = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.props && n.props.ref && typeof n.props.ref === 'object') {
        const focusables = collectFocusableDom(n, sandbox);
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

  return { sandbox, renderAndFlush };
}

function modApply(mod, injected, registered) {
  mod.apply({
    tools: { register: () => () => {} },
    slots: {
      inject(name, fn) { injected.push([name, fn]); return () => {}; },
      register(spec, comp) { registered.push({ spec, comp }); return () => {}; },
    },
    get: () => null,
    effect: () => {},
    logger: { info() {}, warn() {}, error() {} },
  });
  for (const [, fn] of injected) fn();
}

const makeResp = (status, data) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
  text: async () => JSON.stringify(data),
});

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 15));
}

function assertDialogA11y(sandbox, renderAndFlush, titleText) {
  const { tree, refNodes } = renderAndFlush();
  const modal = findNode(tree, (n) => {
    const cn = String((n.props && n.props.className) || '');
    return cn.split(/\s+/).includes('dsb-modal') && flattenText(n).join('').includes(titleText);
  });
  assert.ok(modal, `应渲染包含「${titleText}」的 .dsb-modal`);
  const dialog = findNode(modal, (n) => {
    const cn = String((n.props && n.props.className) || '');
    return cn.split(/\s+/).includes('dsb-card');
  });
  assert.ok(dialog, `${titleText} 缺少 .dsb-card 对话框容器`);
  assert.equal(dialog.props.role, 'dialog', `${titleText} .dsb-card 缺少 role="dialog"`);
  assert.equal(dialog.props['aria-modal'], 'true', `${titleText} .dsb-card 缺少 aria-modal="true"`);
  const labelId = dialog.props['aria-labelledby'];
  assert.ok(typeof labelId === 'string' && labelId.length > 0, `${titleText} .dsb-card 缺少 aria-labelledby`);
  const heading = findNode(dialog, (n) => n.props && n.props.id === labelId);
  assert.ok(heading, `${titleText} 的 aria-labelledby="${labelId}" 找不到对应标题节点`);
  assert.ok(flattenText(heading).join('').includes(titleText));

  const cardRef = refNodes.find((r) => flattenText(r.vnode).join('').includes(titleText));
  assert.ok(cardRef && cardRef.focusables.length >= 2, `${titleText} 应有至少 2 个可聚焦元素`);
  const focusables = cardRef.focusables;
  assert.equal(
    sandbox.document.activeElement,
    focusables[0],
    `${titleText} 打开时应聚焦首个可交互元素`,
  );

  assert.equal(typeof modal.props.onKeyDown, 'function', `${titleText} 缺少 onKeyDown 键盘处理`);

  // Tab 从最后一个元素回绕到第一个
  sandbox.document.activeElement = focusables[focusables.length - 1];
  let tabPrevented = false;
  modal.props.onKeyDown({
    key: 'Tab',
    shiftKey: false,
    preventDefault() { tabPrevented = true; },
    stopPropagation() {},
  });
  assert.equal(tabPrevented, true, `${titleText} 末尾 Tab 必须 preventDefault`);
  assert.equal(sandbox.document.activeElement, focusables[0], `${titleText} 末尾 Tab 必须回绕到首个元素`);

  // Shift+Tab 从第一个元素回绕到最后一个
  sandbox.document.activeElement = focusables[0];
  let shiftTabPrevented = false;
  modal.props.onKeyDown({
    key: 'Tab',
    shiftKey: true,
    preventDefault() { shiftTabPrevented = true; },
    stopPropagation() {},
  });
  assert.equal(shiftTabPrevented, true, `${titleText} 首个 Shift+Tab 必须 preventDefault`);
  assert.equal(sandbox.document.activeElement, focusables[focusables.length - 1], `${titleText} 首个 Shift+Tab 必须回绕到末尾元素`);

  // Esc 关闭弹窗
  let escPrevented = false;
  modal.props.onKeyDown({
    key: 'Escape',
    preventDefault() { escPrevented = true; },
    stopPropagation() {},
  });
  assert.equal(escPrevented, true, `${titleText} Esc 应 preventDefault`);
  const afterClose = renderAndFlush().tree;
  const stillOpen = findNode(afterClose, (n) => {
    const cn = String((n.props && n.props.className) || '');
    return cn.split(/\s+/).includes('dsb-modal') && flattenText(n).join('').includes(titleText);
  });
  assert.equal(stillOpen, null, `${titleText} 按 Esc 后应关闭弹窗`);
}

test('UI-02：能力探测 / 压测 / 扫码配对三弹窗具备 dialog 语义、初始焦点、Tab 焦点陷阱与 Esc 关闭', async () => {
  let pairCount = 0;
  const { sandbox, renderAndFlush } = mountClient(async (url) => {
    const u = String(url);
    if (u.endsWith('/session')) return makeResp(200, { ok: true, token: 'sess-ui02' });
    if (u.includes('/workloads')) {
      return makeResp(200, {
        ok: true,
        workloads: [{ id: 'nvenc', name: 'NVENC 编码', estSec: 5, enabled: true }],
      });
    }
    if (u.endsWith('/pair')) {
      pairCount += 1;
      if (pairCount === 1) {
        return makeResp(200, {
          ok: true,
          role: 'operator',
          code: 'UI02OK',
          svg: '<svg>OK</svg>',
          expires_at: Math.floor(Date.now() / 1000) + 120,
          payload: { u: 'http://192.168.1.10:8965' },
        });
      }
      return new Promise(() => {});
    }
    return makeResp(200, { ok: true });
  });

  const initial = renderAndFlush().tree;

  // 1) 能力探测弹窗
  const wlBtn = findNode(initial, (n) => n.type === 'button' && flattenText(n).join('') === '能力探测');
  assert.ok(wlBtn);
  wlBtn.props.onClick();
  await flushMicrotasks();
  assertDialogA11y(sandbox, renderAndFlush, '能力探测（只测本机）');

  // 2) 稳定性压测弹窗
  const tree2 = renderAndFlush().tree;
  const stressBtn = findNode(tree2, (n) => n.type === 'button' && flattenText(n).join('') === '压测');
  assert.ok(stressBtn);
  stressBtn.props.onClick();
  assertDialogA11y(sandbox, renderAndFlush, '稳定性压测（可选，只测本机）');

  // 3) 手机扫码配对弹窗（含 Esc 关闭清 pairData 验证）
  const tree3 = renderAndFlush().tree;
  const pairBtn = findNode(tree3, (n) => n.type === 'button' && String((n.props && n.props.className) || '').includes('dsb-pair-btn'));
  assert.ok(pairBtn);
  pairBtn.props.onClick();
  await flushMicrotasks();
  assertDialogA11y(sandbox, renderAndFlush, '手机扫码配对');

  // Esc 关闭后当前 UI 不应留下 UI02OK 卡片；但 2.9.2 起重开会复用仍在有效期的码，
  // 且不得再发一次 /pair（R2：把「关掉再开」从 429 入口改成复用入口）。
  const treeAfterEsc = renderAndFlush().tree;
  assert.equal(flattenText(treeAfterEsc).join('').includes('UI02OK'), false, 'Esc 关闭后当前 UI 不应保留旧码卡');
  const pairBtnReopen = findNode(treeAfterEsc, (n) => n.type === 'button' && String((n.props && n.props.className) || '').includes('dsb-pair-btn'));
  pairBtnReopen.props.onClick();
  const reopenedTree = renderAndFlush().tree;
  assert.equal(pairCount, 1, '重开应复用有效码，不再发 /pair');
  assert.equal(flattenText(reopenedTree).join('').includes('UI02OK'), true, '重开应展示仍有效的缓存码');
});
