import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { apply as applyWorker } from '../../lib/worker/index.js';
import { PYTHON_EXE } from '../helper/python.mjs';
import { freeSafePort } from './safe-port.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CLIENT_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');

function makeDomNode(tag) {
  const listeners = new Map();
  const children = [];
  const attrs = new Map();
  const classSet = new Set();
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    tabIndex: -1,
    title: '',
    style: {},
    children,
    parentNode: null,
    classList: {
      add: (...cs) => cs.forEach((c) => classSet.add(c)),
      remove: (...cs) => cs.forEach((c) => classSet.delete(c)),
      contains: (c) => classSet.has(c),
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k); },
    appendChild(child) {
      child.parentNode = node;
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatchEvent(ev) {
      const set = listeners.get(ev.type);
      if (set) {
        for (const fn of [...set]) fn(ev);
      }
    },
    querySelectorAll() { return []; },
  };
  return node;
}

function loadClientBundle({ storage = {}, src = CLIENT_SRC, fetchImpl } = {}) {
  let modExports = null;
  const body = makeDomNode('body');
  const head = makeDomNode('head');
  const winListeners = new Map();
  const store = Object.assign(Object.create(null), storage);
  const doc = {
    hidden: false,
    body,
    head,
    createElement: (tag) => makeDomNode(tag),
    getElementById: (id) => {
      const walk = (n) => {
        if (n.id === id) return n;
        for (const c of n.children || []) {
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(body) || walk(head);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(8) }),
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {},
    useRef: (v) => ({ current: v }),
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
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    matchMedia: () => ({ matches: false }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (winListeners.has(type)) winListeners.get(type).delete(fn);
    },
    dispatchEvent(ev) {
      const set = winListeners.get(ev.type);
      if (set) for (const fn of [...set]) fn(ev);
    },
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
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
    localStorage: win.localStorage,
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => { fn(); return 1; },
    MutationObserver: class { observe() {} disconnect() {} },
    fetch: fetchImpl || (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, counts: { queued: 1, running: 2, bad: 0, done: 3 }, machines: [{ id: 'worker-1', online: true }], updatedAgeSec: 2 }),
      text: async () => '{}',
    })),
    URL,
    URLSearchParams,
    encodeURIComponent,
    AbortController,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox, { filename: 'lib/client.js' });
  return { modExports, doc, win, sandbox, store };
}

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function relLuminance([r, g, b]) {
  const s = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2];
}
function contrastRatio(hexA, hexB) {
  const l1 = relLuminance(hexToRgb(hexA));
  const l2 = relLuminance(hexToRgb(hexB));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('R1: 桌宠 keydown Enter/Space 真实切换气泡且 Esc 收起，气泡不硬编码暗色内联样式', () => {
  // 1) 展开态：Enter 打开、Space 收起、Enter+Esc 收起、dispose 清理监听
  const { modExports, doc, win } = loadClientBundle({ storage: { 'dsh-board-theme': 'light' } });
  const ctx = { slots: { inject: () => () => {}, register: () => () => {} }, effect: () => {} };
  const disposeAll = modExports.apply(ctx);

  const pet = doc.getElementById('dsb-pet-root');
  assert.ok(pet, '应挂载 #dsb-pet-root');
  assert.equal(pet.getAttribute('data-theme'), 'light', '桌宠根节点应同步当前浅色主题');
  const bubble = pet.children.find((c) => c.className === 'dsbp-bubble');
  assert.ok(bubble, '应包含 .dsbp-bubble 子节点');
  assert.equal(bubble.style.background, undefined, 'bubble 不得硬编码内联 background');
  assert.equal(bubble.style.color, undefined, 'bubble 不得硬编码内联 color');
  assert.equal(bubble.style.border, undefined, 'bubble 不得硬编码内联 border');

  assert.equal(bubble.style.display, 'none');
  let prevented = false;
  pet.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(bubble.style.display, 'block', '按 Enter 后气泡必须展开');

  pet.dispatchEvent({ type: 'keydown', key: ' ', preventDefault: () => {} });
  assert.equal(bubble.style.display, 'none', '按 Space 后气泡必须收起');

  pet.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault: () => {} });
  assert.equal(bubble.style.display, 'block');
  pet.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault: () => {} });
  assert.equal(bubble.style.display, 'none', '按 Escape 后气泡必须收起');

  // 主题切换事件同步更新 data-theme
  win.dispatchEvent(new win.CustomEvent('dsh-board-theme-change', { detail: 'dark' }));
  assert.equal(pet.getAttribute('data-theme'), 'dark');

  if (typeof disposeAll === 'function') disposeAll();
  pet.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault: () => {} });
  assert.equal(bubble.style.display, 'none', 'dispose 后 keydown 不得再触发');

  // 2) 收起态（26px）：按 Enter 必须先恢复展开（同指针点击 applyCollapsed(false)），不得在 26px 宽下展开截断气泡
  const colRun = loadClientBundle({ storage: { 'dsh-board-pet-collapsed': '1' } });
  const disposeCol = colRun.modExports.apply(ctx);
  const colPet = colRun.doc.getElementById('dsb-pet-root');
  const colBubble = colPet.children.find((c) => c.className === 'dsbp-bubble');
  assert.equal(colPet.style.width, '26px', '收起态初始宽度应为 26px');
  assert.equal(colBubble.style.display, 'none');

  colPet.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault: () => {} });
  assert.notEqual(colPet.style.width, '26px', '收起态按 Enter 必须恢复展开宽度');
  assert.equal(colBubble.style.display, 'none', '首次 Enter 仅恢复展开，不以收起态弹气泡');

  colPet.dispatchEvent({ type: 'keydown', key: ' ', preventDefault: () => {} });
  assert.equal(colBubble.style.display, 'block', '恢复展开后按 Space 正常切换气泡');
  if (typeof disposeCol === 'function') disposeCol();
});

