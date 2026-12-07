// Homedroid VPN proxy — Node, zero deps. HTTP + CONNECT, Basic Auth.
// Allows: public internet + only 192.168.18.132 (Homedroid dashboard host) on LAN.
// Blocks all other private ranges to prevent SSRF if credentials leak.
const http = require('http');
const net = require('net');
const dgram = require('dgram');
const { URL } = require('url');
const os = require('os');

const PORT = parseInt(process.env.PORT || '8899', 10);
const USER = process.env.PROXY_USER || 'naomi';
const PASS = process.env.PROXY_PASS || '';
if (!PASS) { console.error('PROXY_PASS required'); process.exit(1); }

function isPrivateIp(ip) {
  if (!ip) return false;
  if (ip === '192.168.18.132') return false; // allowed LAN host
  return ip.startsWith('10.') || ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(ip) ||
    ip.startsWith('127.') || ip === '::1' || ip.startsWith('fc') || ip.startsWith('fd');
}
function checkAuth(req, res) {
  const h = req.headers['proxy-authorization'] || req.headers['authorization'] || '';
  const expected = 'Basic ' + Buffer.from(USER + ':' + PASS).toString('base64');
  if (h !== expected) {
    res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="Homedroid VPN"', 'Content-Type': 'text/plain' });
    res.end('Proxy auth required');
    return false;
  }
  return true;
}
function lanReachable() {
  return new Promise((resolve) => {
    const s = net.connect({ host: '192.168.18.132', port: 8800, timeout: 2000 });
    s.on('connect', () => { s.end(); resolve(true); });
    s.on('error', () => resolve(false));
    s.on('timeout', () => { s.destroy(); resolve(false); });
  });
}
const connectLog = []; // last 20 CONNECT attempts, for diagnosing tunnel vs auth vs upstream
function logConnect(entry) { connectLog.unshift({ ...entry, at: new Date().toISOString() }); if (connectLog.length > 20) connectLog.pop(); }
const server = http.createServer(async (req, res) => {
  if (req.url === '/health' || req.url === '/__health') {
    const ifs = os.networkInterfaces();
    const ips = Object.values(ifs).flat().filter(Boolean).map(i => i.address);
    const onWifi = ips.some(a => a.startsWith('192.168.'));
    const lan = await lanReachable();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'homedroid-vpn-proxy', onWifi, lanReachable: lan, localIps: ips, uptimeSec: Math.floor(process.uptime()) }));
    return;
  }
  if (req.url === '/diag' || req.url === '/__diag') {
    // Diagnostic: phone's public IP + whether the phone itself can TCP-connect
    // to the sites the browser proxy needs. No auth (read-only diagnostics).
    const testConnect = (host, port) => new Promise((resolve) => {
      const s = net.connect({ host, port, timeout: 5000 });
      const t0 = Date.now();
      s.on('connect', () => { s.end(); resolve({ host, port, ok: true, ms: Date.now() - t0 }); });
      s.on('error', (e) => resolve({ host, port, ok: false, error: e.message }));
      s.on('timeout', () => { s.destroy(); resolve({ host, port, ok: false, error: 'timeout' }); });
    });
    const publicIp = await new Promise((resolve) => {
      const r = http.get('http://api.ipify.org/', (res) => {
        let d = ''; res.on('data', (c) => d += c); res.on('end', () => resolve(d.trim()));
      });
      r.on('error', (e) => resolve('error: ' + e.message));
      r.setTimeout(5000, () => { r.destroy(); resolve('timeout'); });
    });
    const tests = await Promise.all([
      testConnect('www.facebook.com', 443),
      testConnect('www.whatismyip.com', 443),
      testConnect('example.com', 443),
      testConnect('serveo.net', 22),
      testConnect('bore.pub', 7835),
    ]);
    // UPnP test: does the home router answer SSDP as an Internet Gateway Device?
    // If yes, the proxy can open port 8899 itself (no router login needed).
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
    res.end(JSON.stringify({ ok: true, service: 'homedroid-vpn-proxy', publicIp, tests, upnp, connectLog, uptimeSec: Math.floor(process.uptime()) }));
    return;
  }
  if (req.url === '/proxy.pac' || req.url.startsWith('/proxy.pac?')) {
    // No auth: Windows/Chrome fetches the PAC file directly, without proxy auth.
    // Use in Windows Settings > Network > Proxy > Use setup script, or Chrome
    // Settings > System > Open proxy settings, with PAC URL
    // https://vpn.bunthoeurn-dim.site/proxy.pac
    // ?all=1 proxies everything; default proxies only the listed domains + dashboard.
    const all = req.url.includes('all=1');
    const list = ["homedroid.bunthoeurn-dim.site", "facebook.com", "fbcdn.net", "fb.com", "whatismyip.com", "api.ipify.org"];
    const pac = `function FindProxyForURL(url, host) {\n  host = host.toLowerCase();\n  if (host === "192.168.18.132") return "HTTP vpn.bunthoeurn-dim.site:80";\n  if (isPlainHostName(host)) return "DIRECT";\n  var list = ${JSON.stringify(list)};\n  for (var i = 0; i < list.length; i++) {\n    var d = list[i];\n    if (host === d || dnsDomainIs(host, "." + d) || shExpMatch(host, "*." + d)) return "HTTP vpn.bunthoeurn-dim.site:80";\n  }\n  ${all ? 'return "HTTP vpn.bunthoeurn-dim.site:80";' : 'return "DIRECT";'}\n}`;
    res.writeHead(200, { 'Content-Type': 'application/x-ns-proxy-autoconfig' });
    res.end(pac);
    return;
  }
  if (!checkAuth(req, res)) return;
  let target;
  try { target = new URL(req.url); } catch { res.writeHead(400); res.end('Bad URL'); return; }
  if (target.protocol !== 'http:') { res.writeHead(400); res.end('Only http: via this path (https uses CONNECT)'); return; }
  if (isPrivateIp(target.hostname) && target.hostname !== '192.168.18.132') { res.writeHead(403); res.end('Private host blocked'); return; }
  const headers = { ...req.headers };
  delete headers['proxy-authorization']; delete headers['authorization'];
  headers.host = target.host;
  const p = http.request({ host: target.hostname, port: target.port || 80, path: target.pathname + target.search, method: req.method, headers }, (pr) => {
    res.writeHead(pr.statusCode, pr.headers); pr.pipe(res);
  });
  p.on('error', (e) => { res.writeHead(502); res.end('Upstream error: ' + e.message); });
  req.pipe(p);
});
server.on('connect', (req, socket, head) => {
  const [host, portStr] = (req.url || '').split(':');
  const port = parseInt(portStr || '443', 10);
  // Auth for CONNECT: header is proxy-authorization
  const h = req.headers['proxy-authorization'] || '';
  const expected = 'Basic ' + Buffer.from(USER + ':' + PASS).toString('base64');
  if (h !== expected) { logConnect({ host, port, result: '407 auth missing/wrong', hadAuth: !!h }); socket.write('HTTP/1.1 407 Proxy Auth Required\r\nProxy-Authenticate: Basic realm="Homedroid VPN"\r\n\r\n'); socket.end(); return; }
  if (isPrivateIp(host)) { logConnect({ host, port, result: '403 private blocked' }); socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.end(); return; }
  const upstream = net.connect({ host, port }, () => {
    logConnect({ host, port, result: '200 established' });
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) upstream.write(head);
    socket.pipe(upstream); upstream.pipe(socket);
  });
  upstream.on('error', (e) => { logConnect({ host, port, result: '502 upstream error: ' + e.message }); socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n'); socket.end(); });
  socket.on('error', () => upstream.destroy());
});
server.listen(PORT, '0.0.0.0', () => console.log(`homedroid-vpn-proxy listening on ${PORT}`));
