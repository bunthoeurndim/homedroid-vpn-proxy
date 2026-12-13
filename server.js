// HomeDroid Funnel Proxy — hardened forward proxy (Node >= 18, zero dependencies)
// Designed to sit behind Tailscale Funnel (--tls-terminated-tcp), which
// terminates TLS on the phone and forwards plain TCP to this process.
// Chrome therefore talks to Funnel as an HTTPS proxy; credentials and
// CONNECT targets are encrypted on the wire and only decrypted on-device.
//
// Env:
//   PORT=8899                 listen port
//   BIND=127.0.0.1            listen address (loopback: only Funnel/LAN shell reach it)
//   PROXY_USER=...            required
//   PROXY_PASS=...            required, strong random, never commit
//   LAN_ALLOWLIST=192.168.18.132   exact LAN IPs the proxy may reach (dashboard)
//   LAN_ALLOW_PORTS=8800      ports allowed on those LAN IPs
//   ALLOWED_PORTS=80,443,8000,8080,8443,8888   destination ports for public hosts
//   MAX_CONNECTIONS=200
'use strict';
const http = require('http');
const net = require('net');
const dns = require('dns');
const crypto = require('crypto');

const VERSION = '2.0.1-funnel';
const PORT = parseInt(process.env.PORT || '8899', 10);
const BIND = process.env.BIND || '127.0.0.1';
const USER = process.env.PROXY_USER || '';
const PASS = process.env.PROXY_PASS || '';
if (!USER || !PASS) { console.error('PROXY_USER and PROXY_PASS are required'); process.exit(1); }
if (PASS.length < 16) console.warn('WARNING: PROXY_PASS is short; use 24+ random characters');

const csv = (s) => (s || '').split(',').map((x) => x.trim()).filter(Boolean);
const LAN_ALLOW = csv(process.env.LAN_ALLOWLIST || '192.168.18.132').map((s) => s.toLowerCase());
const LAN_PORTS = new Set(csv(process.env.LAN_ALLOW_PORTS || '8800').map(Number));
const ALLOWED_PORTS = new Set(csv(process.env.ALLOWED_PORTS || '80,443,8000,8080,8443,8888').map(Number));
const MAX_CONNECTIONS = parseInt(process.env.MAX_CONNECTIONS || '200', 10);
const CONNECT_TIMEOUT_MS = 10000;
const IDLE_TIMEOUT_MS = 180000;

// ---------- auth ----------
const EXPECTED = crypto.createHash('sha256')
  .update('Basic ' + Buffer.from(USER + ':' + PASS).toString('base64')).digest();
