# Reship

A Hack Club program for people stuck waiting on another program's review or fulfillment: $5 per reviewed hour toward what they want, with review and fulfillment guaranteed within 7 days of submission.

The site is one WebGL page. A roll of tape seals the box on load. Pulling the tape (or the bottom tab when signed in) tears it open, and the camera rises square over the open box: the dashboard is laid out on the box floor, framed by its walls. Closing the box reseals it with a fresh strip. The whole frame is ordered-dithered (Bayer, 2 px cells), and DOM surfaces carry a matching dither grain.

## Inside the box

`src/desk.js` runs everything on the box floor (`data-view` on `#desk`):

- **Flow.** One modal at a time. Three short explanations come first (the 7-day guarantee, $5 per reviewed hour, the five steps), and returning visitors skip them. Then five steps: which program the project is stuck in, the project and its link, Hackatime, hours, and what you want. Last comes the shipping label to submit. Answers stay in localStorage (`reship-label`) through every sign-in round trip.
- **Home.** Your reships, each with status, due date, value and a 7-day clock.

**Hackatime.** The third step connects it. "Skip, I’ll do this later" (under the buttons) skips it (and the project picking): the label then says "Hackatime not linked yet", and the reship's card on home has a Link Hackatime button that runs the same connect-and-pick step for it. Otherwise: signed out, "Sign in and connect" goes through Hack Club Auth first, then Hackatime's consent screen, and lands back on the same step. You then tick every Hackatime project the work was tracked under (the one named like the project is ticked for you); each shows its tracked hours and when it was last active. The hours step shows what Hackatime tracked on those projects above the hours field, which is now the person's estimate. The label carries both, and the server records the tracked seconds and project names with the reship.

The program question is a search over Hack Club's programs from `GET /api/programs` sorted by weighted projects, all time, and fetched once when the box opens. With an empty search it lists the top 30. A "Running only" switch above the list (Tab to it, Space to flip) narrows it to programs that have started and not ended; programs with no dates don't count as running. Matching ignores case, spaces and punctuation ("jamegam" finds "jame gam"): names that start with the search come first, then a word start, then anywhere. The last option always uses whatever was typed, so a program missing from the list still works, and if the list can't load the field takes any name.

**Keyboard.** On the closed box, Enter or Space pulls the tape. Inside, Enter moves to the next page from anywhere on it, Esc goes back a page (and closes the box from the first page or home), and N starts a new reship from home. In the program search, ↑/↓ (and Home/End) move through the results, Enter picks the highlighted program and moves on, and Esc clears the search before it goes back. Keycaps on the buttons show the keys; they are hidden on touch screens.

**The room.** Once the camera is square over the open box, two fluorescent tubes flicker on with a switch clack: rect-area lights over the box, plus their reflections as soft cool bands on the floor that slide slightly against the pointer. A warm spotlight work lamp follows the pointer (or a tap) across the floor, and the dithered pool on the desk follows with it. Closing the box turns the lights off.

Surfaces are dithered in layers (`src/dither.js`), all in 2 px cells that line up with the WebGL dither pass: a fine grain over paper, a 1-bit shade at the foot of each sheet, a 1-bit contact shadow drawn to each sheet's width, and a sparse pool of light that follows the work lamp.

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

Each sign-in gets its own signed state cookie (`reship_state_*`, `Path=/auth`, 10 minutes), so up to four sign-ins can be in flight at once (two tabs, a double click, a retry). The state cookie has to sit on the same host Hack Club Auth returns to, so `/auth/login` first redirects once to `<PUBLIC_URL>/auth/login?hop=1` unless it can tell the browser is already on that host (from `X-Forwarded-Host`, `Host`, or a same-origin `Referer`). In development that means opening the site as `localhost:5173` still works. If the state is missing or expired, or the person declines on Hack Club Auth, the callback shows a page with "Sign in again".

Routes:

| Route | |
| --- | --- |
| `GET /auth/login?next=/path` | Redirects to Hack Club Auth with a state cookie (hopping to `PUBLIC_URL` first if needed); returns to `next` (a same-site path) |
| `GET /auth/callback` | Exchanges the code, stores the session, goes to `next` or `/dashboard` |
| `POST /auth/logout` | Clears the session |
| `GET /api/me` | `{ user }`, or `{ user: null }` when signed out |
| `GET /api/programs` | Hack Club programs from the unified Airtable base (`AIRTABLE_PAT`): name, icon, site, running, weighted project total. Cached 15 minutes; only non-personal fields of the YSWS Programs table are requested |
| `GET /auth/hackatime?next=/path` | Signed in: starts Hackatime OAuth (scopes `profile read`, PKCE S256, per-attempt state cookie). Signed out: Hack Club sign-in first, then here |
| `GET /auth/hackatime/callback` | Exchanges the code, reads `/api/v1/authenticated/me`, refuses a Slack ID that differs from the Hack Club account's or a `red` trust level, stores the token AES-256-GCM-encrypted (key derived from `SESSION_SECRET`) |
| `GET /api/hackatime` | `{ configured, connected, projects: [{ name, seconds, lastHeartbeat, archived }] }`, newest activity first. A 401/403 from Hackatime drops the connection |
| `DELETE /api/hackatime` | Disconnects |
| `GET /api/reships` | The signed-in user's reships, with `hackatimeProjects` and `trackedHours` |
| `POST /api/reships` | Submits a label (`program`, `project`, `projectUrl`, `hours`, `wish`, optional `wishUrl`, `hackatimeProjects`); `hackatimeProjects` is optional, but when given it needs a Hackatime connection and at least one of the user's own projects; due 7 days later |
| `POST /api/reships/:id/hackatime` | Links Hackatime projects to one of your reships later (`hackatimeProjects`); records tracked time the same way |
| `GET /dashboard` | The same page, opened straight into the box; redirects to login without a session |
| `GET /healthz` | `ok` |

## Deploy (Orchard)

The `Dockerfile` builds the site and runs `server/index.js` on port 8080. Set `HCA_CLIENT_ID`, `HCA_CLIENT_SECRET`, `SESSION_SECRET`, `AIRTABLE_PAT`, `HACKATIME_CLIENT_ID`, `HACKATIME_CLIENT_SECRET` and `PUBLIC_URL` (the deployed origin) as environment variables, register `<PUBLIC_URL>/auth/callback` in Hack Club Auth and `<PUBLIC_URL>/auth/hackatime/callback` in the Hackatime app (hackatime.hackclub.com/oauth/applications: confidential, scopes `profile` and `read`). Changing `SESSION_SECRET` signs everyone out and disconnects Hackatime, since stored tokens can no longer be decrypted. Reships are stored in SQLite at `$DATA_DIR/reship.db` (`/data` in the image): mount a volume there.

## Sound

`src/sound.js` synthesizes every sound with Web Audio (tape roll, tear, flap thump, UI ticks); there are no audio files. Browsers block audio until the first click or key press, so the load-in tape sound only plays if the page already has a user gesture. The toggle in the top-left corner stores its choice in localStorage.

## Review tooling

`.impeccable/review/` holds Playwright scripts used to check the scene: `frames.mjs` captures opening frames (`INTRO=1` captures the load-in instead), `intro-check.mjs` screenshots the real intro over time, and `desk-check.mjs` opens the box signed out and signed in, `flow-check.mjs` runs the signed-in flow end to end against a production build and `hackatime-mock.mjs` (a stand-in for Hackatime's OAuth and read API; setup is in the script's header), `keys-check.mjs` runs the questions from the keyboard up to the Hackatime step and closes the box with Esc, and `close-check.mjs` closes the box again. The signed-in checks mint a dev session from `SESSION_SECRET`.
