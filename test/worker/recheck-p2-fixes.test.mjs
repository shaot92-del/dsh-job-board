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

function loadClientBundle(extraSandbox = {}) {
  let modExports = null;
  const body = makeDomNode('body');
  const head = makeDomNode('head');
  const winListeners = new Map();
  const timers = [];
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
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { origin: 'http://127.0.0.1:8965', href: 'http://127.0.0.1:8965/' },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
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
        const fakeReact = {
          createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
          useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
          useEffect: () => {},
          useRef: (v) => ({ current: v }),
          Component: class {},
        };
        modExports = spec.factory(() => fakeReact);
      },
    },
  };
  const sandbox = {
    window: win,
    document: doc,
    localStorage: win.localStorage,
    console,
    setTimeout: (fn) => { const id = { fn }; timers.push(id); return id; },
    clearTimeout: () => {},
    setInterval: (fn) => { const id = { fn }; timers.push(id); return id; },
    clearInterval: () => {},
    requestAnimationFrame: (fn) => { fn(); return 1; },
    MutationObserver: class { observe() {} disconnect() {} },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, counts: {}, machines: [] }), text: async () => '{}' }),
    URL,
    URLSearchParams,
    encodeURIComponent,
    AbortController,
    ...extraSandbox,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(CLIENT_SRC, sandbox, { filename: 'lib/client.js' });
  return { modExports, doc, win, sandbox };
}

test('R1: 桌宠 keydown Enter/Space 真实切换气泡且 Esc 收起，气泡不硬编码暗色内联样式', () => {
  const { modExports, doc } = loadClientBundle();
  assert.ok(modExports && typeof modExports.apply === 'function');
  const disposers = [];
  const ctx = {
    slots: { inject: () => () => {} },
    effect: (fn) => disposers.push(fn),
  };
  const disposeAll = modExports.apply(ctx);

  const pet = doc.getElementById('dsb-pet-root');
  assert.ok(pet, '应挂载 #dsb-pet-root');
  const bubble = pet.children.find((c) => c.className === 'dsbp-bubble');
  assert.ok(bubble, '应包含 .dsbp-bubble 子节点');

  // R2: 气泡不得通过内联样式硬编码深色背景/文字/边框覆盖 CSS 变量
  assert.equal(bubble.style.background, undefined, 'bubble 不得硬编码内联 background');
  assert.equal(bubble.style.color, undefined, 'bubble 不得硬编码内联 color');
  assert.equal(bubble.style.border, undefined, 'bubble 不得硬编码内联 border');

  // R1: Enter 打开、Space 收起、Enter 打开 + Escape 收起
  assert.equal(bubble.style.display, 'none');
  let prevented = false;
  pet.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true, 'Enter 应调用 preventDefault');
  assert.equal(bubble.style.display, 'block', '按 Enter 后气泡必须展开');

  pet.dispatchEvent({ type: 'keydown', key: ' ', preventDefault: () => {} });
  assert.equal(bubble.style.display, 'none', '按 Space 后气泡必须收起');

  pet.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault: () => {} });
  assert.equal(bubble.style.display, 'block');
  pet.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault: () => {} });
  assert.equal(bubble.style.display, 'none', '按 Escape 后气泡必须收起');

  // dispose 后应移除 keydown 监听器
  if (typeof disposeAll === 'function') disposeAll();
  for (const d of disposers) {
    const clean = d();
    if (typeof clean === 'function') clean();
  }
  pet.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault: () => {} });
  assert.equal(bubble.style.display, 'none', 'dispose 后 keydown 不得再触发');
});

test('R3: 信息文字对比度提升至 >= 0.78（保留禁用态 .45 与装饰态）', () => {
  // .dsb-id 必须 >= 0.78
  const idRule = CLIENT_SRC.match(/\.dsb-id\{[^}]*opacity:\s*(0?\.\d+)/);
  assert.ok(idRule, '应存在 .dsb-id opacity 规则');
  assert.ok(Number(idRule[1]) >= 0.78, `.dsb-id opacity 应 >= 0.78，实得 ${idRule[1]}`);

  // 全部内联 style 中的信息文字 opacity（排除非文本/禁用态）均 >= 0.75
  const lines = CLIENT_SRC.split('\n');
  const lowInline = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // 跳过 CSS 规则数组内的禁用态与 .dsb-tag.st-off（行号 < 400）
    if (i < 400) continue;
    // 跳过桌宠显隐动画 opacity = '0' / '1'
    if (line.includes("el.style.opacity = '0'") || line.includes("el.style.opacity = '1'")) continue;
    for (const m of line.matchAll(/opacity\s*:\s*([0-9.]+)/g)) {
      const val = Number(m[1]);
      if (val < 0.75) lowInline.push(`L${i + 1}: ${m[0]}`);
    }
    // 检查条件表达式中的低 opacity（如 ? 0.6 : 0.8）
    if (/opacity\s*:[^,}]*\?\s*(0?\.\d+)\s*:\s*(0?\.\d+)/.test(line)) {
      const cm = line.match(/opacity\s*:[^,}]*\?\s*(0?\.\d+)\s*:\s*(0?\.\d+)/);
      if (Number(cm[1]) < 0.75 || Number(cm[2]) < 0.75) lowInline.push(`L${i + 1}: ${cm[0]}`);
    }
  }
  assert.deepEqual(lowInline, [], `存在低于 0.75 的内联信息文字 opacity：${lowInline.join(', ')}`);
});

