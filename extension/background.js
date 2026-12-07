// Homedroid VPN 1.1.0 — background service worker. chrome.proxy + PAC, auth, modes.
// Proxy host/port come from storage (popup fields), or from the Endpoint JSON URL
// via Sync Endpoint / toggle ON. Endpoint JSON: {"host":"...","port":12345}
// (a Gist-wrapped relay.json shape is also accepted).
const FALLBACK_HOST = 'vpn.bunthoeurn-dim.site';
const FALLBACK_PORT = 80;
const DASHBOARD_HOST = '192.168.18.132';
const DEFAULTS = { enabled: false, mode: 'specific', domains: ['homedroid.bunthoeurn-dim.site'], user: 'naomi', pass: '', proxyHost: '', proxyPort: 0, endpointUrl: '' };

function normalizeDomain(d) {
  d = (d || '').trim().toLowerCase();
  d = d.replace(/^https?:\/\//, '').replace(/^www\./, '');
  d = d.split('/')[0].split('?')[0].split('#')[0];
  d = d.replace(/^\*\./, '').replace(/:\d+$/, '').replace(/\.$/, '');
  return d;
}
function getProxy(s) {
  const host = (s.proxyHost || '').trim() || FALLBACK_HOST;
  const port = parseInt(s.proxyPort, 10) || FALLBACK_PORT;
  return { host, port };
}
function buildPac(mode, domains, proxy) {
  let list = (domains || []).map(normalizeDomain).filter(Boolean);
  if (!list.includes('api.ipify.org')) list.push('api.ipify.org');
  if (list.includes('facebook.com')) {
    if (!list.includes('fbcdn.net')) list.push('fbcdn.net');
    if (!list.includes('fb.com')) list.push('fb.com');
  }
  const pats = JSON.stringify(list);
  const proxyUrl = `HTTP ${proxy.host}:${proxy.port}`;
  return `function FindProxyForURL(url, host) {
    host = host.toLowerCase();
    if (host === "${DASHBOARD_HOST}") return "${proxyUrl}";
    if (isPlainHostName(host)) return "DIRECT";
    var list = ${pats};
    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      if (host === d || dnsDomainIs(host, "." + d) || shExpMatch(host, "*." + d)) return "${proxyUrl}";
    }
    ${mode === 'all' ? `return "${proxyUrl}";` : 'return "DIRECT";'}
  }`;
}
async function proxyClear() {
  try { await chrome.proxy.settings.clear({ scope: 'regular' }); await chrome.storage.local.set({ lastProxyError: '', proxySetOk: 'cleared' }); }
  catch (e) { const m = e && e.message ? e.message : String(e); await chrome.storage.local.set({ lastProxyError: 'clear: ' + m, proxySetOk: 'FAILED' }); }
}
async function proxySet(pacData, mode, proxy) {
  try {
    let value;
    if (mode === 'all') {
      value = { mode: 'fixed_servers', rules: { singleProxy: { scheme: 'http', host: proxy.host, port: proxy.port }, bypassList: ['<local>'] } };
    } else {
      value = { mode: 'pac_script', pacScript: { data: pacData } };
    }
    await chrome.proxy.settings.set({ scope: 'regular', value });
    const d = await chrome.proxy.settings.get({ incognito: false });
    const m = d && d.value ? d.value.mode : 'none';
    await chrome.storage.local.set({ lastProxyError: '', proxySetOk: `set, mode=${m}, proxy=${proxy.host}:${proxy.port}, control=${d ? d.levelOfControl : '?'}` });
  } catch (e) { const m = e && e.message ? e.message : String(e); await chrome.storage.local.set({ lastProxyError: 'set: ' + m, proxySetOk: 'FAILED' }); }
}
async function getControl() {
  try { const d = await chrome.proxy.settings.get({ incognito: false }); return d && d.levelOfControl ? d.levelOfControl : 'unknown'; }
  catch (e) { return 'unknown'; }
}
function parseEndpointJson(j) {
  if (!j || typeof j !== 'object') return null;
  if (j.host && j.port) return { host: String(j.host), port: parseInt(j.port, 10) };
  // Gist API / raw gist shape: { files: { 'relay.json': { content: '{...}' } } }
  const files = j.files || {};
  for (const k of Object.keys(files)) {
    const c = files[k] && files[k].content;
    if (typeof c === 'string') { try { const p = JSON.parse(c); if (p.host && p.port) return { host: String(p.host), port: parseInt(p.port, 10) }; } catch {} }
    if (files[k] && files[k].host && files[k].port) return { host: String(files[k].host), port: parseInt(files[k].port, 10) };
  }
  return null;
}
async function fetchEndpoint() {
  const s = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
  const url = (s.endpointUrl || '').trim();
  if (!url) return { ok: false, error: 'No Endpoint URL set' };
  try {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const p = parseEndpointJson(j);
    if (!p || !p.host || !p.port) throw new Error('Endpoint JSON has no host/port');
    await chrome.storage.local.set({ proxyHost: p.host, proxyPort: p.port, lastEndpointSync: new Date().toISOString(), lastEndpointError: '' });
    return { ok: true, host: p.host, port: p.port };
  } catch (e) {
    const m = e && e.message ? e.message : String(e);
    await chrome.storage.local.set({ lastEndpointError: m });
    return { ok: false, error: m };
  }
}
async function applyProxy(opts) {
  try {
    const s = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
    // Auto-fetch endpoint on toggle ON / Sync / alarm, before applying.
    if (opts && opts.sync && s.enabled && (s.endpointUrl || '').trim()) await fetchEndpoint();
    const fresh = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
    const control = await getControl();
    if (control === 'not_controllable' || control === 'controlled_by_other_extensions') {
      await chrome.storage.local.set({ proxyBlocked: control });
      return;
    }
    await chrome.storage.local.set({ proxyBlocked: '' });
    if (!fresh.enabled || !fresh.pass) { await proxyClear(); return; }
    const proxy = getProxy(fresh);
    await proxySet(buildPac(fresh.mode, fresh.domains, proxy), fresh.mode, proxy);
  } catch (e) { console.warn('applyProxy failed:', e && e.message ? e.message : e); }
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'applyProxy') { applyProxy({ sync: !!msg.sync }).then(() => sendResponse({ ok: true })); return true; }
  if (msg && msg.type === 'fetchEndpoint') { fetchEndpoint().then((r) => applyProxy().then(() => sendResponse(r))); return true; }
  return false;
});
chrome.webRequest.onAuthRequired.addListener(async (details) => {
  if (!details.isProxy) return {};
  const s = await chrome.storage.local.get(DEFAULTS);
  if (!s.pass) return { cancel: true };
  return { authCredentials: { username: s.user || 'naomi', password: s.pass } };
}, { urls: ['<all_urls>'] }, ['asyncBlocking']);
chrome.proxy.onProxyError.addListener((d) => console.warn('proxy error:', d && d.error));
// Re-apply only when a CONFIG key changes. Status keys (proxySetOk,
// lastProxyError, proxyBlocked, lastEndpointError, lastEndpointSync) are
// written by applyProxy itself — reacting to them would loop. Proxy host/port
// changes are applied explicitly by Save / Sync Endpoint, so they are not
// listed here either.
const CONFIG_KEYS = ['enabled', 'mode', 'domains', 'user', 'pass', 'endpointUrl'];
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && Object.keys(c).some((k) => CONFIG_KEYS.includes(k))) applyProxy();
});
// Keep the proxy applied if the service worker was terminated and restarted.
if (chrome.alarms) {
  chrome.alarms.create('keepProxy', { periodInMinutes: 5 });
  chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'keepProxy') applyProxy({ sync: true }); });
}
chrome.runtime.onStartup.addListener(() => applyProxy({ sync: true }));
chrome.runtime.onInstalled.addListener(() => applyProxy());
applyProxy();
