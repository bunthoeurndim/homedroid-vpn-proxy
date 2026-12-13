const D = { enabled: false, mode: 'all', domains: ['facebook.com'], user: '', pass: '', proxyHost: '', proxyPort: 8443, status: '' };
const $ = (id) => document.getElementById(id);

function syncModeUI() {
  const mode = document.querySelector('input[name=mode]:checked')?.value || 'all';
  $('domainsSection').classList.toggle('hidden', mode !== 'specific');
}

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
  const status = s.status || (s.enabled ? 'ON' : 'OFF — direct connection');
  $('status').textContent = status;
  const pill = $('pill');
  const isError = /error|missing/i.test(status);
  pill.textContent = isError ? 'CHECK' : (s.enabled ? 'ON' : 'OFF');
  pill.className = 'pill' + (isError ? ' err' : s.enabled ? ' on' : '');
  syncModeUI();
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

document.querySelectorAll('input[name=mode]').forEach((r) => r.addEventListener('change', syncModeUI));

$('showPass').onclick = () => {
  const p = $('pass');
  const show = p.type === 'password';
  p.type = show ? 'text' : 'password';
  $('showPass').textContent = show ? 'Hide' : 'Show';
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
  $('save').textContent = 'Saved ✓';
  setTimeout(() => { $('save').textContent = 'Save'; }, 1400);
  applyNow();
};

$('ip').onclick = async () => {
  $('ipOut').textContent = 'Checking…';
  try {
    const r = await fetch('https://api.ipify.org?format=json', { cache: 'no-store' });
    const j = await r.json();
    $('ipOut').innerHTML = 'Exit IP: <b></b> — should be your home IP when ON';
    $('ipOut').querySelector('b').textContent = j.ip;
  } catch {
    $('ipOut').innerHTML = '<span class="bad">IP check failed (proxy unreachable?)</span>';
  }
};

load();
