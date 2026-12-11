import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPayload,
  parsePayload,
  payloadToQrSvg,
  payloadToTerminal,
} from '../../lib/board-pairing.js';

test('pair-payload：v2 编解码往返、UTF-8 <= 300B 且忽略未知字段', () => {
  const p = buildPayload({
    url: 'http://192.168.1.20:8965/',
    code: '7F3K9Q',
    role: 'operator',
    name: 'host-书房',
  });
  assert.equal(p.v, 2);
  assert.equal(p.u, 'http://192.168.1.20:8965');
  assert.equal(p.c, '7F3K9Q');
  assert.equal(p.r, 'operator');
  assert.equal(p.n, 'host-书房');

  const json = JSON.stringify({ ...p, extraUnknownField: 'ignore-me' });
  assert.ok(Buffer.byteLength(json, 'utf8') <= 300);
  const parsed = parsePayload(json);
  assert.deepEqual(parsed, {
    v: 2,
    u: 'http://192.168.1.20:8965',
    c: '7F3K9Q',
    r: 'operator',
    n: 'host-书房',
  });
});

test('pair-payload：拒绝非法 v / u / c / r', () => {
  assert.throws(() => parsePayload(JSON.stringify({ v: 1, u: 'http://192.168.1.20:8965', c: '7F3K9Q', r: 'operator' })), /version|v/i);
  assert.throws(() => parsePayload(JSON.stringify({ v: 2, u: 'http://127.0.0.1:8965', c: '7F3K9Q', r: 'operator' })), /loopback|url|u/i);
  assert.throws(() => parsePayload(JSON.stringify({ v: 2, u: 'http://localhost:8965', c: '7F3K9Q', r: 'operator' })), /loopback|url|u/i);
  assert.throws(() => parsePayload(JSON.stringify({ v: 2, u: 'ftp://192.168.1.20:8965', c: '7F3K9Q', r: 'operator' })), /http|url|u/i);
  assert.throws(() => parsePayload(JSON.stringify({ v: 2, u: 'http://192.168.1.20:8965/', c: '7F3K9Q', r: 'operator' })), /trailing|slash|url|u/i);
  assert.throws(() => parsePayload(JSON.stringify({ v: 2, u: 'http://192.168.1.20:8965', c: '7F3K9I', r: 'operator' })), /code|c/i);
  assert.throws(() => parsePayload(JSON.stringify({ v: 2, u: 'http://192.168.1.20:8965', c: '7f3k9q', r: 'operator' })), /code|c/i);
  assert.throws(() => parsePayload(JSON.stringify({ v: 2, u: 'http://192.168.1.20:8965', c: '7F3K9Q', r: 'admin' })), /role|r/i);
  assert.throws(() => buildPayload({ url: 'http://192.168.1.20:8965', code: '7F3K9Q', role: 'operator', name: 'x'.repeat(33) }), /name|32|n/i);
});

test('pair-payload：QR SVG 与终端块字符渲染非空且合法', () => {
  const p = buildPayload({
    url: 'http://192.168.1.20:8965',
    code: '7F3K9Q',
    role: 'operator',
    name: 'host-study',
  });
  const svg = payloadToQrSvg(p);
  assert.equal(typeof svg, 'string');
  assert.ok(svg.startsWith('<svg') && svg.includes('</svg>'), 'SVG 应包含完整 <svg> 标签');
  assert.ok(svg.length > 200, 'SVG 内容过短');

  const term = payloadToTerminal(p);
  assert.equal(typeof term, 'string');
  assert.ok(term.split('\n').length >= 10, '终端二维码应有多行');
  assert.ok(/[▀▄█]/.test(term), '终端二维码应包含半块/全块字符');
});

test('SEC-2828-08：拒绝全部回环与未指定地址变体（127/8、0/8、::1、IPv4-mapped、*.localhost、尾点）', () => {
  const badUrls = [
    'http://127.0.0.1:8965',
    'http://127.0.0.2:8965',
    'http://127.255.255.254:8965',
    'http://127.1:8965',
    'http://0.0.0.0:8965',
    'http://0.1.2.3:8965',
    'http://[::1]:8965',
    'http://[::]:8965',
    'http://[::ffff:127.0.0.1]:8965',
    'http://[::ffff:127.0.0.2]:8965',
    'http://[::ffff:0.0.0.0]:8965',
    'http://localhost:8965',
    'http://localhost.:8965',
    'http://foo.localhost:8965',
    'http://sub.localhost.:8965',
  ];
  for (const u of badUrls) {
    assert.throws(
      () => buildPayload({ url: u, code: '7F3K9Q', role: 'operator', name: 'host' }),
      /loopback|unspecified|url/i,
      `buildPayload 必须拒绝 ${u}`,
    );
    assert.throws(
      () => parsePayload(JSON.stringify({ v: 2, u, c: '7F3K9Q', r: 'operator' })),
      /loopback|unspecified|url/i,
      `parsePayload 必须拒绝 ${u}`,
    );
  }
});
