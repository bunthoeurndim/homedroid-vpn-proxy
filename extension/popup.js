const D = { enabled: false, mode: 'all', domains: ['facebook.com'], user: '', pass: '', proxyHost: '', proxyPort: 8443, status: '' };
const $ = (id) => document.getElementById(id);
async function load() {
  const s = { ...D, ...(await chrome.storage.local.get(null)) };
  $('toggle').textContent = s.enabled ? 'Turn OFF' : 'Turn ON';
  $('toggle').className = s.enabled ? 'on' : 'off';
  document.querySelector(`input[name=mode][value=${s.mode}]`).checked = true;
  $('domains').value = (s.domains || []).join('\n');
  $('proxyHost').value = s.proxyHost || '';
  $('proxyPort').value = s.proxyPort || 8443;
  $('user').value = s.user || '';
  $('pass').value = s.pass || '';
  $('status').textContent = s.status || (s.enabled ? 'ON' : 'OFF — direct');
}
async function applyNow() {
  try { await chrome.runtime.sendMessage({ type: 'applyProxy' }); } catch {}
  await new Promise((r) => setTimeout(r, 600));
  load();
}
$('toggle').onclick = async () => {
  const s = await chrome.storage.local.get(D);
  await chrome.storage.local.set({ enabled: !s.enabled });
  applyNow();
};
$('save').onclick = async () => {
  await chrome.storage.local.set({
    mode: document.querySelector('input[name=mode]:checked').value,
    domains: $('domains').value.split('\n').map((d) => d.trim()).filter(Boolean),
    proxyHost: $('proxyHost').value.trim(),
    proxyPort: parseInt($('proxyPort').value.trim(), 10) || 8443,
    user: $('user').value.trim(),
    pass: $('pass').value,
  });
  applyNow();
};
$('ip').onclick = async () => {
  $('ipOut').textContent = 'Checking…';
  try {
    const r = await fetch('https://api.ipify.org?format=json', { cache: 'no-store' });
    const j = await r.json();
    $('ipOut').textContent = 'Exit IP: ' + j.ip + ' — should be your home IP when ON';
  } catch { $('ipOut').textContent = 'IP check failed (proxy unreachable?)'; }
};
load();
