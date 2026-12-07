// Homedroid VPN — background service worker. chrome.proxy + PAC, auth, modes.
const PROXY_HOST = 'vpn.bunthoeurn-dim.site';
const PROXY_PORT = 80;
const PROXY_URL = `HTTP ${PROXY_HOST}:${PROXY_PORT}`;
const DASHBOARD_HOST = '192.168.18.132';
const DEFAULTS = { enabled: false, mode: 'specific', domains: ['homedroid.bunthoeurn-dim.site'], user: 'naomi', pass: '' };

function normalizeDomain(d) {
  d = (d || '').trim().toLowerCase();
  d = d.replace(/^https?:\/\//, '').replace(/^www\./, '');
  d = d.split('/')[0].split('?')[0].split('#')[0];
  d = d.replace(/^\*\./, '').replace(/:\d+$/, '').replace(/\.$/, '');
  return d;
}
function buildPac(mode, domains) {
  let list = (domains || []).map(normalizeDomain).filter(Boolean);
  // IP check must measure the VPN exit, not the direct IP — always proxy it.
  if (!list.includes('api.ipify.org')) list.push('api.ipify.org');
  // Facebook loads its images/video from fbcdn.net, which would otherwise
  // go direct into the company firewall and break the page.
  if (list.includes('facebook.com')) {
    if (!list.includes('fbcdn.net')) list.push('fbcdn.net');
    if (!list.includes('fb.com')) list.push('fb.com');
  }
  const pats = JSON.stringify(list);
  return `function FindProxyForURL(url, host) {
    host = host.toLowerCase();
    if (host === "${DASHBOARD_HOST}") return "${PROXY_URL}";
    if (isPlainHostName(host)) return "DIRECT";
    var list = ${pats};
    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      if (host === d || dnsDomainIs(host, "." + d) || shExpMatch(host, "*." + d)) return "${PROXY_URL}";
    }
    ${mode === 'all' ? `return "${PROXY_URL}";` : 'return "DIRECT";'}
  }`;
}
// v1.0.5 FIX — the real bug: mode was 'pacScript' (camelCase), but Chrome's
// ProxyConfig mode enum is 'pac_script' (snake_case). An invalid enum makes
// chrome.proxy.settings.set() throw "Invalid invocation". A Store extension
// works on this same Chrome 159, so the API itself is fine — our value was
// wrong. Also switched all proxy calls to promise-only form (no callbacks):
// in MV3 / Chrome 146+ a callback + promise mix leaves an uncatchable
// rejection, which is what the Errors page showed.
async function proxyClear() {
  try { await chrome.proxy.settings.clear({ scope: 'regular' }); await chrome.storage.local.set({ lastProxyError: '', proxySetOk: 'cleared' }); }
  catch (e) { const m = e && e.message ? e.message : String(e); console.warn('proxy clear:', m); await chrome.storage.local.set({ lastProxyError: 'clear: ' + m, proxySetOk: 'FAILED' }); }
}
async function proxySet(pacData, mode) {
  try {
    let value;
    if (mode === 'all') {
      // All mode: fixed_servers, no PAC at all — tests whether the PAC script
      // itself is the problem. If this works and PAC doesn't, PAC is broken.
      value = { mode: 'fixed_servers', rules: { singleProxy: { scheme: 'http', host: PROXY_HOST, port: PROXY_PORT }, bypassList: ['<local>'] } };
    } else {
      value = { mode: 'pac_script', pacScript: { data: pacData } };
    }
    await chrome.proxy.settings.set({ scope: 'regular', value });
    // Verify it actually took: read it back.
    const d = await chrome.proxy.settings.get({ incognito: false });
    const m = d && d.value ? d.value.mode : 'none';
    await chrome.storage.local.set({ lastProxyError: '', proxySetOk: 'set, mode=' + m + ', control=' + (d ? d.levelOfControl : '?') });
  } catch (e) { const m = e && e.message ? e.message : String(e); console.warn('proxy set:', m); await chrome.storage.local.set({ lastProxyError: 'set: ' + m, proxySetOk: 'FAILED' }); }
}
async function getControl() {
  try {
    const d = await chrome.proxy.settings.get({ incognito: false });
    return d && d.levelOfControl ? d.levelOfControl : 'unknown';
  } catch (e) { console.warn('proxy get:', e && e.message ? e.message : e); return 'unknown'; }
}
async function applyProxy() {
  try {
    const s = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
    const control = await getControl();
    console.log('proxy levelOfControl:', control);
    if (control === 'not_controllable' || control === 'controlled_by_other_extensions') {
      await chrome.storage.local.set({ proxyBlocked: control });
      return;
    }
    await chrome.storage.local.set({ proxyBlocked: '' });
    if (!s.enabled || !s.pass) {
      await proxyClear();
      return;
    }
    await proxySet(buildPac(s.mode, s.domains), s.mode);
  } catch (e) {
    console.warn('applyProxy failed:', e && e.message ? e.message : e);
  }
}
// Popup can wake the worker and force applyProxy (storage.onChanged alone
// does not reliably wake a terminated service worker).
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'applyProxy') { applyProxy().then(() => sendResponse({ ok: true })); return true; }
  return false;
});
chrome.webRequest.onAuthRequired.addListener(async (details) => {
  if (!details.isProxy) return {};
  const s = await chrome.storage.local.get(DEFAULTS);
  if (!s.pass) return { cancel: true };
  return { authCredentials: { username: s.user || 'naomi', password: s.pass } };
}, { urls: ['<all_urls>'] }, ['asyncBlocking']);
chrome.proxy.onProxyError.addListener((d) => console.warn('proxy error:', d && d.error));
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local') applyProxy(); });
chrome.runtime.onStartup.addListener(() => applyProxy());
chrome.runtime.onInstalled.addListener(() => applyProxy());
applyProxy();
