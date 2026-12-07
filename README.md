# homedroid-vpn-proxy

Forward proxy for the Homedroid VPN Chrome extension. Node, zero dependencies.

- Proxy server v1.2.0 (`server.js`): HTTP proxy + CONNECT for HTTPS, Basic Auth
- Chrome extension v1.1.0 (`extension/`): All traffic or specific domains, configurable proxy host/port, Sync Endpoint
- Public internet is allowed; private/loopback/link-local destinations are blocked (403) unless the exact IP is on the LAN allowlist (default: only `192.168.18.132`, the Homedroid dashboard)
- `GET /health`, `/diag` and `/proxy.pac` need no auth (diagnostics + PAC fetch cannot do proxy auth)

## Proxy server

```sh
npm start   # node server.js, listens on $PORT (default 8899)
```

### Environment variables

Set these at deployment creation — a Homedroid redeploy does **not** refresh env vars, so set them before the first deploy.

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `8899` | Port the proxy listens on. |
| `PROXY_USER` | `naomi` | Basic Auth username. |
| `PROXY_PASS` | *(required)* | Basic Auth password. The server exits if it is empty. Never commit it — keep it in your credentials file / deployment env only. |
| `LAN_ALLOWLIST` | `192.168.18.132` | Comma-separated list of LAN IPs the proxy may reach, e.g. `192.168.18.132,192.168.18.100`. Every other private address is blocked. |
| `PROXY_PUBLIC_HOST` | `vpn.bunthoeurn-dim.site:80` | Host:port the PAC file points browsers at. |

Auth is checked before any upstream or LAN socket is opened, on both CONNECT and plain HTTP requests. Missing or wrong credentials get `407 Proxy Authentication Required` with `Proxy-Authenticate: Basic realm="Homedroid"`.

### Deploy on Homedroid

- Deployment: Node.js, port `8899`, start `npm start`, auto-redeploy ON.
- Tunnel: Cloudflare Tunnel `homedroid`, `vpn.bunthoeurn-dim.site -> http://localhost:8899`.
- Check: `curl https://vpn.bunthoeurn-dim.site/health` — expect `{"ok":true,"version":"1.2.0",...}`.

Known limitation: Cloudflare Tunnel's HTTP ingress does not forward CONNECT, so HTTPS sites through the tunnel may fail even though the proxy itself is fine. Direct / LAN use is unaffected.

## Chrome extension

`extension/` is a Manifest V3 unpacked extension: popup On/Off, All traffic vs Specific domains, editable domain list, Homedroid dashboard button, exit-IP check.

- **Proxy Host / Proxy Port** (popup): the proxy to use, saved in `chrome.storage.local`. Blank host = `vpn.bunthoeurn-dim.site`, blank port = `80`. Both modes use this host:port.
- **Endpoint JSON URL + Sync Endpoint** (popup, optional): fetches `{"host":"...","port":12345}` (plain or Gist-wrapped) on click, and on toggle ON when set. Updates the stored host/port and re-applies the proxy.
- **Password**: enter once per Chrome in the popup. It is sent to the proxy via `webRequest.onAuthRequired` only.

### Install / update to v1.1.0

Chrome Reload does **not** load a new service-worker version. To update:

1. Open `chrome://extensions`.
2. **Remove** the old Homedroid VPN extension (do not just Reload it — that keeps the stale service worker).
3. Developer mode ON → **Load unpacked** → select the `extension/` folder.
4. Open the popup, re-enter the proxy password, and set Proxy Host/Port if yours differs from the default.

## Test

- `curl https://vpn.bunthoeurn-dim.site/health`
- With the extension ON (All mode): visit `https://example.com`, check the exit IP is the home IP (`Check my exit IP` in the popup uses `api.ipify.org`).
