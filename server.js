// Homedroid VPN proxy v1.2.1 — Node, zero deps. HTTP + CONNECT, Basic Auth + Bore tunnel.
// Home-LAN hardened: auth is checked BEFORE any upstream or LAN socket is
// opened, on both CONNECT and plain HTTP proxy requests. Destinations are
// resolved first and every resolved address is checked: public internet is
// allowed, private/loopback/link-local addresses are blocked unless the exact
// IP is on the LAN allowlist (default 192.168.18.132, the Homedroid dashboard).
// /health, /diag and /proxy.pac stay unauthenticated (diagnostics + PAC fetch
// cannot do proxy auth); /diag only ever probes its own hardcoded hosts.
// Env: PORT=8899 PROXY_USER=naomi PROXY_PASS=<secret>
//   LAN_ALLOWLIST=192.168.18.132,192.168.18.100
//   PROXY_PUBLIC_HOST=vpn.bunthoeurn-dim.site:80  (fallback host if bore not active)
//   BORE_SERVER=bore.pub  BORE_SECRET=<optional>
//   GITHUB_GIST_ID=<optional>  GITHUB_TOKEN=<optional>
const http = require('http');
const net = require('net');
const dgram = require('dgram');
const dns = require('dns');
const crypto = require('crypto');
const { URL } = require('url');
const os = require('os');
const { startBoreSupervisor, boreState } = require('./scripts/bore-supervisor');

const VERSION = '1.2.1';
const PORT = parseInt(process.env.PORT || '8899', 10);
const USER = process.env.PROXY_USER || 'naomi';
const PASS = process.env.PROXY_PASS || '';
if (!PASS) { console.error('PROXY_PASS required'); process.exit(1); }
const PROXY_PUBLIC_HOST = process.env.PROXY_PUBLIC_HOST || 'vpn.bunthoeurn-dim.site:80';

function getActiveProxyHost() {
  if (boreState && boreState.running && boreState.host && boreState.port) {
    return `${boreState.host}:${boreState.port}`;
  }
  return PROXY_PUBLIC_HOST;
}

// --- LAN allowlist (configurable, exact-IP match only) ---
const LAN_ALLOW = (process.env.LAN_ALLOWLIST || process.env.LAN_ALLOW || '192.168.18.132')
  .split(',').map((s) => s.trim()).filter(Boolean);
const LAN_HOST = LAN_ALLOW[0] || '192.168.18.132'; // dashboard host for /health + PAC

// --- Auth (shared by CONNECT and plain HTTP) ---
// Constant-time compare via sha256 so neither the password nor its length
// leaks through timing, and so a wrong-length token is not a fast reject.
const EXPECTED_HASH = crypto.createHash('sha256')
  .update('Basic ' + Buffer.from(USER + ':' + PASS).toString('base64')).digest();
function isAuthorized(req) {
  const h = req.headers['proxy-authorization'] || req.headers['authorization'] || '';
  const hash = crypto.createHash('sha256').update(String(h)).digest();
  return hash.length === EXPECTED_HASH.length && crypto.timingSafeEqual(hash, EXPECTED_HASH);
}
function send407(res) {
  res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="Homedroid"', 'Content-Type': 'text/plain' });
  res.end('Proxy Authentication Required');
}
function send407Socket(socket) {
  socket.write('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Homedroid"\r\nContent-Length: 0\r\n\r\n');
  socket.end();
}

// --- Destination checks ---
// True for any private / loopback / link-local / unspecified address.
// Covers IPv4, IPv6, and the numeric/hex forms Node's resolver normalises to.
function isPrivateIp(ip) {
  if (!ip) return true;
  const v = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (v === 'localhost') return true;
  if (net.isIP(v) === 4) {
    const [a, b] = v.split('.').map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      a === 127 || (a === 169 && b === 254) || a === 0;
  }
  if (net.isIP(v) === 6) {
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') ||
      v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb');
  }
  return true; // not a literal IP: resolve it below, never trust the string
}
function isAllowedAddress(ip) {
  return LAN_ALLOW.includes(ip.toLowerCase().replace(/^\[|\]$/g, ''));
}
// Resolve a host and return a usable address, or null when blocked/unresolvable.
// Every resolved address is checked: one private non-allowlisted address
// blocks the whole host (kills DNS-rebinding). Returns the first address.
function resolveTarget(host) {
  return new Promise((resolve) => {
    if (net.isIP(host)) {
      resolve(isPrivateIp(host) && !isAllowedAddress(host) ? null : host);
      return;
    }
    if (!host || host.toLowerCase() === 'localhost' || host.toLowerCase().endsWith('.localhost')) {
      resolve(null);
      return;
    }
    dns.lookup(host, { all: true }, (err, addrs) => {
      if (err || !addrs || !addrs.length) { resolve(null); return; }
      for (const a of addrs) {
        if (isPrivateIp(a.address) && !isAllowedAddress(a.address)) { resolve(null); return; }
      }
      resolve(addrs[0].address);
    });
  });
}
// "example.com:443" / "[::1]:443" / "example.com" -> { host, port } or null.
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
  const port = portStr ? parseInt(portStr, 10) : 443;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || String(port) !== String(parseInt(portStr || '443', 10))) return null;
  return { host, port };
}

