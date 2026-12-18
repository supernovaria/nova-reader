# Nova Reader proxy

A small CORS proxy for the Nova Reader web app, as a Cloudflare Worker (free tier is plenty).
The web app fetches an article directly first; when the site blocks that (CORS), it asks this
proxy, then the public proxies (allorigins, corsproxy.io).

```
GET /?url=<encoded http(s) URL>
```

- Answers only `https://supernovaria.github.io`, `https://reader.nova-projects.cc` and `http://localhost:*` / `http://127.0.0.1:*`
  (dev); any other origin, or none, gets 403. Change `ALLOWED_ORIGINS` in `src/rules.ts` if the
  app moves.
- Refuses non-http(s) URLs, non-default ports, credentials in the URL, IP literals, `localhost`,
  single-label hosts and `.local` / `.internal` / `.localhost` / `.home.arpa` / `.lan` /
  `.intranet` / `.corp`. Redirects are followed by hand (at most 5) and every hop is checked again.
- Only GET (OPTIONS answers preflights). Sends a plain browser User-Agent, forwards no cookies or
  other caller headers, and passes back only `Content-Type` (no `Set-Cookie`).
- Passes only `text/html`, `text/plain`, `text/markdown`, `application/xhtml+xml`,
  `application/pdf`, `application/epub+zip` (and `application/octet-stream` for `.pdf` / `.epub`
  paths). 15 MB cap, 12 s timeout.
- `X-Final-URL` names the URL after redirects; the app uses it as the base for relative links.
- Successes are cached at the edge for 10 minutes; errors are `no-store`.

The rules are unit-tested with the rest of the repo (`tests/proxy-worker.test.ts`).

## Deploy (once, about 5 minutes)

You need a free Cloudflare account (https://dash.cloudflare.com/sign-up).

```bash
cd proxy
npm install
npx wrangler login      # opens the browser; allow access
npx wrangler deploy
```

The deploy prints the Worker's URL, like
`https://nova-reader-proxy.<your-subdomain>.workers.dev` (the first deploy asks you to pick the
`<your-subdomain>` part if your account has none yet). Check it:

```bash
curl -i -H "Origin: https://supernovaria.github.io" "https://nova-reader-proxy.<your-subdomain>.workers.dev/?url=https%3A%2F%2Fexample.com%2F"
```

Expect `200`, `access-control-allow-origin: https://supernovaria.github.io` and
`x-final-url: https://example.com/`.

## Use it in the app

The web build reads the proxy URL from the `NOVA_PROXY_URL` environment variable (empty = public
proxies only).

- **GitHub Pages:** repository Settings > Secrets and variables > Actions > **Variables** tab >
  New repository variable: name `NOVA_PROXY_URL`, value
  `https://nova-reader-proxy.<your-subdomain>.workers.dev`. The next run of the "Web reader"
  workflow builds it in (re-run it from the Actions tab to apply it at once).
- **Locally:** `NOVA_PROXY_URL=https://nova-reader-proxy.<your-subdomain>.workers.dev pnpm run build:web`
  (PowerShell: `$env:NOVA_PROXY_URL = '...'; pnpm run build:web`).

## Local development

`npx wrangler dev` runs the Worker at `http://127.0.0.1:8787` without logging in; build the app
with `NOVA_PROXY_URL=http://127.0.0.1:8787` and serve `dist-web` under `/nova-reader/` on
localhost. (On Windows with Smart App Control / Application Control on, `workerd.exe` may be
blocked; the handler is a plain `handle(request, { fetch })` and also runs under Node.)

Updates: `npx wrangler deploy` again. Logs: `npx wrangler tail`.
