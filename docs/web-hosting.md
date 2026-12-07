# Hosting the web app

The web app (`apps/web`) is a static bundle (HTML, one script, one stylesheet, a service worker and icons). It talks only to its own origin, at `/v1/...`. It is built with `pnpm --filter @northgate/web build` into `apps/web/dist`.

## What the host must do

1. Serve `dist/` over HTTPS, with `index.html` for the root path.
2. Forward `/v1/` to the API (same origin, so no CORS is needed). If the company uses biometric devices that push punches (ADMS, D317), also forward `/iclock/` to the API, over plain HTTP on port 80 as well as HTTPS when its devices cannot do HTTPS (see the Devices page in the app).
3. Send these headers on every response (the build already puts the policy into the page as a `<meta>` tag, but a header is stronger and the only way to say `frame-ancestors`):

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
X-Frame-Options: DENY
Strict-Transport-Security: max-age=31536000; includeSubDomains
```

The exact policy lives in `apps/web/csp.ts` (the build, the preview server and the test all read it, so they cannot drift apart). `vite preview` sends the same headers, so what you see locally is what is enforced.

## Why this policy is safe to enforce

The app has no inline script, no inline style attribute, no `eval`, no other origin, no frame and no plugin; `apps/web/src/csp.test.ts` builds the real production bundle and checks each of those, so a change that would break the policy fails the build.

## An example nginx block (free software; adjust names and certificates)

```
server {
  listen 443 ssl;
  server_name hris.example.test;
  root /srv/northgate/web;
  index index.html;
  add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" always;
  add_header X-Content-Type-Options nosniff always;
  add_header Referrer-Policy no-referrer always;
  add_header X-Frame-Options DENY always;
  add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
  location /v1/ { proxy_pass http://api:3000; proxy_set_header X-Forwarded-For $remote_addr; }
  location /iclock/ { proxy_pass http://api:3000; proxy_set_header X-Forwarded-For $remote_addr; }   # biometric devices (D317)
  location / { try_files $uri /index.html; }
}
```

Set `TRUST_PROXY_HOPS=1` on the API when it sits behind one proxy like this, so the sign-in rate limit counts real client addresses (deploy runbook).

## What is not covered

Not tested in a real browser here: the service worker (it failed to register in the browser pane used for checking, with an error about fetching the script and no policy violation reported, so it is unverified rather than known to work or fail); Safari and Firefox; a real screen reader.
