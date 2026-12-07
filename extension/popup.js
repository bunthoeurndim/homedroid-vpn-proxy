const D = { enabled: false, mode: 'specific', domains: ['homedroid.bunthoeurn-dim.site'], user: 'naomi', pass: '' };
async function load() {
  // get(null) fetches ALL keys, including proxySetOk / lastProxyError /
  // proxyBlocked which are not in D (v1.0.7 bug: get(D) hid them).
  const s = { ...D, ...(await chrome.storage.local.get(null)) };
  document.getElementById('toggle').textContent = s.enabled ? 'Turn OFF' : 'Turn ON';
  document.getElementById('toggle').className = s.enabled ? 'on' : 'off';
  document.querySelector(`input[name=mode][value=${s.mode}]`).checked = true;
  document.getElementById('domains').value = s.domains.join('\n');
  document.getElementById('pass').value = s.pass || '';
  document.getElementById('status').textContent = s.enabled ? `ON — ${s.mode === 'all' ? 'all traffic' : 'specific domains'} via Homedroid` : 'OFF — direct';
  if (s.proxyBlocked) document.getElementById('status').textContent += ` | Chrome blocked proxy control: ${s.proxyBlocked} — check chrome://policy and other proxy extensions`;
  if (s.proxySetOk) document.getElementById('status').textContent += ` | Proxy: ${s.proxySetOk}`;
  if (s.lastProxyError) document.getElementById('status').textContent += ` | ERROR: ${s.lastProxyError}`;
  try {
    const cur = await chrome.proxy.settings.get({ incognito: false });
    document.getElementById('status').textContent += ` | Now: ${cur && cur.value ? cur.value.mode : 'none'} (${cur ? cur.levelOfControl : '?'})`;
  } catch (e) { document.getElementById('status').textContent += ' | Proxy read failed'; }
  try {
    const r = await fetch('https://vpn.bunthoeurn-dim.site/health');
    const j = await r.json();
    document.getElementById('status').textContent += ` | Homedroid: ${j.onWifi ? 'WiFi' : 'mobile?'} LAN ${j.lanReachable ? 'ok' : 'unreachable'}`;
  } catch { document.getElementById('status').textContent += ' | Homedroid proxy unreachable'; }
}
async function applyNow() { try { await chrome.runtime.sendMessage({ type: 'applyProxy' }); } catch {} await new Promise(r => setTimeout(r, 600)); }
document.getElementById('toggle').onclick = async () => { const s = await chrome.storage.local.get(D); await chrome.storage.local.set({ enabled: !s.enabled }); await applyNow(); load(); };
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
  await chrome.storage.local.set({ domains, mode, pass }); await applyNow(); load();
};
document.getElementById('dash').onclick = () => chrome.tabs.create({ url: 'http://192.168.18.132:8800/' });
document.getElementById('ip').onclick = async () => {
  try { const r = await fetch('https://api.ipify.org?format=json'); const j = await r.json(); document.getElementById('ipOut').textContent = 'Exit IP: ' + j.ip; }
  catch { document.getElementById('ipOut').textContent = 'IP check failed'; }
};
load();
