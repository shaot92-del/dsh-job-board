import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { listLanAddresses } from '../../lib/board-net.js';

function addr(address, family = 'IPv4', internal = false) {
  return { address, family, internal };
}

test('board-net：过滤 loopback / 非 IPv4 / 链路本地 / CGNAT 与虚拟网卡，RFC1918 优先', () => {
  const fakeIfaces = {
    Loopback: [addr('127.0.0.1', 'IPv4', true), addr('::1', 'IPv6', true)],
    'VMware Network Adapter VMnet1': [addr('192.168.188.1')],
    'VMware Network Adapter VMnet8': [addr('192.168.211.1')],
    'vEthernet (WSL (Hyper-V firewall))': [addr('172.24.160.1')],
    'vEthernet (Default Switch)': [addr('172.30.16.1')],
    'VirtualBox Host-Only Network': [addr('192.168.56.1')],
    Tailscale: [addr('100.88.12.34')],
    'ZeroTier One [abcd]': [addr('10.147.20.5')],
    'docker0': [addr('172.17.0.1')],
    Meta: [addr('198.18.0.1')],
    Clash: [addr('198.18.0.2')],
    'Radmin VPN': [addr('26.1.2.3')],
    'Microsoft Wi-Fi Direct Virtual Adapter': [addr('192.168.137.1')],
    '以太网': [addr('93.184.216.34'), addr('fe80::1', 'IPv6')],
    'WLAN': [addr('192.168.1.20'), addr('169.254.10.2')],
    'LAN-B': [addr('10.0.0.8')],
  };

  const list = listLanAddresses(fakeIfaces);
  assert.deepEqual(
    list.map((x) => x.ip),
    ['192.168.1.20', '10.0.0.8', '93.184.216.34'],
    '应按 RFC1918 优先于公网 IPv4，且剔除虚拟网卡/lo/link-local/CGNAT: ' + JSON.stringify(list),
  );
  for (const item of list) {
    assert.equal(typeof item.iface, 'string');
    assert.equal(typeof item.ip, 'string');
    assert.equal(typeof item.label, 'string');
    assert.ok(item.label.includes(item.ip));
  }
});

test('board-net：支持直接 mock os.networkInterfaces()', () => {
  const orig = os.networkInterfaces;
  os.networkInterfaces = () => ({
    lo: [addr('127.0.0.1', 'IPv4', true)],
    'Wi-Fi': [addr('192.168.1.40')],
    'Tailscale Tunnel': [addr('100.64.0.9')],
  });
  try {
    const list = listLanAddresses();
    assert.equal(list.length, 1);
    assert.equal(list[0].ip, '192.168.1.40');
    assert.equal(list[0].iface, 'Wi-Fi');
  } finally {
    os.networkInterfaces = orig;
  }
});

test('board-net：无可用局域网地址时返回空数组', () => {
  const list = listLanAddresses({
    Loopback: [addr('127.0.0.1', 'IPv4', true)],
    WSL: [addr('172.25.0.1')],
    LinkLocal: [addr('169.254.1.9')],
    IPv6Only: [addr('fe80::2', 'IPv6')],
  });
  assert.deepEqual(list, []);
});

test('SEC-2828-02：过滤 198.18.0.0/15 基准段与 Clash/Meta 等虚拟网卡（含真实 os.networkInterfaces 回归）', () => {
  const filtered = listLanAddresses({
    Ethernet: [addr('198.18.0.1'), addr('198.19.255.254'), addr('192.0.2.1'), addr('198.51.100.2'), addr('203.0.113.9')],
    'Clash Meta': [addr('192.168.1.99')],
    'mihomo-tun': [addr('192.168.1.98')],
    'sing-box tun': [addr('192.168.1.97')],
    'SSTAP 1': [addr('192.168.1.96')],
  });
  assert.deepEqual(filtered, []);

  // 真实宿主机网卡回归：绝不把 Clash/Meta 或 198.18.0.0/15 当成可用 LAN 地址
  const realList = listLanAddresses();
  for (const item of realList) {
    assert.equal(/^198\.1[89]\./.test(item.ip), false, `不应返回 198.18/15 地址: ${JSON.stringify(item)}`);
    assert.equal(/(?:^|[\s_-])meta(?:$|[\s_-])|clash|mihomo|sing-?box|radmin|sstap/i.test(item.iface), false, `不应返回虚拟网卡: ${JSON.stringify(item)}`);
  }
});

test('外审 P1-07：过滤 本地连接*/podman/warp 等虚拟网卡，并按 192.168 > 10 > 172.16 > 公网排序', () => {
  const list = listLanAddresses({
    '本地连接* 10': [addr('192.168.137.1')],
    podman0: [addr('10.88.0.1')],
    WARP: [addr('172.16.0.2')],
    nekobox: [addr('192.168.9.9')],
    flclash: [addr('192.168.9.8')],
    bridge1: [addr('192.168.9.7')],
    MysteryNic: [addr('192.168.1.30')],
    'LAN-172': [addr('172.20.0.5')],
    'LAN-10': [addr('10.0.0.8')],
    WLAN: [addr('192.168.1.20')],
    'LAN-PUB': [addr('93.184.216.34')],
  });
  assert.deepEqual(
    list.map((x) => x.ip),
    ['192.168.1.20', '192.168.1.30', '10.0.0.8', '172.20.0.5', '93.184.216.34'],
    '同网段内物理网卡名字优先，私网段按 192.168 > 10 > 172.16~31 排序: ' + JSON.stringify(list),
  );
});
