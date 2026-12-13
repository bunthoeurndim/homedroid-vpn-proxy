# HomeDroid Funnel Proxy

Route all Chrome traffic through your home internet, from anywhere.
Free, no app on client devices — only the Chrome extension in `extension/`.

```
Chrome + extension ──TLS (HTTPS proxy)──▶ Tailscale Funnel relay
                                              │ encrypted, outbound-only
                                              ▼
Pixel 6 Pro / HomeDroid: tailscaled terminates TLS ──▶ Node proxy 127.0.0.1:8900
                                              │
                                              ▼
                                        home internet ──▶ websites
```

Why this works behind CGNAT: the phone dials *out* to Tailscale; nothing
inbound to your home network is required, and your dynamic IP does not matter.

## What changed vs the old setup

- Extension now uses the **https** proxy scheme (TLS to Funnel), not plain http.
- Server: `/diag` and `/proxy.pac` removed; `/health` requires auth and returns
  almost nothing. Rate-delayed auth failures, connection cap, connect/idle
  timeouts, destination-port allowlist, complete private/CGNAT/reserved range
  blocking (IPv4 + IPv6 + mapped forms), DNS-rebinding-safe dialing, redacted logs.
- Extension only answers proxy auth challenges from your own Funnel hostname,
  and sets Chrome's WebRTC policy to `disable_non_proxied_udp` while ON so
  WebRTC cannot leak your real IP around the proxy.
- Bore is gone. Cloudflare Tunnel is untouched (keep it for the dashboard).

## Setup — do this when the phone is with you

### 1. Back up first
- In HomeDroid, note your current proxy deployment settings and env vars.
- Keep the old extension folder; you can reinstall it to roll back.
- Rollback at any point: turn Funnel off (step 5) and toggle the extension OFF.

### 2. Deploy the hardened server on HomeDroid
- Create/update the Node deployment with `server.js` + `package.json` (repo root),
  start command `npm start`, port `8899`.
- Environment variables (set before first deploy; redeploys may not refresh them):
  - `PROXY_USER` — pick a username
  - `PROXY_PASS` — strong random password, 24+ characters. Never commit it.
  - `LAN_ALLOWLIST` — your dashboard IP, e.g. `192.168.18.132` (optional)
  - Leave `BIND` unset (defaults to `127.0.0.1`, reachable only via Funnel).
- On the phone/LAN, verify: `curl -u USER:PASS http://127.0.0.1:8899/health`
  → `{"ok":true,...}`. Without credentials it must return 401.

### 3. Enable Tailscale + Funnel prerequisites
- HomeDroid dashboard → enable the **Tailscale** module, follow the login link,
  name the device e.g. `homedroid`.
- Tailscale admin console → **DNS**: enable MagicDNS and **HTTPS Certificates**.
- Tailscale admin console → **Access controls**: ensure the policy contains
  `"nodeAttrs": [{ "target": ["autogroup:member"], "attr": ["funnel"] }]`
  (the CLI may add this for you).

### 4. Start Funnel to the proxy
In an SSH session to the phone (phone shell, not Alpine):
```sh
tailscale status
tailscale funnel --bg --tls-terminated-tcp=8443 tcp://127.0.0.1:8899
tailscale funnel status
```
Note the hostname, e.g. `homedroid.your-tailnet.ts.net`. Keep it private —
anyone who knows it can *attempt* proxy auth (your password is the lock).

### 5. Test before installing the extension
From a laptop on a phone hotspot (not home Wi-Fi):
```sh
curl --proxy https://homedroid.your-tailnet.ts.net:8443 \
     --proxy-user USER:PASS https://api.ipify.org
```
Expect your **home** public IP. Wrong password must fail with 407.
To turn Funnel off: `tailscale funnel --tls-terminated-tcp=8443 tcp://127.0.0.1:8899 off`

### 6. Install the extension
- `chrome://extensions` → Developer mode ON → **Remove** the old Homedroid VPN
  extension (Reload keeps a stale service worker) → **Load unpacked** → select
  the `extension/` folder.
- Popup: enter Funnel host, port `8443`, username, password → **Save** → **Turn ON**
  (All Chrome traffic) → **Check my exit IP** must show your home IP.

## Test checklist
1. `https://example.com` and a heavy site (video, images) load with proxy ON.
2. Large download completes; many tabs at once work (concurrency).
3. Wrong password in popup → browsing fails closed (no direct fallback in All mode).
4. Toggle OFF → exit IP returns to the local network's IP; WebRTC policy restored.
5. Restart HomeDroid and the phone → check `tailscale funnel status` still shows
   the mapping and browsing still works (persistence is the main unknown).
6. Turn phone Wi-Fi off/on → tunnel recovers without manual steps.
7. DNS leak test site: resolver should appear to be your home ISP's / phone's.
8. WebRTC leak test site: no non-proxied UDP candidates while ON.

## Troubleshooting
- **Every site returns 403 through the proxy:** check what DNS the phone uses.
  The server blocks private/reserved destination addresses, including the
  198.18.0.0/15 "fake-IP" range some DNS filters return. If your home DNS
  returns fake IPs, point the phone at a normal resolver (e.g. your ISP's or
  1.1.1.1) instead of weakening the SSRF checks.
- **Extension ON but nothing loads:** confirm `tailscale funnel status` on the
  phone, then re-run the Step 5 curl test. If curl works but Chrome does not,
  re-check host/port/password in the popup and that the old extension was
  fully removed before loading the new one.

## Honest limitations
- This proxies Chrome's HTTP/HTTPS/WebSocket traffic. Other apps, and UDP
  (except WebRTC, which is blocked from bypassing), are not covered. Chrome
  falls back from HTTP/3/QUIC to TCP when a proxy is set.
- Funnel bandwidth limits are unpublished and non-configurable; if downloads
  feel throttled, that is the likely cause. Fallback plan: free Oracle VPS
  (Osaka) + chisel relay once a signup card is available.
- Funnel only listens on 443/8443/10000 and only under your `ts.net` name.
- The proxy password is stored in `chrome.storage.local` on each client Chrome,
  as with the previous extension. Use a unique password for this proxy only.