function lanReachable() {
  return new Promise((resolve) => {
    const s = net.connect({ host: LAN_HOST, port: 8800, timeout: 2000 });
    s.on('connect', () => { s.end(); resolve(true); });
    s.on('error', () => resolve(false));
    s.on('timeout', () => { s.destroy(); resolve(false); });
  });
}
const connectLog = []; // last 20 CONNECT attempts, for diagnosing auth vs upstream
function logConnect(entry) { connectLog.unshift({ ...entry, at: new Date().toISOString() }); if (connectLog.length > 20) connectLog.pop(); }

const server = http.createServer(async (req, res) => {
  if (req.url === '/health' || req.url === '/__health') {
    const ifs = os.networkInterfaces();
    const ips = Object.values(ifs).flat().filter(Boolean).map((i) => i.address);
    const onWifi = ips.some((a) => a.startsWith('192.168.'));
    const lan = await lanReachable(); // only ever connects to the allowlisted host
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      service: 'homedroid-vpn-proxy',
      version: VERSION,
      onWifi,
      lanReachable: lan,
      lanAllowlist: LAN_ALLOW,
      localIps: ips,
      activeProxyHost: getActiveProxyHost(),
      bore: boreState,
      uptimeSec: Math.floor(process.uptime())
    }));
    return;
  }
  if (req.url === '/diag' || req.url === '/__diag') {
    // Diagnostic: phone's public IP + whether the phone itself can TCP-connect
    // to the sites the browser proxy needs. No auth (read-only diagnostics,
    // hardcoded hosts only — a caller cannot make it probe an arbitrary host).
    const testConnect = (host, port) => new Promise((resolve) => {
      const s = net.connect({ host, port, timeout: 5000 });
      const t0 = Date.now();
      s.on('connect', () => { s.end(); resolve({ host, port, ok: true, ms: Date.now() - t0 }); });
      s.on('error', (e) => resolve({ host, port, ok: false, error: e.message }));
      s.on('timeout', () => { s.destroy(); resolve({ host, port, ok: false, error: 'timeout' }); });
    });
    const publicIp = await new Promise((resolve) => {
      const r = http.get('http://api.ipify.org/', (resp) => {
        let d = ''; resp.on('data', (c) => d += c); resp.on('end', () => resolve(d.trim()));
      });
      r.on('error', (e) => resolve('error: ' + e.message));
      r.setTimeout(5000, () => { r.destroy(); resolve('timeout'); });
    });
    const tests = await Promise.all([
      testConnect('www.facebook.com', 443),
      testConnect('www.whatismyip.com', 443),
      testConnect('example.com', 443),
    ]);
    // UPnP test: does the home router answer SSDP as an Internet Gateway Device?
    const upnp = await new Promise((resolve) => {
      const found = [];
      let sock;
      try { sock = dgram.createSocket('udp4'); } catch (e) { resolve({ ok: false, error: e.message }); return; }
      sock.on('message', (msg, rinfo) => {
        const s = msg.toString();
        if (/upnp:rootdevice/i.test(s) || /InternetGatewayDevice/i.test(s) || /WANIPConnection/i.test(s)) {
          const loc = (s.match(/LOCATION:\s*(.+)/i) || [])[1];
          found.push({ from: rinfo.address + ':' + rinfo.port, location: (loc || '').trim() });
        }
      });
      sock.on('error', () => { try { sock.close(); } catch {} resolve({ ok: false, error: 'socket error', found }); });
      try {
        sock.bind(() => {
          const msearch = 'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ns=01"\r\nMX: 3\r\nST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n\r\n';
          sock.send(msearch, 1900, '239.255.255.250');
          setTimeout(() => { try { sock.close(); } catch {} resolve({ ok: found.length > 0, found }); }, 4000);
        });
      } catch (e) { resolve({ ok: false, error: e.message }); }
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      service: 'homedroid-vpn-proxy',
      version: VERSION,
      publicIp,
      activeProxyHost: getActiveProxyHost(),
      bore: boreState,
      tests,
      upnp,
      connectLog,
      uptimeSec: Math.floor(process.uptime())
    }));
    return;
  }
  if (req.url === '/proxy.pac' || req.url.startsWith('/proxy.pac?')) {
    // No auth: Chrome fetches the PAC file directly, without proxy auth.
    // ?all=1 proxies everything; default proxies only the listed domains + dashboard.
    const all = req.url.includes('all=1');
    const proxyTarget = getActiveProxyHost();
    const list = ['homedroid.bunthoeurn-dim.site', 'facebook.com', 'fbcdn.net', 'fb.com', 'whatismyip.com', 'api.ipify.org'];
    const pac = `function FindProxyForURL(url, host) {\n  host = host.toLowerCase();\n  if (host === "${LAN_HOST}") return "PROXY ${proxyTarget}";\n  if (isPlainHostName(host)) return "DIRECT";\n  var list = ${JSON.stringify(list)};\n  for (var i = 0; i < list.length; i++) {\n    var d = list[i];\n    if (host === d || dnsDomainIs(host, "." + d) || shExpMatch(host, "*." + d)) return "PROXY ${proxyTarget}";\n  }\n  ${all ? `return "PROXY ${proxyTarget}";` : 'return "DIRECT";'}\n}`;
    res.writeHead(200, { 'Content-Type': 'application/x-ns-proxy-autoconfig' });
    res.end(pac);
    return;
  }
  // --- Plain HTTP proxy: auth FIRST, before parsing or any socket. ---
  if (!isAuthorized(req)) { send407(res); return; }
  let target;
  try { target = new URL(req.url); } catch { res.writeHead(400); res.end('Bad URL'); return; }
  if (target.protocol !== 'http:') { res.writeHead(400); res.end('Only http: via this path (https uses CONNECT)'); return; }
  const ip = await resolveTarget(target.hostname);
  if (!ip) { res.writeHead(403); res.end('Destination blocked'); return; }
  const headers = { ...req.headers };
  delete headers['proxy-authorization']; delete headers['authorization'];
  headers.host = target.host;
  let p;
  try {
    p = http.request({ host: target.hostname, port: target.port || 80, path: target.pathname + target.search, method: req.method, headers }, (pr) => {
      res.writeHead(pr.statusCode, pr.headers); pr.pipe(res);
    });
  } catch (e) { res.writeHead(502); res.end('Upstream error: ' + e.message); return; }
  p.on('error', (e) => { if (!res.headersSent) { res.writeHead(502); res.end('Upstream error: ' + e.message); } });
  req.pipe(p);
});

server.on('connect', async (req, socket, head) => {
  // --- CONNECT: auth FIRST, before parsing or any socket. ---
  if (!isAuthorized(req)) {
    logConnect({ host: req.url || '', port: null, result: '407 auth missing/wrong' });
    send407Socket(socket);
    return;
  }
  const auth = parseAuthority(req.url || '');
  if (!auth) {
    logConnect({ host: req.url || '', port: null, result: '400 bad authority' });
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n'); socket.end();
    return;
  }
  const { host, port } = auth;
  const ip = await resolveTarget(host);
  if (!ip) {
    logConnect({ host, port, result: '403 destination blocked' });
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.end();
    return;
  }
  const upstream = net.connect({ host: ip, port }, () => {
    logConnect({ host, port, result: '200 established' });
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) upstream.write(head);
    socket.pipe(upstream); upstream.pipe(socket);
  });
  upstream.on('error', (e) => {
    logConnect({ host, port, result: '502 upstream error: ' + e.message });
    socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n'); socket.end();
  });
  socket.on('error', () => upstream.destroy());
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`homedroid-vpn-proxy ${VERSION} listening on ${PORT}`);
  startBoreSupervisor(PORT);
});
