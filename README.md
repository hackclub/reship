# Reship

A Hack Club program for people stuck waiting on another program's review or fulfillment: $5 per reviewed hour toward what they want, with review and fulfillment guaranteed within 7 days of submission.

The site is a single WebGL page (Vite + three.js) with a small Bun server for Hack Club Auth, Hackatime and storage (Postgres).

## Shipping

A label is saved as a draft. Shipping it collects what the Unified YSWS database needs: name, email, address and birthday from Hack Club Auth (asked for at ship time, as a second consent), a code URL, a playable URL, a screenshot and a description. Hackatime has to be linked.

Reship reviews a few projects at a time. A shipped project takes one of the review slots (10 by default, set on `/admin`) and its 7 days start; when they're all taken it waits in line and moves up on its own. Slots free up on fulfilment, rejection or cancel.

```
draft → queued → review → changes ↺ review
                        → approved → fulfilled
                        → rejected
```

Reviews happen in [Ari](https://github.com/hackclub/ari): the server sends each project in review there and Ari's webhooks (`/api/ari/webhook`) bring back the decision and approved hours. Postgres is the source of truth; a worker copies shipped projects into Reship's Airtable base (the standard YSWS Project Submission table), rate-limit aware. **Send to Unified** on `/admin` ticks that table's "Automation - Submit to Unified YSWS" box, and Airtable's automation does the rest. `/admin` (Slack IDs in `RESHIP_ADMINS`) also marks reships fulfilled and shows what's waiting on Ari or Airtable.

## Run locally

```sh
bun install
cp .env.example .env                 # fill in credentials
bun run dev                          # site on http://127.0.0.1:5173
bun --env-file=.env run dev:server   # API + auth on :8787, proxied by Vite
```

Register `http://127.0.0.1:5173/auth/callback` as the redirect URI in your [Hack Club Auth](https://auth.hackclub.com) app, with the `address` and `birthdate` scopes enabled. `.env.example` lists every variable; without the Ari or Airtable settings, shipping still works and those steps wait.

## Deploy

The `Dockerfile` builds the site and serves it on port 8080. Set the variables from `.env.example`, with `PUBLIC_URL` as the deployed origin and a long random `SESSION_SECRET`, and `DATABASE_URL` pointing at Postgres. The server migrates its tables on start, and works behind a transaction-mode pooler. Point the Ari program's results webhook at `<PUBLIC_URL>/api/ari/webhook`.

The data lives in two Orchard Postgres databases in the Reship project: `reship-prod` (in-cluster only) and `reship-dev` (public with TLS, for local work). The first start on a database made by an earlier version renames its `reships` and `hackatime` tables to `legacy_*` and copies the rows across (submitted reships become drafts); drop the legacy tables once you're happy.
