// Windows 的动态 TCP 端口范围可以低到 1024–15000（`netsh int ipv4 show dynamicport tcp`），
// 所以 `listen(0)` 偶尔会拿到 Fetch 规范里「blocked port」（6000、6566、6665–6669、6697、10080）。
// 一旦拿到，undici 的 fetch 会直接抛 `Error: bad port`，看起来像被测逻辑坏了，其实是端口选择问题。
// 测试里统一用 listenSafe / freeSafePort，避免这类假红。
import net from 'node:net';

const BLOCKED = new Set([6000, 6566, 6697, 10080]);

export function isBlockedPort(port) {
  return port < 1024 || (port >= 6665 && port <= 6669) || BLOCKED.has(port);
}

// 给已创建但未监听的 server 绑定 127.0.0.1:0；若落在 blocked port 就关掉重绑。
export async function listenSafe(server, attempts = 12) {
  for (let i = 0; i < attempts; i++) {
    await new Promise((resolve, reject) => {
      const onError = (e) => { server.removeListener('error', onError); reject(e); };
      server.once('error', onError);
      server.listen(0, '127.0.0.1', () => { server.removeListener('error', onError); resolve(); });
    });
    const { port } = server.address();
    if (!isBlockedPort(port)) return port;
    await new Promise((r) => server.close(r));
  }
  throw new Error(`listenSafe: ${attempts} 次都没拿到非 blocked 端口`);
}

// 只要一个空闲可用端口（给需要起独立进程/单独 listen 的用例）。
export async function freeSafePort(attempts = 12) {
  for (let i = 0; i < attempts; i++) {
    const srv = net.createServer();
    const port = await new Promise((resolve, reject) => {
      const onError = (e) => { srv.removeListener('error', onError); reject(e); };
      srv.once('error', onError);
      srv.listen(0, '127.0.0.1', () => { srv.removeListener('error', onError); resolve(srv.address().port); });
    });
    await new Promise((r) => srv.close(r));
    if (!isBlockedPort(port)) return port;
  }
  throw new Error(`freeSafePort: ${attempts} 次都没拿到非 blocked 端口`);
}
