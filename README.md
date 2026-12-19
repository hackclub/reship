# Reship

A Hack Club program for people stuck waiting on another program's review or fulfillment: $5 per reviewed hour toward what they want, with review and fulfillment guaranteed within 7 days of submission.

The site is a single WebGL page (Vite + three.js) with a small Bun server for Hack Club Auth, Hackatime and storage (Postgres).

## Run locally

```sh
bun install
cp .env.example .env                 # fill in credentials
bun run dev                          # site on http://127.0.0.1:5173
bun --env-file=.env run dev:server   # API + auth on :8787, proxied by Vite
```

Register `http://127.0.0.1:5173/auth/callback` as the redirect URI in your [Hack Club Auth](https://auth.hackclub.com) app. `.env.example` lists every variable.

## Deploy

The `Dockerfile` builds the site and serves it on port 8080. Set the variables from `.env.example`, with `PUBLIC_URL` as the deployed origin and a long random `SESSION_SECRET`, and `DATABASE_URL` pointing at Postgres. The server creates its tables on start.

The data lives in two Orchard Postgres databases in the Reship project: `reship-prod` (in-cluster only) and `reship-dev` (public with TLS, for local work). Rows from the old SQLite store can be copied over with `bun server/import-sqlite.js <reship.db>`.