test('R3: 信息文字对比度提升至 >= 0.78（保留禁用态 .45 与装饰态）', async () => {
  // 行为级验证 1：注入真实 <style> 并解析实际下发 CSS 规则 + 计算浅色芯片 WCAG AA 对比度
  const { modExports, doc } = loadClientBundle({ storage: { 'dsh-board-theme': 'light' } });
  const disposeAll = modExports.apply({ slots: { inject: () => () => {}, register: () => () => {} }, effect: () => {} });
  const styleEl = doc.head.children.find((c) => c.tagName === 'STYLE');
  assert.ok(styleEl && styleEl.textContent.length > 0, '应向 document.head 注入真实样式表');
  const cssText = styleEl.textContent;

  for (const sel of ['.dsb-id', '.dsb-note', '.dsbp-bubble .m', '.dsb-n']) {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = cssText.match(new RegExp(esc + '\\{[^}]*opacity:\\s*(0?\\.\\d+)'));
    assert.ok(m, `注入 CSS 应包含 ${sel} opacity`);
    assert.ok(Number(m[1]) >= 0.78, `${sel} opacity 应 >= 0.78，实得 ${m[1]}`);
  }
  for (const kind of ['q', 'r', 'b', 'd']) {
    const m = cssText.match(new RegExp(`\\.dsbp\\[data-theme="light"\\] \\.dsbp-chip\\.${kind}\\{background:(#[0-9a-f]{6});border-color:#[0-9a-f]{6};color:(#[0-9a-f]{6})\\}`, 'i'));
    assert.ok(m, `浅色桌宠应定义 .dsbp-chip.${kind} 规则`);
    const cr = contrastRatio(m[1], m[2]);
    assert.ok(cr >= 4.5, `浅色 .dsbp-chip.${kind} 对比度应 >= 4.5:1，实得 ${cr.toFixed(2)}`);
  }

  // 行为级验证 2：实际按 Enter 触发 refreshBubble()，检查真实渲染出的 .dsbp-chip 节点不含硬编码暗色内联样式
  const pet = doc.getElementById('dsb-pet-root');
  pet.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault: () => {} });
  await new Promise((r) => setTimeout(r, 20));
  const bubble = pet.children.find((c) => c.className === 'dsbp-bubble');
  const chips = [];
  const collectChips = (n) => {
    if (!n) return;
    if (String(n.className || '').includes('dsbp-chip')) chips.push(n);
    for (const c of n.children || []) collectChips(c);
  };
  collectChips(bubble);
  assert.equal(chips.length, 4, '气泡展开后应渲染 4 个 .dsbp-chip');
  for (const ch of chips) {
    assert.equal(ch.style.background, undefined, 'dsbp-chip 不得硬编码内联 background');
    assert.equal(ch.style.color, undefined, 'dsbp-chip 不得硬编码内联 color');
    assert.equal(ch.style.border, undefined, 'dsbp-chip 不得硬编码内联 border');
  }
  if (typeof disposeAll === 'function') disposeAll();

  // 行为级验证 3：真实渲染 Panel（含机器卡 + 机器详情弹窗），遍历实际 vnode 树验证全部渲染节点 inline opacity >= 0.75
  const fakeMachine = {
    id: 'worker-1',
    online: true,
    live: { memUsedGB: 10, memTotalGB: 32, memPct: 31, cpuPct: 12, cores: 8, diskPct: 40 },
    caps: {
      identity: { cpu: 'Demo CPU', ramGB: 32 },
      gpu: [{ name: 'Demo GPU' }],
      os: 'Windows 11',
      tools: { ffmpeg: { encoders: ['h264'] } },
      models: [{ id: 'qwen2.5', source: 'guessed', location: 'local', tags: ['code'] }],
      stability: { level: 'good', windowDays: 30, events: { tdr: 0, bugcheck: 0 } },
    },
  };
  const patched = CLIENT_SRC
    .replace('const [data, setData] = React.useState(null)', 'const [data, setData] = React.useState(' + JSON.stringify({ machines: [fakeMachine], tasks: [], updatedAgeSec: 3 }) + ')')
    .replace('const [machineDetail, setMachineDetail] = React.useState(null)', "const [machineDetail, setMachineDetail] = React.useState('worker-1')");
  let PanelComp = null;
  const runPanel = loadClientBundle({ src: patched });
  runPanel.modExports.apply({
    slots: {
      inject(_s, fn) { if (typeof fn === 'function') fn(); return () => {}; },
      register(meta, comp) { if (meta && meta.name === 'main') PanelComp = comp; return () => {}; },
    },
    effect() {},
  });
  assert.ok(PanelComp, '应捕获 Panel 组件');
  const lowRendered = [];
  const walkVnode = (n) => {
    if (!n || typeof n !== 'object') return;
    if (typeof n.type === 'function') {
      if (n.type.prototype && typeof n.type.prototype.render === 'function') {
        const inst = new n.type(n.props);
        inst.props = Object.assign({}, n.props, { children: n.children });
        walkVnode(inst.render());
      } else {
        walkVnode(n.type(n.props));
      }
      return;
    }
    if (n.props && n.props.style && typeof n.props.style.opacity === 'number' && n.props.style.opacity < 0.75) {
      lowRendered.push({ type: n.type, opacity: n.props.style.opacity });
    }
    for (const c of n.children || []) walkVnode(c);
  };
  walkVnode({ type: PanelComp, props: {}, children: [] });
  assert.deepEqual(lowRendered, [], `实际渲染树存在低于 0.75 的内联 opacity：${JSON.stringify(lowRendered)}`);
});

