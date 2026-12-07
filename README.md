# homedroid-vpn-proxy

Forward proxy for the Homedroid VPN Chrome extension. Node, zero dependencies.

- HTTP proxy + CONNECT for HTTPS, Basic Auth
- Allows public internet + only `192.168.18.132` (Homedroid dashboard) on LAN
- All other private ranges blocked (403)
- `GET /health` — no auth, returns WiFi / LAN reachability

## Deploy on Homedroid
- Deployment: Node.js, port `8899`, start `npm start`, auto-redeploy ON
- Env at creation (redeploy does not refresh env):
  - `PORT=8899`
  - `PROXY_USER=naomi`
  - `PROXY_PASS=<from your credentials file — never commit it>`

## Tunnel
Cloudflare Tunnel `homedroid`: `vpn.bunthoeurn-dim.site -> http://localhost:8899`

## Test
- `curl https://vpn.bunthoeurn-dim.site/health`
- With extension ON (All mode): visit `https://example.com`, check exit IP is the home IP.