function isAuthorized(req) {
  const h = req.headers['proxy-authorization'] || req.headers['authorization'] || '';
  const hash = crypto.createHash('sha256').update(String(h)).digest();
  return crypto.timingSafeEqual(hash, EXPECTED);
}
// Behind Funnel every client appears as 127.0.0.1, so per-IP lockout would
// lock out the owner. Use a global progressive delay on auth failures instead.
const authFailures = [];
function authFailureDelay() {
  const now = Date.now();
  while (authFailures.length && now - authFailures[0] > 5 * 60 * 1000) authFailures.shift();
  authFailures.push(now);
  return Math.min(250 * authFailures.length, 3000);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- destination validation (SSRF) ----------
function ipv4ToInt(ip) {
  const p = ip.split('.').map(Number);
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}
function inV4(ip, base, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}
const BLOCKED_V4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
function expandV6(ip) {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return { mappedV4: mapped[1] };
  if (s.includes('.')) { // embedded v4 in last 32 bits
    const lastColon = s.lastIndexOf(':');
    const v4 = s.slice(lastColon + 1);
    if (net.isIP(v4) === 4) {
      const n = ipv4ToInt(v4);
      s = s.slice(0, lastColon + 1) + ((n >>> 16) & 0xffff).toString(16) + ':' + (n & 0xffff).toString(16);
    }
  }
  const [left, right] = s.split('::');
  const l = left ? left.split(':').filter(Boolean) : [];
  const r = right ? right.split(':').filter(Boolean) : [];
  const groups = s.includes('::')
    ? [...l, ...Array(Math.max(0, 8 - l.length - r.length)).fill('0'), ...r]
    : l;
  if (groups.length !== 8) return null;
  return { groups: groups.map((g) => parseInt(g, 16)) };
}
function isBlockedIp(ip) {
  const v = String(ip).toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(v) === 4) return BLOCKED_V4.some(([b, bits]) => inV4(v, b, bits));
  if (net.isIP(v) === 6) {
    const e = expandV6(v);
    if (!e) return true;
    if (e.mappedV4) return isBlockedIp(e.mappedV4);
    const g = e.groups;
    if (g.every((x) => x === 0)) return true;                    // ::
    if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
    if ((g[0] & 0xfe00) === 0xfc00) return true;                 // fc00::/7 unique local
    if ((g[0] & 0xffc0) === 0xfe80) return true;                 // fe80::/10 link local
    if ((g[0] & 0xff00) === 0xff00) return true;                 // ff00::/8 multicast
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 discard
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;         // documentation
    if (g[0] === 0x0064 && g[1] === 0xff9b) return true;         // NAT64 well-known prefix
    if (g[0] === 0x2002) return false;                           // 6to4: public, allow
    return false;
  }
  return true;
}
function isLanAllowed(ip, port) {
  return LAN_ALLOW.includes(String(ip).toLowerCase()) && LAN_PORTS.has(port);
}
// Resolve host, verify EVERY address, return one dialable IP (or null).
// Callers dial the returned IP directly, so DNS cannot rebind between
// check and connect.
function resolveTarget(host, port) {
  return new Promise((resolve) => {
    const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!h || h === 'localhost' || /\.(localhost|local|internal|home\.arpa)$/.test(h)) return resolve(null);
    if (net.isIP(h)) {
      return resolve(!isBlockedIp(h) || isLanAllowed(h, port) ? h : null);
    }
    dns.lookup(h, { all: true, verbatim: true }, (err, addrs) => {
      if (err || !addrs || !addrs.length) return resolve(null);
      for (const a of addrs) {
        if (isBlockedIp(a.address) && !isLanAllowed(a.address, port)) return resolve(null);
      }
      resolve(addrs[0].address);
    });
  });
}
function parseAuthority(authority) {
  if (!authority) return null;
  let host, portStr;
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close < 0) return null;
    host = authority.slice(1, close);
    const rest = authority.slice(close + 1);
    if (rest && !rest.startsWith(':')) return null;
    portStr = rest ? rest.slice(1) : '';
  } else {
    const parts = authority.split(':');
    if (parts.length > 2) return null;
    [host, portStr] = parts;
  }
  if (!host) return null;
  const port = portStr ? Number(portStr) : 443;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}
function portAllowed(host, ip, port) {
  return ALLOWED_PORTS.has(port) || isLanAllowed(ip, port) || isLanAllowed(host, port);
}
function log(event, host, port, result) {
  // Host + port + outcome only. Never credentials, paths, or query strings.
  console.log(`${new Date().toISOString()} ${event} ${host || '-'}:${port || '-'} ${result}`);
}