test('R4: machineDetail 模型列表使用稳定 key（非 dm+i 下标，支持重名与缺失兜底）', () => {
  const renderModelKeys = (models) => {
    const fakeMachineDetail = {
      id: 'worker-1',
      caps: { identity: { cpu: 'Demo CPU', ramGB: 32 }, gpu: [{ name: 'Demo GPU' }], os: 'Windows 11', models },
    };
    const patched = CLIENT_SRC
      .replace('const [data, setData] = React.useState(null)', 'const [data, setData] = React.useState(' + JSON.stringify({ machines: [fakeMachineDetail], tasks: [] }) + ')')
      .replace('const [machineDetail, setMachineDetail] = React.useState(null)', "const [machineDetail, setMachineDetail] = React.useState('worker-1')");
    let PanelComp = null;
    const run = loadClientBundle({ src: patched });
    run.modExports.apply({
      slots: {
        inject(_s, fn) { if (typeof fn === 'function') fn(); return () => {}; },
        register(meta, comp) { if (meta && meta.name === 'main') PanelComp = comp; return () => {}; },
      },
      effect() {},
    });
    const keys = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (typeof n.type === 'function') {
        if (n.type.prototype && typeof n.type.prototype.render === 'function') {
          const inst = new n.type(n.props);
          inst.props = Object.assign({}, n.props, { children: n.children });
          walk(inst.render());
        } else {
          walk(n.type(n.props));
        }
        return;
      }
      if (n.props && typeof n.props.key === 'string' && n.props.key.startsWith('dm-')) {
        keys.push(n.props.key);
      }
      for (const c of n.children || []) walk(c);
    };
    walk({ type: PanelComp, props: {}, children: [] });
    return keys;
  };

  // 碰撞用例 1：x, x, x#2 → 3 个唯一 key 且唯一 ID x#2 必须拿到规范 key dm-id:x#2（重排前后一致）
  const k1 = renderModelKeys([{ id: 'x' }, { id: 'x' }, { id: 'x#2' }]);
  assert.equal(k1.length, 3);
  assert.equal(new Set(k1).size, 3, `重复+含#碰撞：${JSON.stringify(k1)}`);
  assert.equal(k1[2], 'dm-id:x#2', `唯一 ID x#2 不得被重复项抢占：${JSON.stringify(k1)}`);
  const k1Rev = renderModelKeys([{ id: 'x#2' }, { id: 'x' }, { id: 'x' }]);
  assert.equal(k1Rev[0], 'dm-id:x#2', `换序后唯一 ID x#2 规范 key 必须不变：${JSON.stringify(k1Rev)}`);

  // 碰撞用例 2：dm-id:x, dm-id:x, dm-id:x#2 → 唯一 ID dm-id:x#2 拿到规范 key dm-id:dm-id:x#2
  const kPref = renderModelKeys([{ id: 'dm-id:x' }, { id: 'dm-id:x' }, { id: 'dm-id:x#2' }]);
  assert.equal(kPref.length, 3);
  assert.equal(new Set(kPref).size, 3, `前缀碰撞：${JSON.stringify(kPref)}`);
  assert.equal(kPref[2], 'dm-id:dm-id:x#2', `唯一 ID dm-id:x#2 必须保持规范 key：${JSON.stringify(kPref)}`);

  // 碰撞用例 3：3 个缺失 ID + 真实 ID 'anon-2' → 4 个唯一 key 且 anon-2 拿到 dm-id:anon-2
  const k2 = renderModelKeys([{}, {}, {}, { id: 'anon-2' }]);
  assert.equal(k2.length, 4);
  assert.equal(new Set(k2).size, 4, `缺失ID与anon-2碰撞：${JSON.stringify(k2)}`);
  assert.equal(k2[3], 'dm-id:anon-2');

  // 碰撞用例 4：混合向量（含 qwen2.5, qwen2.5, qwen2.5#2, __proto__, constructor, model 兜底）
  const k3 = renderModelKeys([
    { id: 'qwen2.5' },
    { id: 'qwen2.5' },
    { id: 'qwen2.5#2' },
    { id: '__proto__' },
    { id: 'constructor' },
    { id: '__proto__' },
    { model: 'llama3' },
  ]);
  assert.equal(k3.length, 7);
  assert.equal(new Set(k3).size, 7, `混合向量碰撞：${JSON.stringify(k3)}`);
  assert.equal(k3[2], 'dm-id:qwen2.5#2', `唯一 ID qwen2.5#2 不得被抢占：${JSON.stringify(k3)}`);
  assert.equal(k3[4], 'dm-id:constructor');
  assert.equal(k3[6], 'dm-id:llama3');
});

