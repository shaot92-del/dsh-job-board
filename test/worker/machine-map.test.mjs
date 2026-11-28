import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectMachine,
  machineHostnameMap,
  mapNodeIdToMachine,
} from '../../lib/index.js';

test('默认空映射', () => {
  const mapping = machineHostnameMap({});
  assert.deepEqual(Object.keys(mapping), []);
  assert.equal(detectMachine('DESKTOP-UNMAPPED', mapping), 'desktop-unmapped');
});

test('注入 DSH_MACHINE_HOSTNAMES 后 nodeId→machine 映射仍生效', () => {
  const mapping = machineHostnameMap({
    DSH_MACHINE_HOSTNAMES: JSON.stringify({ 'DESKTOP-MAP-TEST': 'MB14' }),
  });
  assert.equal(detectMachine('DESKTOP-MAP-TEST', mapping), 'MB14');
  assert.equal(mapNodeIdToMachine('desktop-map-test', mapping), 'mb14');
});

test('坏 JSON 只 warn 一次并回退空映射', () => {
  const warnings = [];
  const mapping = machineHostnameMap(
    { DSH_MACHINE_HOSTNAMES: '{bad json' },
    (message) => warnings.push(String(message)),
  );
  assert.deepEqual(Object.keys(mapping), []);
  assert.equal(warnings.length, 1);
});
