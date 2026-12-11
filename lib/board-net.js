import os from 'node:os';

const VIRTUAL_IFACE_RE = /(?:loopback|vmware|vmnet|hyper-v|vethernet|wsl|virtualbox|vbox|tailscale|zerotier|docker|br-|veth|virbr|tun|tap|utun|wg\d*|hamachi|teredo|isatap|(?:^|[\s_-])meta(?:$|[\s_-])|clash|mihomo|sing-?box|wintun|sstap|radmin|wi-?fi[\s_-]*direct|openvpn|nordlynx|shadowsocks|v2ray|npcap)/i;

function isRfc1918(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isFilteredIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 127) return true; // 0.0.0.0/8, loopback 127.0.0.0/8
  if (a === 169 && b === 254) return true; // link-local 169.254.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale 100.64.0.0/10
  if (a === 198 && (b === 18 || b === 19)) return true; // RFC 2544 benchmark / Clash Meta Fake-IP
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments 192.0.0.0/24
  if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return true; // RFC 5737 TEST-NET
  if (a >= 224) return true; // multicast / reserved
  return false;
}

/**
 * 枚举主机可用的局域网 IPv4 地址（RFC1918 优先，其次公网 IPv4）。
 * 过滤 loopback、非 IPv4、链路本地、CGNAT/Tailscale 与常见虚拟网卡。
 * @param {Record<string, Array<{address:string, family:string|number, internal?:boolean}>>} [ifaces]
 * @returns {Array<{iface: string, ip: string, label: string}>}
 */
export function listLanAddresses(ifaces = os.networkInterfaces()) {
  if (!ifaces || typeof ifaces !== 'object') return [];
  const rfc1918 = [];
  const pub = [];
  const seen = new Set();

  for (const [iface, entries] of Object.entries(ifaces)) {
    if (!Array.isArray(entries)) continue;
    if (VIRTUAL_IFACE_RE.test(iface)) continue;
    for (const entry of entries) {
      if (!entry || entry.internal) continue;
      const fam = entry.family;
      if (fam !== 'IPv4' && fam !== 4) continue;
      const ip = String(entry.address || '').trim();
      if (!ip || seen.has(ip) || isFilteredIpv4(ip)) continue;
      seen.add(ip);
      const item = {
        iface,
        ip,
        label: `${iface} (${ip})`,
      };
      if (isRfc1918(ip)) rfc1918.push(item);
      else pub.push(item);
    }
  }

  return [...rfc1918, ...pub];
}