test('R5: worker_control approve 拒绝跨机任务，兼容大小写本机名与 tasks 数组/对象双形态', async () => {
  let payloadToServe = {
    tasks: {
      tMissing: { id: 'tMissing', mode: 'agent', status: 'queued', goal: 'no machine' },
      tBlank: { id: 'tBlank', mode: 'agent', status: 'queued', machine: '   ', goal: 'blank machine' },
      tOther: { id: 'tOther', mode: 'agent', status: 'queued', machine: 'worker-2', goal: 'run on worker-2' },
      tMineUpper: { id: 'tMineUpper', mode: 'agent', status: 'queued', machine: '  WORKER-1  ', goal: 'run on worker-1' },
    },
  };
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payloadToServe));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-r5-approve-'));
  try {
    const defs = {};
    const root = { on: () => () => {} };
    const ctx = {
      [Symbol.for('cordis.root')]: root,
      tools: { register: (def) => { defs[def.name] = def; return () => {}; } },
      on: () => () => {},
      effect: () => {},
      logger: { info() {}, warn() {}, error() {} },
    };
    applyWorker(ctx, {
      machine: 'worker-1',
      workerMode: 'off',
      boardUrl: `http://127.0.0.1:${port}`,
      agentEnabled: true,
      agentPreset: 'default',
      agentCwdRoot: os.homedir(),
      stateDir,
    });
    const wc = defs.worker_control;
    assert.ok(wc, '应注册 worker_control');

    // 空/缺失 machine 必须 fail-closed 拒绝
    const rMissing = await wc.execute({ action: 'approve', taskId: 'tMissing' });
    assert.equal(rMissing.ok, false, '缺失 machine 必须拒绝');
    assert.match(rMissing.error, /machine 为空|未指定归属机器/);

    const rBlank = await wc.execute({ action: 'approve', taskId: 'tBlank' });
    assert.equal(rBlank.ok, false, '空白 machine 必须拒绝');
    assert.match(rBlank.error, /machine 为空|未指定归属机器/);

    // 跨机任务必须被拒绝
    const rCross = await wc.execute({ action: 'approve', taskId: 'tOther' });
    assert.equal(rCross.ok, false, '跨机任务审批必须拒绝');
    assert.match(rCross.error, /不匹配|跨机/);

    // 大小写+首尾空格兼容本机任务必须放行
    const rMine = await wc.execute({ action: 'approve', taskId: 'tMineUpper' });
    assert.equal(rMine.ok, true, `本机任务应审批成功：${JSON.stringify(rMine)}`);
    assert.equal(rMine.stored, true);

    // tasks 为数组形态同样覆盖缺失/跨机/匹配
    payloadToServe = {
      tasks: [
        { task_id: 'tArrNoMachine', mode: 'agent', status: 'queued', goal: 'no m' },
        { task_id: 'tArrOther', mode: 'agent', status: 'queued', machine: 'worker-9', goal: 'other arr' },
        { task_id: 'tArrMine', mode: 'agent', status: 'queued', machine: 'worker-1', goal: 'mine arr' },
      ],
    };
    assert.equal((await wc.execute({ action: 'approve', taskId: 'tArrNoMachine' })).ok, false);
    assert.equal((await wc.execute({ action: 'approve', taskId: 'tArrOther' })).ok, false);
    const rArrMine = await wc.execute({ action: 'approve', taskId: 'tArrMine' });
    assert.equal(rArrMine.ok, true, `数组形态本机任务应审批成功：${JSON.stringify(rArrMine)}`);
  } finally {
    server.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('R6: board_server.py /api/health 返回服务启动以来的 uptime 秒数而非 Unix epoch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-r6-health-'));
  const adminTok = 'admin-health-tok-0123456789abcdef';
  const machTok = 'mach-health-tok-0123456789abcdef';
  const port = await freeSafePort();
  const child = spawn(
    PYTHON_EXE,
    [path.join(ROOT, 'tools', 'board_server.py'), '--port', String(port), '--bind', '127.0.0.1', '--state', path.join(dir, 'state.json')],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        GP_BOARD_TOKEN_MAP: JSON.stringify({ admin: adminTok, 'worker-1': machTok }),
        GP_BOARD_TOKEN: '',
        GP_BOARD_TOKENS: '',
      },
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  try {
    let ready = false;
    for (let i = 0; i < 60; i++) {
      if (child.exitCode !== null) throw new Error('board_server exited early: ' + child.exitCode);
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.ok(ready, 'board_server 应在超时前启动');

    // 通过真实配对流程签发 operator 与 viewer 令牌，覆盖全部四类角色（admin/machine/operator/viewer）
    const issueRoleToken = async (role) => {
      const cRes = await fetch(`http://127.0.0.1:${port}/api/pair/code`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-board-token': adminTok },
        body: JSON.stringify({ role }),
      });
      assert.equal(cRes.status, 200, `pair/code ${role}`);
      const { code } = await cRes.json();
      const exRes = await fetch(`http://127.0.0.1:${port}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, device_id: `dev-${role}-1`, device_name: `test-${role}` }),
      });
      assert.equal(exRes.status, 200, `pair exchange ${role}`);
      const ex = await exRes.json();
      assert.ok(ex.token, `应返回 ${role} token`);
      return ex.token;
    };
    const opTok = await issueRoleToken('operator');
    const vwTok = await issueRoleToken('viewer');

    for (const [label, tok] of [['admin', adminTok], ['machine', machTok], ['operator', opTok], ['viewer', vwTok]]) {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
        headers: { 'x-board-token': tok },
      });
      assert.equal(res.status, 200, label);
      const data = await res.json();
      assert.equal(typeof data.uptime, 'number', `${label} uptime 应为数字`);
      assert.ok(data.uptime >= 0 && data.uptime < 120, `${label} uptime 应为启动秒数而非 epoch，实得 ${data.uptime}`);
    }
  } finally {
    try { child.kill(); } catch { /* ignore */ }
    await Promise.race([
      new Promise((r) => child.once('exit', r)),
      new Promise((r) => setTimeout(r, 2000)),
    ]);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
