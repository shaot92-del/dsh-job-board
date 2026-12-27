/**
 * safe-port.mjs —— WHATWG Fetch「bad port」权威禁用表与安全端口判定。
 *
 * 零 node:* 依赖，供运行态（solo-board / acceptance）与测试基建（test/worker/safe-port.mjs）
 * 共享同一份端口定义，避免 Windows 动态端口落入 undici/浏览器禁用端口导致 fetch 报 bad port。
 */

export const FETCH_BAD_PORTS = Object.freeze([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540,
  548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049,
  3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679,
  6697, 10080,
]);

const BLOCKED_SET = new Set(FETCH_BAD_PORTS);

export function isBlockedPort(port) {
  return !Number.isInteger(port) || port < 1024 || port > 65535 || BLOCKED_SET.has(port);
}
