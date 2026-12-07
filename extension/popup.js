const D = { enabled: false, mode: 'specific', domains: ['homedroid.bunthoeurn-dim.site'], user: 'naomi', pass: '', proxyHost: '', proxyPort: 0, endpointUrl: '' };
function healthUrl(s) {
  const host = (s.proxyHost || '').trim() || 'vpn.bunthoeurn-dim.site';
  const port = parseInt(s.proxyPort, 10) || 80;
  // Cloudflare tunnel is https; a direct host:port is plain http.
  return host.endsWith('bunthoeurn-dim.site') ? `https://${host}/health` : `http://${host}:${port}/health`;
}
async function load() {
  const s = { ...D, ...(await chrome.storage.local.get(null)) };
  document.getElementById('toggle').textContent = s.enabled ? 'Turn OFF' : 'Turn ON';
  document.getElementById('toggle').className = s.enabled ? 'on' : 'off';
  document.querySelector(`input[name=mode][value=${s.mode}]`).checked = true;
  document.getElementById('domains').value = (s.domains || []).join('\n');
  document.getElementById('pass').value = s.pass || '';
  document.getElementById('proxyHost').value = s.proxyHost || '';
  document.getElementById('proxyPort').value = s.proxyPort || '';
  document.getElementById('endpointUrl').value = s.endpointUrl || '';
  const proxyAddr = (s.proxyHost || 'vpn.bunthoeurn-dim.site') + ':' + (s.proxyPort || 80);
  document.getElementById('status').textContent = s.enabled ? `ON — ${s.mode === 'all' ? 'all traffic' : 'specific domains'} via ${proxyAddr}` : 'OFF — direct';
  if (s.lastEndpointSync) document.getElementById('status').textContent += ` | Endpoint synced ${s.lastEndpointSync.slice(0, 19).replace('T', ' ')}`;
  if (s.lastEndpointError) document.getElementById('status').textContent += ` | Endpoint error: ${s.lastEndpointError}`;
  if (s.proxyBlocked) document.getElementById('status').textContent += ` | Chrome blocked proxy control: ${s.proxyBlocked}`;
  if (s.proxySetOk) document.getElementById('status').textContent += ` | Proxy: ${s.proxySetOk}`;
  if (s.lastProxyError) document.getElementById('status').textContent += ` | ERROR: ${s.lastProxyError}`;
  try {
    const cur = await chrome.proxy.settings.get({ incognito: false });
    document.getElementById('status').textContent += ` | Now: ${cur && cur.value ? cur.value.mode : 'none'} (${cur ? cur.levelOfControl : '?'})`;
  } catch { document.getElementById('status').textContent += ' | Proxy read failed'; }
  try {
    const r = await fetch(healthUrl(s));
    const j = await r.json();
    document.getElementById('status').textContent += ` | Homedroid: ${j.onWifi ? 'WiFi' : 'mobile?'} LAN ${j.lanReachable ? 'ok' : 'unreachable'}`;
  } catch { document.getElementById('status').textContent += ' | Homedroid proxy unreachable'; }
}
async function applyNow(sync) { try { await chrome.runtime.sendMessage({ type: 'applyProxy', sync: !!sync }); } catch {} await new Promise(r => setTimeout(r, 700)); }
document.getElementById('toggle').onclick = async () => {
  const s = await chrome.storage.local.get(D);
  const turningOn = !s.enabled;
  await chrome.storage.local.set({ enabled: turningOn });
  // Auto-fetch Endpoint URL on toggle ON, so a new host/port is picked up.
  await applyNow(turningOn);
  load();
};
function normalizeDomain(d) {
  d = (d || '').trim().toLowerCase();
  d = d.replace(/^https?:\/\//, '').replace(/^www\./, '');
  d = d.split('/')[0].split('?')[0].split('#')[0];
  d = d.replace(/^\*\./, '').replace(/:\d+$/, '').replace(/\.$/, '');
  return d;
}
document.getElementById('save').onclick = async () => {
  const domains = document.getElementById('domains').value.split('\n').map(normalizeDomain).filter(Boolean);
  const mode = document.querySelector('input[name=mode]:checked').value;
  const pass = document.getElementById('pass').value.trim();
  const proxyHost = document.getElementById('proxyHost').value.trim();
  const proxyPort = parseInt(document.getElementById('proxyPort').value.trim(), 10) || 0;
  const endpointUrl = document.getElementById('endpointUrl').value.trim();
  await chrome.storage.local.set({ domains, mode, pass, proxyHost, proxyPort, endpointUrl });
  await applyNow(false); load();
};
document.getElementById('sync').onclick = async () => {
  document.getElementById('ipOut').textContent = 'Syncing endpoint…';
  try {
    const r = await chrome.runtime.sendMessage({ type: 'fetchEndpoint' });
    document.getElementById('ipOut').textContent = r && r.ok ? `Endpoint synced: ${r.host}:${r.port}` : 'Sync failed: ' + (r && r.error ? r.error : 'no endpoint URL');
  } catch { document.getElementById('ipOut').textContent = 'Sync failed — service worker did not answer, reload the extension'; }
  load();
};
// Dashboard is public via Cloudflare — no proxy / LAN IP needed from a cafe.
document.getElementById('dash').onclick = () => chrome.tabs.create({ url: 'https://homedroid.bunthoeurn-dim.site' });
document.getElementById('ip').onclick = async () => {
  // Re-apply first so the fetch below goes through the active proxy.
  // api.ipify.org is always added to the PAC list, and All mode proxies everything.
  await applyNow(false);
  try {
    const r = await fetch('https://api.ipify.org?format=json');
    const j = await r.json();
    document.getElementById('ipOut').textContent = 'Exit IP: ' + j.ip + ' — should be your home IP when ON';
  } catch { document.getElementById('ipOut').textContent = 'IP check failed'; }
};
load();
