// Homedroid VPN 2.0.1 — HTTPS proxy via Tailscale Funnel.
// Chrome speaks TLS to the Funnel hostname; Funnel terminates TLS on the
// Pixel and forwards to the local Node proxy. No client app required.
const DEFAULTS = {
  enabled: false,
  mode: 'all',               // 'all' | 'specific'
  domains: ['facebook.com'],
  user: '',
  pass: '',
  proxyHost: '',             // e.g. homedroid.tailnet-name.ts.net
  proxyPort: 8443,
};
const CONFIG_KEYS = ['enabled', 'mode', 'domains', 'user', 'pass', 'proxyHost', 'proxyPort'];

function normalizeDomain(d) {
  return (d || '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/^www\./, '')
    .split('/')[0].split('?')[0].split('#')[0]
    .replace(/^\*\./, '').replace(/:\d+$/, '').replace(/\.$/, '');
}
function buildPac(domains, host, port) {
  const list = [...new Set((domains || []).map(normalizeDomain).filter(Boolean))];
  if (!list.includes('api.ipify.org')) list.push('api.ipify.org');
  return `function FindProxyForURL(url, host) {
    host = host.toLowerCase();
    if (isPlainHostName(host)) return "DIRECT";
    var list = ${JSON.stringify(list)};
    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      if (host === d || dnsDomainIs(host, "." + d)) return "HTTPS ${host}:${port}";
    }
    return "DIRECT";
  }`;
}
async function setWebRtcPolicy(enabled) {
  // Prevent WebRTC UDP from bypassing the proxy and leaking the real IP.
  try {
    if (enabled) {
      await chrome.privacy.network.webRTCIPHandlingPolicy.set({ value: 'disable_non_proxied_udp' });
    } else {
      await chrome.privacy.network.webRTCIPHandlingPolicy.clear({});
    }
  } catch (e) { console.warn('WebRTC policy:', e && e.message); }
}
async function applyProxy() {
  const s = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
  const host = (s.proxyHost || '').trim();
  const port = parseInt(s.proxyPort, 10) || 8443;
  try {
    if (!s.enabled || !host || !s.pass) {
      await chrome.proxy.settings.clear({ scope: 'regular' });
      await setWebRtcPolicy(false);
      await chrome.storage.local.set({ status: s.enabled ? 'ON but missing host/password — proxy cleared' : 'OFF — direct' });
      return;
    }
    const value = s.mode === 'all'
      ? { mode: 'fixed_servers', rules: { singleProxy: { scheme: 'https', host, port }, bypassList: ['<local>'] } }
      : { mode: 'pac_script', pacScript: { data: buildPac(s.domains, host, port), mandatory: true } };
    await chrome.proxy.settings.set({ scope: 'regular', value });
    await setWebRtcPolicy(true);
    const current = await chrome.proxy.settings.get({ incognito: false });
    await chrome.storage.local.set({
      status: `ON — ${s.mode === 'all' ? 'all traffic' : 'specific domains'} via https://${host}:${port} (control: ${current.levelOfControl})`,
    });
  } catch (e) {
    await chrome.storage.local.set({ status: 'ERROR: ' + (e && e.message ? e.message : String(e)) });
  }
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'applyProxy') { applyProxy().then(() => sendResponse({ ok: true })); return true; }
  return false;
});
// NOTE: Chrome does not support returning a Promise from this listener;
// with 'asyncBlocking' the response must go through the callback argument.
chrome.webRequest.onAuthRequired.addListener((details, callback) => {
  if (!details.isProxy) { callback({}); return; }
  chrome.storage.local.get(DEFAULTS).then((stored) => {
    const s = { ...DEFAULTS, ...stored };
    // Only answer challenges from our own proxy host — never hand the
    // password to some other proxy that happens to ask.
    const challenger = (details.challenger && details.challenger.host || '').toLowerCase();
    if (!s.pass || challenger !== (s.proxyHost || '').trim().toLowerCase()) {
      callback({ cancel: true });
      return;
    }
    callback({ authCredentials: { username: s.user, password: s.pass } });
  }).catch(() => callback({ cancel: true }));
}, { urls: ['<all_urls>'] }, ['asyncBlocking']);
chrome.proxy.onProxyError.addListener((d) => console.warn('proxy error:', d && d.error));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && Object.keys(changes).some((k) => CONFIG_KEYS.includes(k))) applyProxy();
});
if (chrome.alarms) {
  chrome.alarms.create('keepProxy', { periodInMinutes: 5 });
  chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'keepProxy') applyProxy(); });
}
chrome.runtime.onStartup.addListener(applyProxy);
chrome.runtime.onInstalled.addListener(applyProxy);
applyProxy();
