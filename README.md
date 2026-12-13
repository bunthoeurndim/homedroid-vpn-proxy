# Homedroid VPN Proxy

**Route your Chrome traffic through your home internet connection — from anywhere, for free, with no app installed on the client device.**

Homedroid VPN Proxy turns an Android phone running HomeDroid into a secure personal proxy. A Chrome extension on your computer connects to the phone through Tailscale Funnel over TLS, and the phone forwards the traffic out through your home connection. Websites see your home IP address, exactly as if you were browsing from home.

```
Chrome + extension ──TLS (HTTPS proxy)──▶ Tailscale Funnel relay
                                              │ encrypted, outbound-only
                                              ▼
HomeDroid phone: tailscaled terminates TLS ──▶ Node proxy (127.0.0.1)
                                              │
                                              ▼
                                        home internet ──▶ websites
```

## Objectives

- **Home IP from anywhere** — access services that only trust your home connection, without a commercial VPN subscription.
- **No client app** — the only thing installed on the client is a Chrome extension. No VPN client, no `cloudflared`, no system-wide tunnel.
- **Works behind CGNAT** — the phone dials *out* to Tailscale's relay, so no port forwarding, no public IP, and no static address are required. Dynamic IPs are irrelevant.
- **Free and open source** — Tailscale Funnel and HomeDroid's bundled Tailscale module cost nothing; the proxy server is zero-dependency Node.js.
- **Secure by default** — encrypted transport, strong authentication, and a hardened server that cannot be abused as an open proxy or used to reach your LAN.

## Features

### Proxy server (`server.js`)

- Zero dependencies, Node.js ≥ 18, single file.
- HTTP proxying and HTTPS `CONNECT` tunnelling.
- Basic authentication with timing-safe credential comparison; progressive delay on failed attempts.
- SSRF protection: private, loopback, link-local, CGNAT, multicast, reserved, documentation, and NAT64 ranges are blocked (IPv4, IPv6, and IPv4-mapped forms), with an exact-IP LAN allowlist for reaching your own dashboard.
- DNS-rebinding safe: hostnames are resolved, every returned address is validated, and the validated IP is dialled directly.
- Destination-port allowlist, connection cap, connect/idle timeouts.
- No diagnostic endpoints: `/diag` and `/proxy.pac` do not exist; `/health` requires authentication and returns minimal status only.
- Redacted logs: timestamp, event, host, port, and result — never credentials, paths, or query strings.
- Binds to `127.0.0.1` by default, so Tailscale Funnel is the only way in.

### Chrome extension (`extension/`)

- Manifest V3, no build step. Packaged builds are on the [Releases](../../releases) page.
- **All-traffic mode** (`fixed_servers`) or **specific-domains mode** (inline PAC script).
- Uses the **https** proxy scheme: credentials and destination hostnames are encrypted on the wire and only decrypted on your phone.
- Answers proxy authentication challenges only from your own Funnel hostname — your password is never handed to another proxy.
- Sets Chrome's WebRTC policy to `disable_non_proxied_udp` while enabled, so WebRTC cannot leak your real IP around the proxy.
- Built-in exit-IP check and a clean popup UI with dark-mode support.

## Requirements

| Component | Requirement |
|---|---|
| Phone | Android phone running HomeDroid, kept at home, plugged in, on Wi-Fi |
| Tailscale | Free Tailscale account; MagicDNS and HTTPS certificates enabled |
| Client | Google Chrome (or Chromium) with the extension from Releases |
| Server runtime | Node.js ≥ 18 (provided by HomeDroid deployments) |

## Installation

### 1. Enable Tailscale in HomeDroid

1. Open the HomeDroid dashboard → **Modules** → turn on **Tailscale**.
2. Device name: e.g. `homedroid`. Leave the auth key empty to log in with a link.
3. Set **HTTPS address for this dashboard** to **Off** (we funnel only the proxy port, not the dashboard).
4. Leave exit node, subnet routes, tags, and local proxy off.
5. Open the login link and approve the device in your Tailscale account.
6. In the Tailscale admin console, disable **key expiry** for the device so it never silently disconnects.

Your phone is now reachable as `<device>.<tailnet>.ts.net`, e.g. `homedroid.tail1234.ts.net`.

### 2. Deploy the proxy server

