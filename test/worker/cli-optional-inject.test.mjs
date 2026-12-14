import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cli-inject-'));
process.env.DSH_TEAM_STATE_DIR = STATE_DIR;
process.env.DSH_TEAM_IDENTITY_DIR = STATE_DIR;

const { apply } = await import('../../lib/index.js');

function makeBaseServices() {
  const tools = new Set();
  const routes = [];
  return {
    tools,
    routes,
    toolsSvc: {
      register(def) {
        tools.add(def.name);
        return () => {
          tools.delete(def.name);
        };
      },
    },
    webServerSvc: {
      register(spec) {
        routes.push(spec.path);
        return () => {};
      },
      getOrigin() {
        return 'http://127.0.0.1:1';
      },
    },
  };
}

function baseConfig() {
  return {
    boardUrl: 'http://127.0.0.1:1',
    machine: 'cli-test-host',
    autoDispatch: false,
    workerMode: 'off',
  };
}

test.after(() => {
  try {
    fs.rmSync(STATE_DIR, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

test('strict Proxy ctx: accessing undeclared cli/logger throws without inject -> apply still succeeds', () => {
  const { tools, routes, toolsSvc, webServerSvc } = makeBaseServices();
  const base = {
    tools: toolsSvc,
    webServer: webServerSvc,
    on: () => () => {},
  };
  const strictCtx = new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'cli' || prop === 'logger') {
        throw new Error(`cannot get property "${String(prop)}" without inject`);
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  let cleanup = null;
  assert.doesNotThrow(() => {
    cleanup = apply(strictCtx, baseConfig());
  });
  assert.equal(typeof cleanup, 'function');
  assert.ok(tools.size > 0, 'tools should still be registered');
  assert.ok(routes.includes('/api/board/ui/doctor'), 'UI routes should still be registered');
  cleanup();
});

test('Cordis-style ctx.inject([cli]): absent cli stays pending without touching ctx.cli and disposes on cleanup', () => {
  const { toolsSvc, webServerSvc } = makeBaseServices();
  let directCliReads = 0;
  let injectedDeps = null;
  let subFiberDisposed = 0;

  const base = {
    tools: toolsSvc,
    webServer: webServerSvc,
    on: () => () => {},
    inject(deps, _cb) {
      injectedDeps = deps;
      return {
        dispose() {
          subFiberDisposed += 1;
        },
      };
    },
  };
  const strictCtx = new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'cli') {
        directCliReads += 1;
        throw new Error('cannot get property "cli" without inject');
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const cleanup = apply(strictCtx, baseConfig());
  assert.equal(directCliReads, 0, 'must not read ctx.cli directly when ctx.inject is available');
  assert.deepEqual(injectedDeps, ['cli']);
  assert.equal(subFiberDisposed, 0);
  cleanup();
  assert.equal(subFiberDisposed, 1, 'cleanup should dispose optional cli child fiber');
});

test('Cordis-style ctx.inject([cli]): registers board pair when cli becomes available and cleans up via effect', () => {
  const { toolsSvc, webServerSvc } = makeBaseServices();
  const registered = [];
  let cliDisposed = 0;
  let pendingCb = null;
  const subEffects = [];

  const base = {
    tools: toolsSvc,
    webServer: webServerSvc,
    on: () => () => {},
    inject(deps, cb) {
      assert.deepEqual(deps, ['cli']);
      pendingCb = cb;
      return {
        dispose() {
          while (subEffects.length) subEffects.pop()();
        },
      };
    },
  };
  const strictCtx = new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'cli') {
        throw new Error('cannot get property "cli" without inject');
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const cleanup = apply(strictCtx, baseConfig());
  assert.equal(registered.length, 0);
  assert.equal(typeof pendingCb, 'function');

  // Simulate cli service becoming available later
  pendingCb({
    cli: {
      register(spec) {
        registered.push(spec);
        return () => {
          cliDisposed += 1;
        };
      },
    },
    effect(fn) {
      const d = fn();
      if (typeof d === 'function') subEffects.push(d);
    },
  });

  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, 'board pair');
  assert.equal(typeof registered[0].run, 'function');
  assert.equal(cliDisposed, 0);

  cleanup();
  assert.equal(cliDisposed, 1, 'cli disposer must be called once on cleanup');
});

test('legacy ctx without ctx.inject: registers board pair via ctx.cli and disposes on cleanup', () => {
  const { toolsSvc, webServerSvc } = makeBaseServices();
  const registered = [];
  let cliDisposed = 0;

  const legacyCtx = {
    tools: toolsSvc,
    webServer: webServerSvc,
    on: () => () => {},
    cli: {
      register(spec) {
        registered.push(spec);
        return () => {
          cliDisposed += 1;
        };
      },
    },
  };

  const cleanup = apply(legacyCtx, baseConfig());
  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, 'board pair');
  assert.equal(cliDisposed, 0);
  cleanup();
  assert.equal(cliDisposed, 1);
});

test('fallback ctx.get(cli) without ctx.inject: uses ctx.get without touching throwing ctx.cli', () => {
  const { toolsSvc, webServerSvc } = makeBaseServices();
  const registered = [];
  let cliDisposed = 0;
  let directCliReads = 0;

  const base = {
    tools: toolsSvc,
    webServer: webServerSvc,
    on: () => () => {},
    get(name) {
      if (name !== 'cli') return undefined;
      return {
        register(spec) {
          registered.push(spec);
          return () => {
            cliDisposed += 1;
          };
        },
      };
    },
  };
  const strictCtx = new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'cli') {
        directCliReads += 1;
        throw new Error('cannot get property "cli" without inject');
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const cleanup = apply(strictCtx, baseConfig());
  assert.equal(directCliReads, 0);
  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, 'board pair');
  cleanup();
  assert.equal(cliDisposed, 1);
});