test('R4: machineDetail 模型列表使用稳定 key（非 dm+i 下标，支持重名与缺失兜底）', () => {
  const fakeModels = [
    { id: 'qwen2.5', source: 'bench', location: 'local', tags: ['code'] },
    { id: 'qwen2.5', source: 'declared', location: 'lan', tags: ['chat'] },
    { model: 'llama3', source: 'guessed', tags: [] },
    { source: 'guessed', tags: [] },
  ];
  const fakeMachineDetail = {
    id: 'worker-1',
    caps: {
      identity: { cpu: 'Demo CPU', ramGB: 32 },
      gpu: [{ name: 'Demo GPU' }],
      os: 'Windows 11',
      encoders: ['h264'],
      models: fakeModels,
    },
  };
  const patched = CLIENT_SRC
    .replace(
      'const [data, setData] = React.useState(null)',
      'const [data, setData] = React.useState(' + JSON.stringify({ machines: [fakeMachineDetail], tasks: [] }) + ')',
    )
    .replace(
      'const [machineDetail, setMachineDetail] = React.useState(null)',
      "const [machineDetail, setMachineDetail] = React.useState('worker-1')",
    );
  assert.notEqual(patched, CLIENT_SRC, 'machineDetail state 锚点应存在');

  let PanelComp = null;
  const fakeReact = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(8) };
    },
    useState(init) {
      return [typeof init === 'function' ? init() : init, () => {}];
    },
    useEffect() {},
    useRef(v) { return { current: v }; },
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
    Component: class {},
  };
  const doc = {
    hidden: false,
    body: makeDomNode('body'),
    head: makeDomNode('head'),
    createElement: (t) => makeDomNode(t),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const win = {
    React: fakeReact,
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
        const mod = spec.factory(() => fakeReact);
        const slots = {
          inject(_slot, fn) {
            if (typeof fn === 'function') fn();
            return () => {};
          },
          register(meta, comp) {
            if (meta && meta.name === 'main' && typeof comp === 'function') PanelComp = comp;
            return () => {};
          },
        };
        mod.apply({ slots, effect() {} });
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
    requestAnimationFrame: () => 1,
    MutationObserver: class { observe() {} disconnect() {} },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    URL,
    URLSearchParams,
    encodeURIComponent,
    AbortController,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(patched, sandbox, { filename: 'lib/client.js' });
  assert.ok(PanelComp, '应捕获 Panel 组件');
  const tree = PanelComp();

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
    if (n.props && typeof n.props.key === 'string' && n.props.key.startsWith('dm')) {
      keys.push(n.props.key);
    }
    for (const c of n.children || []) walk(c);
  };
  walk(tree);
  assert.deepEqual(keys, ['dm-qwen2.5', 'dm-qwen2.5#2', 'dm-llama3', 'dm-anon-3']);
});

test('R5: worker_control approve 拒绝跨机任务，兼容大小写本机名与 tasks 数组/对象双形态', async () => {
  let payloadToServe = {
    tasks: {
      tOther: { id: 'tOther', mode: 'agent', status: 'queued', machine: 'worker-2', goal: 'run on worker-2' },
      tMineUpper: { id: 'tMineUpper', mode: 'agent', status: 'queued', machine: 'WORKER-1', goal: 'run on worker-1' },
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

    // 跨机任务必须被拒绝
    const rCross = await wc.execute({ action: 'approve', taskId: 'tOther' });
    assert.equal(rCross.ok, false, '跨机任务审批必须拒绝');
    assert.match(rCross.error, /不匹配|跨机/);

    // 大小写兼容本机任务必须放行
    const rMine = await wc.execute({ action: 'approve', taskId: 'tMineUpper' });
    assert.equal(rMine.ok, true, `本机任务应审批成功：${JSON.stringify(rMine)}`);
    assert.equal(rMine.stored, true);

    // tasks 为数组形态同样兼容
    payloadToServe = {
      tasks: [
        { task_id: 'tArrOther', mode: 'agent', status: 'queued', machine: 'worker-9', goal: 'other arr' },
        { task_id: 'tArrMine', mode: 'agent', status: 'queued', machine: 'worker-1', goal: 'mine arr' },
      ],
    };
    const rArrCross = await wc.execute({ action: 'approve', taskId: 'tArrOther' });
    assert.equal(rArrCross.ok, false);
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

    for (const [label, tok] of [['admin', adminTok], ['machine', machTok]]) {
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