Create a Node.js deployment in HomeDroid from this repository (or upload an archive containing `server.js` + `package.json`):

- Start command: `npm start`
- Port: e.g. `8900`
- Environment variables:

| Variable | Required | Description |
|---|---|---|
| `PROXY_USER` | Yes | Proxy username |
| `PROXY_PASS` | Yes | Strong random password, 24+ characters. Never commit it. |
| `PORT` | No | Listen port (default `8899`; HomeDroid sets this for you) |
| `BIND` | No | Listen address (default `127.0.0.1`) |
| `LAN_ALLOWLIST` | No | Exact LAN IPs the proxy may reach, comma-separated |
| `LAN_ALLOW_PORTS` | No | Ports allowed on allowlisted LAN IPs (default `8800`) |
| `ALLOWED_PORTS` | No | Destination ports for public hosts (default `80,443,8000,8080,8443,8888`) |
| `MAX_CONNECTIONS` | No | Concurrent connection cap (default `200`) |

### 3. Expose the proxy with Tailscale Funnel

In the HomeDroid dashboard → **Terminal & SSH** → **Phone shell**:

```sh
tailscale funnel --bg --tls-terminated-tcp=8443 tcp://127.0.0.1:8900
tailscale funnel status
```

The first run prints a link to enable Funnel for your tailnet — open it and approve. Funnel terminates TLS on the phone, so Chrome talks to it as an HTTPS proxy while the Node server only ever sees local plain TCP.

To turn Funnel off again: `tailscale funnel --tls-terminated-tcp=8443 off`

### 4. Install the Chrome extension

Download the extension zip from [Releases](../../releases), unzip it, then:

1. Open `chrome://extensions` and enable **Developer mode**.
2. **Load unpacked** → select the unzipped `extension` folder.
3. Click the extension icon and enter the Funnel host (`<device>.<tailnet>.ts.net`), port `8443`, and your proxy username/password.
4. **Save**, turn it **ON**, and use **Check exit IP** — it should show your home IP.

## Usage

- **All Chrome traffic** — every site exits through your home connection.
- **Specific domains** — only the listed domains (one per line) use the proxy; everything else connects directly. Subdomains are matched automatically.
- Toggle OFF at any time to return to a direct connection; the WebRTC policy is restored automatically.

## Security notes

- Keep your Funnel hostname private. Anyone who knows it can *attempt* authentication — the strong password is what protects you.
- Use a unique, random proxy password. It is stored in `chrome.storage.local` on the client.
- Do not run a consumer VPN app (e.g. Proton VPN) on the HomeDroid phone without split-tunnelling the HomeDroid app out of it: Android routes the whole phone through the VPN, which breaks the proxy, Funnel, and the dashboard. Excluding HomeDroid keeps the proxy exit on your home IP.
- If every site returns `403`, your DNS resolver is probably returning fake IPs in `198.18.0.0/15`. Use a normal resolver instead of weakening the SSRF checks.

## Limitations

- Tailscale Funnel only supports ports `443`, `8443`, and `10000`, and hostnames under your tailnet's `ts.net` domain.
- Funnel bandwidth limits are unpublished and non-configurable; this is a personal proxy, not a bulk-transfer tunnel.
- Only Chrome traffic is proxied — other apps on the client device are unaffected (by design).
- The Funnel configuration can occasionally be reset by the HomeDroid Tailscale module; re-running the command in step 3 restores it.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Chrome asks for username/password in a popup | Extension not answering auth (old version) | Update to the latest extension release and reload it |
| Exit-IP check fails, logs show `407` | Wrong password in extension | Re-enter `PROXY_PASS`, Save, retry |
| Everything times out | Funnel config reset, or VPN app on the phone | Re-run the funnel command; split-tunnel/exclude HomeDroid in the VPN app |
| Sites return `403` | DNS returning fake/reserved IPs | Change DNS resolver on the phone |
| Dashboard unreachable | Cloudflare Tunnel broken by phone VPN | Disconnect the VPN or exclude HomeDroid from it |

## Project structure

```
server.js            Hardened zero-dependency proxy server
package.json         Node package (start: node server.js)
extension/
  manifest.json      Manifest V3 definition
  background.js      Proxy config, auth handling, WebRTC policy
  popup.html/.js     Extension popup UI
```

## License

MIT
