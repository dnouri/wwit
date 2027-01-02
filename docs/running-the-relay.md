# Running the relay

WWIT is a static site, but YouTube audio acquisition needs a small relay that forwards requests to a fixed allowlist of YouTube hosts. Local files and the demo set need no relay; without one, YouTube links fall back to the official embed. Run the relay on the same machine as the static site, or on another machine, and point the app's **RELAY** dialog at it.

## A relay for everyone who visits a site

A website can give every visitor a relay, so nobody has to enter one. Two ways:

- The website runs its own relay next to the app and points the build at it with `VITE_YTDLP_PROXY_URL`.
- The project publishes a relay on Cloudflare Workers and names its address in `DEFAULT_RELAY_URL` in `src/audio/relayConfig.ts`. It is the default when nothing else is set. To publish it after a change, sign in to Cloudflare once and run:

```sh
	npx wrangler login
	npm run deploy:relay
```

`wrangler.jsonc` limits which pages may call the worker. Cloudflare's free plan limits how many requests a worker may serve in a day. When the limit is reached, the deck says the relay could not be reached, and a visitor can enter a relay of their own under **RELAY**.

## Run the Node relay on a home machine

1. Install Node.js 20.19 or later (or 22.12 or later) and run `npm ci` in a checkout of this project.
2. Start the relay with `npm run relay`. It listens on `127.0.0.1:8787` by default. Change the address with `HOST` and `PORT`.
3. Set the environment variables the relay reads:

	```sh
	HOST=127.0.0.1 \
	PORT=8787 \
	ALLOWED_ORIGINS=https://party.example \
	ACCESS_KEY='choose-a-long-secret' \
	npm run relay
	```

	- Set `ALLOWED_ORIGINS` to the comma-separated origins of the pages that open WWIT, such as `https://party.example`. An origin is a scheme, host, and optional port. When unset, the Node relay accepts any origin.
	- Set `ACCESS_KEY` if the relay is reachable by anyone other than you. Enter the same key in WWIT's **RELAY** dialog. WWIT sends it in the `X-Ytdlp-Key` request header and never puts it in a URL or status line; keep it out of logs, screenshots, and committed files. Leave `ACCESS_KEY` unset to run without a key.
	- Leave `ALLOWED_HOSTS` unset to admit the default YouTube hosts (`youtube.com`, `youtu.be`, `googlevideo.com`, `ytimg.com`, `googleusercontent.com`, and `youtubei.googleapis.com`, with subdomains). Set it to a comma-separated list of host suffixes to narrow what the relay forwards, or to `127.0.0.1` for a local test target.

4. Keep the relay bound to `127.0.0.1` when a reverse proxy runs on the same machine. Open the app, open **QUEUE**, click **RELAY**, and enter the relay address:

	- On this machine, enter `http://127.0.0.1:8787`.
	- Through TLS, enter `https://relay.example` or `https://party.example/ytdlp-proxy`.
	- Enter the **ACCESS KEY** if you set one.
	- Click **TEST RELAY** (it requests `https://www.youtube.com/robots.txt` through the relay) and then **SAVE**.

The standalone Node relay accepts the request at any path; `/ytdlp-proxy` is the path used by `npm run dev` and `npm run preview`. The app requires `https://` for a relay on any host other than `localhost` or `127.0.0.1`.

## A relay on your own machine and a public site

When WWIT is served from a public address such as `https://example.com` and the relay runs on your own computer, the browser treats the relay as part of your local network and asks for permission before the page may talk to it. Chrome shows a prompt that the site wants to reach devices on your local network. Allow it, and the relay works. The relay answers the permission request that browsers send for this case, so no further setup is needed.

Without that permission the deck says the relay could not be reached. Check the page's permissions for the site in the browser's address bar.

## Put Caddy or nginx in front for TLS

WWIT rejects `http://` relays on other machines, so give the relay a TLS name. Terminate TLS at Caddy or nginx on port 443 and forward to the plain relay on `127.0.0.1:8787`. Both proxies pass the `Origin`, `X-Ytdlp-Headers`, and `X-Ytdlp-Key` request headers through to the relay by default; keep them intact.

With Caddy, which obtains and renews a trusted certificate automatically:

```caddyfile
relay.example {
	reverse_proxy 127.0.0.1:8787
}
```

To serve the static app and the relay from one host, route `/ytdlp-proxy*` to the relay:

```caddyfile
party.example {
	root * /path/to/wwit/dist
	file_server
	reverse_proxy /ytdlp-proxy* 127.0.0.1:8787
}
```

With nginx, configure a certificate (for example from Let's Encrypt) and proxy to the relay:

```nginx
server {
	listen 443 ssl;
	server_name relay.example;

	ssl_certificate /etc/letsencrypt/live/relay.example/fullchain.pem;
	ssl_certificate_key /etc/letsencrypt/live/relay.example/privkey.pem;

	location / {
		proxy_pass http://127.0.0.1:8787;
	}
}
```

Set `ALLOWED_ORIGINS` to the origin of the page that opens WWIT, not the relay's own origin when they differ. For example, an app at `https://party.example` talking to a relay at `https://relay.example` needs `ALLOWED_ORIGINS=https://party.example`. Restart the relay after changing its environment.

For a self-signed certificate, trust the certificate in the browser (or its operating system) before testing. During the offline checks, Chromium accepts the test certificate with `--ignore-certificate-errors`.

## Use Cloudflare Workers instead

Deploy `server/worker.mjs` if you want an HTTPS relay without running a home machine. It uses the same handler as the Node relay, so the allowlist, origins, key, and protocol behave the same way.

```sh
npx wrangler deploy server/worker.mjs \
	--name wwit-relay \
	--compatibility-date 2026-01-01 \
	--var ALLOWED_ORIGINS:https://party.example \
	--var ACCESS_KEY:your-key
```

Omit `--var ALLOWED_ORIGINS` only for a private test; without it the Worker accepts every origin. Omit `--var ACCESS_KEY` to run without a key. Then enter `https://wwit-relay.<your-subdomain>.workers.dev` in the **RELAY** dialog.

Cloudflare is optional. Nothing in the app's source requires Cloudflare, and the same relay runs in Node behind Caddy or nginx. A home relay on a residential address is less likely to be asked by YouTube to sign in than a datacenter address.

## Rerun the offline checks

Run `npm run verify:standalone` to prove the Node relay with plain HTTP, an access key, TLS in front, no relay, and a build-time relay. It never contacts YouTube and writes `test-results-local/standalone.json`.