let activeConnections = 0;
const HOP_HEADERS = ['proxy-authorization', 'proxy-connection', 'connection',
  'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
function stripHop(headers) {
  const out = { ...headers };
  for (const h of HOP_HEADERS) delete out[h];
  return out;
}

const upstreamAgent = new http.Agent({ keepAlive: true, maxSockets: 64, scheduling: 'fifo' });
const server = http.createServer(async (req, res) => {
  // Minimal authenticated health check. No /diag, no PAC, no public info.
  if (req.url === '/health') {
    if (!isAuthorized(req)) {
      await sleep(authFailureDelay());
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Homedroid"', 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, version: VERSION, uptimeSec: Math.floor(process.uptime()) }));
  }
  if (activeConnections >= MAX_CONNECTIONS) { res.writeHead(503); return res.end('Too many connections'); }
  if (!isAuthorized(req)) {
    await sleep(authFailureDelay());
    log('HTTP', '-', '-', '407');
    res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="Homedroid"' });
    return res.end('Proxy Authentication Required');
  }
  let target;
  try { target = new URL(req.url); } catch { res.writeHead(400); return res.end('Bad URL'); }
  if (target.protocol !== 'http:') { res.writeHead(400); return res.end('Only http: here; https uses CONNECT'); }
  const port = target.port ? Number(target.port) : 80;
  const ip = await resolveTarget(target.hostname, port);
  if (!ip || !portAllowed(target.hostname, ip, port)) {
    log('HTTP', target.hostname, port, '403');
    res.writeHead(403); return res.end('Destination blocked');
  }
  activeConnections++;
  let done = false;
  const finish = () => { if (!done) { done = true; activeConnections--; } };
  const headers = stripHop(req.headers);
  delete headers.authorization;
  headers.host = target.host;
  let upstreamReq;
  try {
    upstreamReq = http.request({
      agent: upstreamAgent,
      host: target.hostname, port, path: target.pathname + target.search,
      method: req.method, headers,
      // Dial the exact IP we validated (no DNS rebinding) while keeping the
      // hostname as the request authority/Host.
      lookup: (hostname, options, callback) => {
        if (typeof options === 'function') { callback = options; options = {}; }
        const family = net.isIP(ip);
        if (options && options.all) callback(null, [{ address: ip, family }]);
        else callback(null, ip, family);
      },
    }, (upstreamRes) => {
    log('HTTP', target.hostname, port, String(upstreamRes.statusCode));
    res.writeHead(upstreamRes.statusCode, stripHop(upstreamRes.headers));
    upstreamRes.pipe(res);
    upstreamRes.on('end', finish);
    });
  } catch (e) {
    finish();
    log('HTTP', target.hostname, port, '502 ' + (e.code || 'error'));
    res.writeHead(502); return res.end('Bad Gateway');
  }
  upstreamReq.setTimeout(IDLE_TIMEOUT_MS, () => upstreamReq.destroy(new Error('idle timeout')));
  upstreamReq.on('error', (e) => {
    finish();
    log('HTTP', target.hostname, port, '502 ' + e.code);
    if (!res.headersSent) { res.writeHead(502); res.end('Bad Gateway'); } else res.destroy();
  });
  res.on('close', () => { upstreamReq.destroy(); finish(); });
  req.pipe(upstreamReq);
});

server.on('connect', async (req, socket, head) => {
  socket.setNoDelay(true);
  socket.on('error', () => {});
  if (activeConnections >= MAX_CONNECTIONS) {
    socket.end('HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  if (!isAuthorized(req)) {
    await sleep(authFailureDelay());
    log('CONNECT', req.url, '-', '407');
    socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Homedroid"\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const authority = parseAuthority(req.url || '');
  if (!authority) { socket.end('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n'); return; }
  const { host, port } = authority;
  const ip = await resolveTarget(host, port);
  if (!ip || !portAllowed(host, ip, port)) {
    log('CONNECT', host, port, '403');
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  activeConnections++;
  let established = false;
  let counted = true;
  const release = () => { if (counted) { counted = false; activeConnections--; } };
  const upstream = net.connect({ host: ip, port, readableHighWaterMark: 1024 * 1024 });
  upstream.setNoDelay(true);
  upstream.setTimeout(CONNECT_TIMEOUT_MS);
  upstream.once('timeout', () => upstream.destroy(new Error('connect timeout')));
  upstream.once('connect', () => {
    established = true;
    upstream.setTimeout(IDLE_TIMEOUT_MS);
    socket.setTimeout(IDLE_TIMEOUT_MS);
    log('CONNECT', host, port, '200');
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  upstream.on('timeout', () => { if (established) { socket.destroy(); upstream.destroy(); } });
  socket.on('timeout', () => { socket.destroy(); upstream.destroy(); });
  upstream.on('error', (e) => {
    if (!established) {
      log('CONNECT', host, port, '502 ' + (e.code || 'error'));
      if (!socket.destroyed) socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n');
    } else socket.destroy();
    release();
  });
  upstream.on('close', () => { socket.destroy(); release(); });
  socket.on('close', () => { upstream.destroy(); release(); });
});

server.headersTimeout = 15000;
server.requestTimeout = 0; // CONNECT tunnels are long-lived; idle timeouts govern them
server.listen(PORT, BIND, () => {
  console.log(`homedroid-funnel-proxy ${VERSION} listening on ${BIND}:${PORT}`);
});
