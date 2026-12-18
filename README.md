# Reship

A Hack Club program for people stuck waiting on another program's review or fulfillment: $5 per reviewed hour toward what they want, with review and fulfillment guaranteed within 7 days of submission.

The site is one WebGL page. A roll of tape seals the box on load. Pulling the tape (or the bottom tab when signed in) tears it open, and the camera rises square over the open box: the dashboard is laid out on the box floor, framed by its walls. Signed out, the box holds a sign-in sheet. Closing the box reseals it with a fresh strip. The whole frame is ordered-dithered (Bayer, 2 px cells), and DOM surfaces carry a matching dither grain.

## Run locally

```sh
bun install
cp .env.example .env       # fill in Hack Club Auth credentials
bun run dev                # Vite on http://127.0.0.1:5173
bun --env-file=.env run dev:server   # API + auth on :8787, proxied by Vite
```

Vite serves the pages and proxies `/auth` and `/api` to the Bun server, so in development `PUBLIC_URL` is the Vite origin and the Hack Club Auth redirect URI is `http://127.0.0.1:5173/auth/callback`.

Without `HCA_CLIENT_ID`/`HCA_CLIENT_SECRET`, `/auth/login` explains that sign-in isn't set up.

## Hack Club Auth

Create an app at [auth.hackclub.com](https://auth.hackclub.com) (Settings → enable OAuth developer → Developer). Add the redirect URI `<PUBLIC_URL>/auth/callback` and the scopes you need. The server uses the OpenID Connect code flow with endpoints from `https://auth.hackclub.com/.well-known/openid-configuration`, reads the profile from `/oauth/userinfo`, and keeps it in an HMAC-signed, HttpOnly session cookie (14 days). `SESSION_SECRET` is required in production.

Routes:

| Route | |
| --- | --- |
| `GET /auth/login` | Redirects to Hack Club Auth with a state cookie |
| `GET /auth/callback` | Exchanges the code, stores the session, goes to `/dashboard` |
| `POST /auth/logout` | Clears the session |
| `GET /api/me` | `{ user }`, or `{ user: null }` when signed out |
| `GET /dashboard` | The same page, opened straight into the box; redirects to login without a session |
| `GET /healthz` | `ok` |

## Deploy (Orchard)

The `Dockerfile` builds the site and runs `server/index.js` on port 8080. Set `HCA_CLIENT_ID`, `HCA_CLIENT_SECRET`, `SESSION_SECRET` and `PUBLIC_URL` (the deployed origin) as environment variables, and register `<PUBLIC_URL>/auth/callback` in Hack Club Auth.

## Sound

`src/sound.js` synthesizes every sound with Web Audio (tape roll, tear, flap thump, UI ticks); there are no audio files. Browsers block audio until the first click or key press, so the load-in tape sound only plays if the page already has a user gesture. The toggle in the top-left corner stores its choice in localStorage.

## Review tooling

`.impeccable/review/` holds Playwright scripts used to check the scene: `frames.mjs` captures opening frames (`INTRO=1` captures the load-in instead), `intro-check.mjs` screenshots the real intro over time, and `pill-check.mjs` checks the pill, the opening hand-off and the dashboard.
