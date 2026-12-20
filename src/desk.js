// The desk: what lies on the open box floor.
//   flow  one modal at a time: three short explanations, four questions,
//         then the shipping label to submit
//   home  signed in: your reships; each opens to its details, where it
//         can be shipped or cancelled
//   ship  five pages from a saved label to review: details from Hack Club
//         Auth, links, a screenshot, a description, then a slot or the line
// Answers live in localStorage until the label is submitted, so the trip
// through sign-in loses nothing.
import { sound } from "./sound.js";
import { shadow } from "./dither.js";
import logoOutline from "./assets/reship-logo-outline.svg";

const DRAFT = "reship-label";
const SEEN = "reship-intro-seen";
const HAS_RESHIPS = "reship-has-reships";
const RATE = 5;
const DAY = 864e5;
// Hack Club programs, from /api/programs, most weighted projects first. Fetched once per page load; undefined while loading, null if the
// list couldn't load (the picker then takes any typed name).
let programs;
let programsReq;
const loadPrograms = () =>
  (programsReq ??= fetch("/api/programs", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
    .then((d) => {
      if (!Array.isArray(d?.programs)) throw new Error("bad list");
      programs = d.programs.filter((p) => p && typeof p.name === "string" && p.name.trim()).map(indexProgram);
    })
    .catch(() => {
      programs = null;
    }));

// The signed-in user's Hackatime: { configured, connected, projects, error }
// once loaded. Every reship is checked against it, so connecting is required.
let ht = null;
let htReq = null;
const loadHackatime = (force) => {
  if (force) htReq = null;
  return (htReq ??= fetch("/api/hackatime", { credentials: "same-origin" })
    .then(async (r) => {
      const d = await r.json().catch(() => ({}));
      if (r.status === 401) return { configured: true, connected: false, signedOut: true };
      return r.ok ? d : { configured: true, connected: d.connected ?? true, error: d.error || "Couldn’t reach Hackatime." };
    })
    .catch(() => ({ configured: true, connected: true, error: "Couldn’t reach Hackatime." }))
    .then((d) => (ht = d)));
};

// Search ignores case, spaces and punctuation: each name is kept as its
// letters and digits ("jamegam"), with a map back to the original characters
// for highlighting and the positions where words start.
const isWordChar = (c) => /[\p{L}\p{N}]/u.test(c);
function compact(name) {
  let text = "";
  const map = [];
  const starts = new Set();
  const chars = [...name];
  let at = 0;
  chars.forEach((c, i) => {
    const prev = chars[i - 1];
    if (isWordChar(c)) {
      const boundary = !prev || !isWordChar(prev) || (/\p{Ll}/u.test(prev) && /\p{Lu}/u.test(c));
      if (boundary) starts.add(text.length);
      const low = c.toLowerCase();
      text += low;
      for (let k = 0; k < low.length; k++) map.push(at);
    }
    at += c.length;
  });
  return { text, map, starts };
}
function indexProgram(p) {
  return { ...p, name: p.name.trim(), key: compact(p.name.trim()) };
}
// Starts-with first, then a word start, then anywhere; API order within each.
function searchPrograms(list, query) {
  const q = compact(query).text;
  if (!q) return null;
  const hits = [];
  for (const p of list) {
    const { text, starts } = p.key;
    let at = text.indexOf(q);
    if (at < 0) continue;
    let tier = at === 0 ? 0 : 2;
    if (tier) {
      for (let i = at; i >= 0; i = text.indexOf(q, i + 1))
        if (starts.has(i)) {
          tier = 1;
          at = i;
          break;
        }
    }
    hits.push({ p, tier, at, len: q.length });
  }
  return hits.sort((a, b) => a.tier - b.tier);
}
function highlight({ p, at, len }) {
  const { map } = p.key;
  const from = map[at];
  const last = map[at + len - 1];
  const to = last + String.fromCodePoint(p.name.codePointAt(last)).length;
  return `${esc(p.name.slice(0, from))}<b>${esc(p.name.slice(from, to))}</b>${esc(p.name.slice(to))}`;
}
const MAX_PROGRAM = 80;
const TOP = 30;
// "Running only" sticks for the page load, across visits to the step.
let runningOnly = false;
const glyph = (d) =>
  `<kbd class="kbd-glyph" aria-hidden="true"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="${d}" /></svg></kbd>`;
const check = '<svg class="pp-check" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.25 8.5 6.5 11.75l6.25-7.5" /></svg>';
const plus = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.75v8.5M3.75 8h8.5" /></svg>';

const INTRO = ["guarantee", "rate", "ask"];
const QUESTIONS = ["program", "project", "hackatime", "hours", "wish"];
const ORDER = [...INTRO, ...QUESTIONS, "label"];

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const fmtHours = (h) => `${+h} ${+h === 1 ? "hour" : "hours"}`;
// Hackatime seconds to hours, one decimal ("38.5 hours").
const htHours = (sec) => Math.round(sec / 360) / 10;
// Short spans read as minutes rather than "0 hours".
const htTime = (sec) => (sec < 3600 ? `${Math.max(1, Math.round(sec / 60))} min` : fmtHours(htHours(sec)));
const ago = (iso) => {
  const d = (Date.now() - Date.parse(iso)) / DAY;
  if (!(d >= 0)) return "";
  if (d < 1) return "today";
  if (d < 2) return "yesterday";
  if (d < 45) return `${Math.floor(d)} days ago`;
  return dateFmt.format(new Date(iso));
};
const dateFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const STAGES = {
  draft: "Not shipped",
  queued: "In line",
  review: "In review",
  changes: "Needs changes",
  approved: "Approved",
  rejected: "Rejected",
  fulfilled: "Fulfilled",
};
const stageOf = (r) => (r.status === "queued" && r.position ? `#${r.position} in line` : STAGES[r.status] || "In review");
// The 7-day clock runs while a reship holds a review slot.
const clockRuns = (r) => ["review", "changes", "approved"].includes(r.status) && r.shippedAt;
const dayOf = (r) => (r.shippedAt ? Math.min(Math.max((Date.now() - r.shippedAt) / DAY, 0), 7) : 0);
const canShip = (r) => r.status === "draft" || r.status === "changes";
const SHIP_STEPS = ["ship-who", "ship-links", "ship-shot", "ship-about", "ship-go"];
const SHIP = "reship-ship";
const looksLikeRepo = (u) => /^https?:\/\/(www\.)?(github\.com|gitlab\.com|codeberg\.org|bitbucket\.org)\/[^/]+\/[^/]+/i.test(u || "");
const $ = (root, sel) => root.querySelector(sel);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const arrow = '<svg aria-hidden="true"><use href="#arrow" /></svg>';
const validUrl = (v) => {
  try {
    const u = new URL(String(v).trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
};
const withScheme = (v) => {
  const t = String(v || "").trim();
  return t && !/^[a-z]+:\/\//i.test(t) ? `https://${t}` : t;
};
const host = (v) => {
  try {
    const u = new URL(v);
    return (u.host + u.pathname).replace(/\/$/, "");
  } catch {
    return v;
  }
};
const store = {
  get(k, d) {
    try {
      return JSON.parse(localStorage.getItem(k)) ?? d;
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  },
};

// A tracking number for the label, fixed per draft.
function trackingId(d) {
  if (!d.tracking) {
    const a = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    d.tracking = "RS-" + Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => a[b % a.length]).join("");
  }
  return d.tracking;
}
// Bars drawn from the tracking number, so each label carries its own.
function barcode(seed) {
  let x = 0, h = 7;
  const bars = [];
  for (const ch of seed.repeat(2)) {
    h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    for (let i = 0; i < 2; i++) {
      const bar = 1 + ((h >> (i * 4)) & 1);
      bars.push(`<rect x="${x}" width="${bar}" height="40"/>`);
      x += bar + 1 + ((h >> (i * 4 + 1)) & 3);
    }
  }
  return `<svg class="sl-code" viewBox="0 0 ${x} 40" preserveAspectRatio="none" aria-hidden="true">${bars.join("")}</svg>`;
}

export function createDesk(desk, { getUser, isClosed = () => false, onLayout, onEscape }) {
  const modal = $(desk, "#modal");
  let draft = store.get(DRAFT, {});
  let reships = [];
  let current = null;
  let busy = false;

  const save = () => {
    store.set(DRAFT, draft);
    syncReset(false);
  };
  const answered = {
    program: () => !!String(draft.program || "").trim(),
    project: () => !!String(draft.project || "").trim() && validUrl(draft.projectUrl),
    // Picked projects, or "Do this later": it can be linked from home.
    hackatime: () => (Array.isArray(draft.hackatime) && draft.hackatime.length > 0) || !!draft.htLater,
    hours: () => draft.hours >= 0.25 && draft.hours <= 1000 && Number.isInteger(draft.hours * 4),
    wish: () => !!String(draft.wish || "").trim() && (!draft.wishUrl || validUrl(draft.wishUrl)),
  };
  const complete = () => QUESTIONS.every((q) => answered[q]());
  // Someone with reships, or who has been through the intro, has a dashboard
  // to go back to: the first page of a new reship (or of a replayed intro)
  // leads there. Straight after walking the intro, the program page still
  // goes back to it.
  let walkedIntro = false;
  const hasHome = () => !!getUser() && (reships.length > 0 || store.get(SEEN, false));
  const backHome = (id) => hasHome() && (id === "guarantee" || (id === "program" && !walkedIntro));
  const firstOpen = () => QUESTIONS.find((q) => !answered[q]()) || "label";

  // ---------- Views ----------
  // Switching between the dashboard and a flow eases the new one in, so
  // opening a reship (or shipping one) never just snaps.
  let entering = false;
  function view(name) {
    const was = desk.dataset.view;
    desk.dataset.view = name;
    if (was !== name && (name === "flow" || name === "home") && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      // A flow starts on a clean card: no stale page to slide away.
      if (name === "flow") (entering = true), modal.replaceChildren();
      $(desk, `.${name}`)?.animate(
        [
          { opacity: 0, transform: "translateY(14px) scale(0.985)", filter: "blur(4px)" },
          { opacity: 1, transform: "none", filter: "blur(0)" },
        ],
        { duration: 480, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
      );
    }
    onLayout?.();
    if (name === "home") (afterLink = null), store.set(HAS_RESHIPS, reships.length > 0), renderHome();
    syncReset();
  }

  // ---------- Start over ----------
  // Clears the label for a new project. With answers on it, the first press
  // asks and the second clears, so a stray click never wipes anything.
  var reset = $(desk, "#start-over");
  const resetLabel = $(reset, "span");
  let resetArmed = 0;
  const hasAnswers = () => QUESTIONS.some((q) => draft[q] != null && draft[q] !== "" && !(Array.isArray(draft[q]) && !draft[q].length));
  function syncReset(disarm = true) {
    if (!reset) return;
    const done = current === "done";
    reset.hidden = desk.dataset.view !== "flow" || !(hasAnswers() || done);
    // Back to the dashboard from a flow, once there is one (not in first-time onboarding).
    if (toDashboard) toDashboard.hidden = desk.dataset.view !== "flow" || !hasHome();
    if (disarm) disarmReset(done ? "New project" : "Start over");
  }
  function disarmReset(label = current === "done" ? "New project" : "Start over") {
    clearTimeout(resetArmed);
    resetArmed = 0;
    reset.classList.remove("is-armed");
    resetLabel.textContent = label;
  }
  function startOver() {
    if (hasAnswers() && !resetArmed) {
      sound.tick();
      reset.classList.add("is-armed");
      resetLabel.textContent = "Clear answers?";
      resetArmed = setTimeout(() => disarmReset(), 3500);
      return;
    }
    disarmReset();
    startNew();
  }
  reset.addEventListener("click", startOver);
  var toDashboard = $(desk, "#to-dashboard");
  toDashboard?.addEventListener("click", () => {
    sound.tick();
    view("home");
  });
  function startNew() {
    sound.tick();
    walkedIntro = false;
    draft = {};
    save();
    view("flow");
    show("program");
  }
  desk.addEventListener("click", (e) => {
    if (e.target.closest("[data-action=new]")) startNew();
    const shipBtn = e.target.closest("[data-action=ship]");
    if (shipBtn) {
      const r = reships.find((x) => x.id === shipBtn.dataset.id);
      if (r) sound.tick(), startShip(r);
      return;
    }
    // A card opens its details: the Details button, or anywhere on the card
    // that isn't a control of its own.
    const card = e.target.closest(".reship-card");
    const details = e.target.closest("[data-action=details]") || (card && !e.target.closest("button, a") && card);
    if (details) {
      const r = reships.find((x) => x.id === details.dataset.id);
      if (!r) return;
      sound.tick();
      view("flow");
      show("details", { data: r });
      return;
    }
    const link = e.target.closest("[data-action=link]");
    if (link) {
      const r = reships.find((x) => x.id === link.dataset.id);
      if (!r) return;
      sound.tick();
      if (getUser()) loadHackatime();
      view("flow");
      show("link", { data: r });
    }
  });

  // ---------- Keyboard ----------
  // Enter moves on (each page is a form), Esc goes back a page and, from the
  // first page or home, closes the box. N starts a new reship from home. The
  // program picker handles its own arrows, Enter and Esc first.
  const typing = (t) => t.matches?.("input, textarea, select, [contenteditable]");
  document.addEventListener("keydown", (e) => {
    if (desk.hidden || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const home = desk.dataset.view === "home";
    if (e.key === "Escape") {
      e.preventDefault();
      const back = !home && $(modal, ".modal-back");
      if (back) back.click();
      else onEscape?.();
      return;
    }
    if (typing(e.target)) return;
    if ((e.key === "r" || e.key === "R") && !e.shiftKey && !reset.hidden) {
      e.preventDefault();
      reset.focus({ preventScroll: true });
      return startOver();
    }
    // Enter from anywhere on the page (fields submit on their own).
    const go = !home && $(modal, ".modal-go");
    if (e.key === "Enter" && go && !e.target.closest("button, a")) {
      e.preventDefault();
      if (!go.disabled) go.click();
      return;
    }
    if (home && (e.key === "n" || e.key === "N")) {
      e.preventDefault();
      return startNew();
    }
  });

  // The modal's dithered contact shadow is drawn for its width.
  new ResizeObserver(() => {
    if (modal.offsetWidth) modal.style.setProperty("--shadow", shadow(modal.offsetWidth + 64));
  }).observe(modal);

  // ---------- The modal sequence ----------
  // A step gives a title and body; bind() wires its fields, next() overrides
  // where the primary button goes.
  const steps = {
    // While onboarding is closed (RESHIP_CLOSED on the server), the box opens
    // onto this and nothing else.
    soon: () => ({
      title: "Coming soon",
      body: `<p>Reship isn’t open yet. We’re building it in the open, so you can follow along on GitHub.</p>`,
      primary: "See it on GitHub",
      back: false,
      valid: () => true,
      next: () => window.open("https://github.com/hackclub/reship", "_blank", "noopener"),
    }),
    // Everyone signs in before anything else, so the intro, the label and
    // shipping all happen as someone Reship already knows.
    signin: () => ({
      title: "Sign in with Hack Club",
      body: `<p>Reship keeps your labels and pays out your projects through your Hack Club account.</p>
        <p class="modal-aside">You’ll sign in on Hack Club Auth, then come straight back here.</p>`,
      primary: "Sign in",
      back: false,
      valid: () => true,
      next: () => location.assign("/auth/login?next=/dashboard"),
    }),
    guarantee: () => ({
      title: "Stuck in another program’s queue?",
      body: `<p>Bring the project here instead. We review it and fulfill your reward within <b>7 days</b> of you submitting.</p>`,
    }),
    rate: () => ({
      title: "$5 for every hour we review",
      body: `<p>It goes toward whatever you want. Twenty reviewed hours is $100.</p>
        <p class="modal-aside">Shipping takes its own time, after the 7 days.</p>`,
    }),
    ask: () => ({
      title: "Five steps, then you’re done",
      body: `<ol class="modal-list">
          <li>Which program it’s stuck in</li>
          <li>The project, and a link to it</li>
          <li>Connect Hackatime</li>
          <li>How many hours went in</li>
          <li>What you want for it</li>
        </ol>`,
      primary: "Start",
    }),
    program: () => ({
      title: "Which program is it stuck in?",
      hint: `<span class="modal-keys" aria-hidden="true">${glyph("M3 7.25 6 4.25l3 3")}${glyph("M3 4.75l3 3 3-3")}<span>to move</span></span>`,
      body: `<label class="field"><span>Search programs</span>
          <input id="pp-input" name="program" type="text" role="combobox" aria-expanded="true" aria-controls="pp-list"
            aria-autocomplete="list" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="next"
            maxlength="${MAX_PROGRAM}" value="${esc(draft.program)}" /></label>
        <div class="picker">
          <div class="pp-tools">
            <span class="pp-count" aria-live="polite"></span>
            <button type="button" class="pp-toggle" aria-pressed="false" aria-controls="pp-list">
              <span class="pp-switch" aria-hidden="true"></span>Running only</button>
          </div>
          <div class="pp-list" id="pp-list" role="listbox" aria-label="Programs"></div>
          <p class="modal-aside pp-note" hidden>The program list didn’t load. Type the name instead.</p>
        </div>`,
      bind: bindPicker,
      ...(backHome("program") && { later: () => show("guarantee", { dir: -1 }), laterLabel: "Replay the intro" }),
    }),
    project: () => ({
      title: "What did you build?",
      body: `<label class="field"><span>Project name</span>
          <input name="project" autocomplete="off" maxlength="120" value="${esc(draft.project)}" /></label>
        <label class="field"><span>Link we can review</span>
          <input name="projectUrl" inputmode="url" autocomplete="url" placeholder="github.com/you/project" value="${esc(draft.projectUrl)}" /></label>`,
      bind(root, sync) {
        const [name, url] = root.querySelectorAll("input");
        name.addEventListener("input", () => ((draft.project = name.value), sync()));
        url.addEventListener("input", () => ((draft.projectUrl = withScheme(url.value)), sync()));
      },
    }),
    hackatime: () => hackatimeStep(),
    link: (r) => hackatimeStep(r),
    hours: () => {
      const tracked = trackedSeconds();
      return {
        title: "How many hours went into it?",
        body: `${tracked != null
            ? `<p class="ht-tracked"><span>Hackatime tracked</span><b>${esc(fmtHours(htHours(tracked)))}</b><span>on ${esc(draft.hackatime.join(", "))}</span></p>`
            : ""}
          <label class="field field-hours"><span>Your estimate</span>
          <input name="hours" type="number" inputmode="decimal" min="0.25" max="1000" step="0.25" value="${draft.hours ?? ""}" /></label>
          <p class="modal-aside" aria-live="polite"></p>`,
        bind(root, sync) {
          const input = $(root, "input");
          const out = $(root, ".modal-aside");
          const update = () => {
            draft.hours = input.value === "" ? undefined : Number(input.value);
            out.innerHTML = answered.hours()
              ? `Up to <b>${money.format(draft.hours * RATE)}</b> toward your reward. Reviewers check it against Hackatime.`
              : input.value
                ? "Use quarter hours, from 0.25 to 1000."
                : "Every reviewed hour is $5.";
            sync();
          };
          input.addEventListener("input", update);
          update();
        },
      };
    },
    wish: () => ({
      title: "What do you want for it?",
      body: `<label class="field"><span>The thing you want</span>
          <input name="wish" autocomplete="off" maxlength="200" value="${esc(draft.wish)}" /></label>
        <label class="field"><span>Link to it <i>optional</i></span>
          <input name="wishUrl" inputmode="url" autocomplete="off" value="${esc(draft.wishUrl)}" /></label>`,
      bind(root, sync) {
        const [wish, url] = root.querySelectorAll("input");
        wish.addEventListener("input", () => ((draft.wish = wish.value), sync()));
        url.addEventListener("input", () => ((draft.wishUrl = withScheme(url.value)), sync()));
      },
    }),
    label: () => {
      const user = getUser();
      return {
        title: "Your shipping label",
        wide: true,
        body: `${shippingLabel(draft, trackingId(draft), user, trackedSeconds() == null ? null : htHours(trackedSeconds()))}
          <p class="modal-aside">Save it, then ship it when you’re ready: shipping asks for the code, a playable link and a screenshot.${user ? "" : " You’ll sign in with Hack Club, then come straight back."}</p>
          <p class="modal-error" role="alert" hidden></p>`,
        primary: user ? "Save label" : "Sign in to save",
        next: () => (getUser() ? submit() : signIn()),
      };
    },
    done: (r) => ({
      title: "Label saved",
      wide: true,
      body: `${shippingLabel(r, r.id, getUser(), r.trackedHours)}
        <p class="modal-aside">Ready to send it? Shipping takes one of Reship’s review slots, and your 7 days start then. It can also wait on your dashboard.</p>`,
      primary: "Ship it now",
      back: false,
      next: () => startShip(r),
      later: () => view("home"),
      laterLabel: "Ship it later",
    }),
    details: (r) => detailsStep(r),
  };

  // ---------- One reship: details, and cancelling it ----------
  function detailsStep(r) {
    const fulfilled = r.status === "fulfilled";
    const locked = r.status === "approved" || fulfilled;
    const day = Math.floor(dayOf(r));
    const full = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
    return {
      title: r.project,
      wide: true,
      back: false,
      backAction: () => view("home"),
      primary: canShip(r) ? (r.status === "changes" ? "Ship it again" : "Ship it") : "Done",
      valid: () => true,
      next: () => (canShip(r) ? startShip(r) : view("home")),
      body: `${shippingLabel(r, r.id, getUser(), r.trackedHours)}
        <dl class="rd-facts">
          <div><dt>Status</dt><dd>${esc(r.phase || stageOf(r))}${clockRuns(r) ? `, day ${day} of 7` : ""}</dd></div>
          ${r.note ? `<div><dt>Reviewer</dt><dd class="rd-note">${esc(r.note)}</dd></div>` : ""}
          ${r.approvedHours != null ? `<div><dt>Approved</dt><dd>${esc(fmtHours(r.approvedHours))}, ${money.format(r.approvedValue)}</dd></div>` : ""}
          <div><dt>${r.shippedAt ? "Shipped" : "Saved"}</dt><dd>${esc(full.format(new Date(r.shippedAt || r.createdAt)))}</dd></div>
          ${r.dueAt && clockRuns(r) ? `<div><dt>Due</dt><dd>${esc(full.format(new Date(r.dueAt)))}</dd></div>` : ""}
          ${r.codeUrl ? `<div><dt>Code</dt><dd><a href="${esc(r.codeUrl)}" target="_blank" rel="noopener">${esc(host(r.codeUrl))}</a></dd></div>` : ""}
          ${r.playableUrl ? `<div><dt>Playable</dt><dd><a href="${esc(r.playableUrl)}" target="_blank" rel="noopener">${esc(host(r.playableUrl))}</a></dd></div>` : ""}
          <div><dt>Hackatime</dt><dd>${r.hackatimeProjects?.length
            ? esc(r.hackatimeProjects.join(", "))
            : `Not linked yet <button type="button" class="modal-link" data-action="link" data-id="${esc(r.id)}">Link Hackatime</button>`}</dd></div>
          ${r.wishUrl ? `<div><dt>Reward link</dt><dd><a href="${esc(r.wishUrl)}" target="_blank" rel="noopener">${esc(host(r.wishUrl))}</a></dd></div>` : ""}
        </dl>
        ${locked
          ? `<p class="modal-aside">${fulfilled ? "Fulfilled reships stay on record." : "Approved: your reward is on its way."}</p>`
          : `<div class="rd-cancel">
              <p class="modal-aside">Changed your mind? Cancelling ${r.status === "draft" ? "deletes this label" : "withdraws it from review and deletes it"}.</p>
              <button type="button" class="rd-delete">Cancel and delete</button>
            </div>`}
        <p class="modal-error" role="alert" hidden></p>`,
      bind(root) {
        const del = $(root, ".rd-delete");
        if (!del) return;
        // First press asks, second deletes, like Start over.
        let armed = 0;
        const disarm = () => {
          clearTimeout(armed);
          armed = 0;
          del.classList.remove("is-armed");
          del.textContent = "Cancel and delete";
        };
        del.addEventListener("click", () => {
          if (busy) return;
          if (!armed) {
            sound.tick();
            del.classList.add("is-armed");
            del.textContent = "Press again to delete";
            armed = setTimeout(disarm, 3500);
            return;
          }
          disarm();
          deleteReship(r, root, del);
        });
      },
    };
  }
  async function deleteReship(r, root, del) {
    busy = true;
    del.disabled = true;
    del.textContent = "Deleting…";
    try {
      const res = await fetch(`/api/reships/${encodeURIComponent(r.id)}`, { method: "DELETE", credentials: "same-origin" });
      const data = await res.json().catch(() => ({}));
      // Already gone counts as done.
      if (!res.ok && res.status !== 404) throw new Error(data.error || "Couldn’t cancel this reship.");
      reships = reships.filter((x) => x.id !== r.id);
      busy = false;
      sound.press();
      view("home");
    } catch (err) {
      busy = false;
      del.disabled = false;
      del.textContent = "Cancel and delete";
      const e = $(root, ".modal-error");
      e.hidden = false;
      e.textContent = err.message;
    }
  }

  // ---------- Shipping ----------
  // The answers live in localStorage (one reship at a time), so a trip to
  // Hack Club Auth (to pick up changed details) loses nothing.
  let ship = store.get(SHIP, null);
  const saveShip = () => store.set(SHIP, ship);
  // { identity, missing, blocked, nameIssue } from /api/identity (what the
  // last sign-in shared); null until loaded.
  let who = null;
  let slots = null;
  const loadWho = () =>
    fetch("/api/identity", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : { identity: null }))
      .catch(() => ({ identity: null, error: true }))
      .then((d) => (who = d));
  const loadSlots = () =>
    fetch("/api/slots", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((d) => (slots = d));
  const shipFor = (r) => reships.find((x) => x.id === r.id) || r;
  function startShip(r) {
    if (!ship || ship.id !== r.id)
      ship = {
        id: r.id,
        codeUrl: r.codeUrl || (looksLikeRepo(r.projectUrl) ? r.projectUrl : ""),
        playableUrl: r.playableUrl || (r.projectUrl && !looksLikeRepo(r.projectUrl) ? r.projectUrl : ""),
        description: r.description || "",
        screenshot: r.screenshot ? r.screenshot.split("/").pop() : null,
      };
    saveShip();
    loadSlots();
    // Ask Hack Club Auth first, so the card opens on the right page instead of
    // a "checking" placeholder that jumps a moment later.
    const go = () => (view("flow"), show("ship-who", { data: r }));
    who = null;
    Promise.race([loadWho(), new Promise((ok) => setTimeout(ok, 600))]).then(go);
  }
  // Signing in again re-reads the details from Hack Club Auth, then carries
  // on shipping.
  const consent = (r) => {
    store.set("reship-ship-resume", r.id);
    location.assign("/auth/login?next=/dashboard");
  };
  const hcaLink = '<a href="https://auth.hackclub.com" target="_blank" rel="noopener">Hack Club Auth</a>';
  const MISSING = { email: "email", name: "first and last name", slack: "Slack account", birthday: "birthday", address: "mailing address" };
  const listOf = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

  function shipWho(r) {
    const out = { title: "Your details from Hack Club", backAction: () => (r.status === "draft" ? view("home") : show("details", { dir: -1, data: r })) };
    if (!who)
      return { ...out, body: `<p class="modal-aside ht-wait">Checking your Hack Club account…</p>`, valid: () => false, bind: () => loadWho().then(() => current === "ship-who" && show("ship-who", { dir: 0, data: r })) };
    // Only a session from before sign-in asked for everything gets here.
    if (!who.identity)
      return {
        ...out,
        title: "Sign in once more",
        body: `<p>Reship now reads your mailing address and birthday when you sign in, and this session started before that. Sign in again on ${hcaLink} and you’re straight back here.</p>`,
        primary: "Sign in again",
        valid: () => true,
        next: () => consent(r),
      };
    if (who.blocked)
      return {
        ...out,
        title: who.blocked === "ineligible" ? "Reship can’t take this one" : "Verify your identity first",
        body:
          who.blocked === "ineligible"
            ? `<p>Hack Club Auth says your account isn’t eligible for YSWS programs, so Reship can’t pay out for it. If that’s wrong, ask in #identity-help on Slack.</p>`
            : `<p>YSWS payouts need a verified identity. Finish verifying on ${hcaLink} (it usually takes a day or two), then check again.</p>`,
        primary: "Check again",
        valid: () => who.blocked !== "ineligible",
        next: () => consent(r),
      };
    if (who.missing.length)
      return {
        ...out,
        title: "A few details are missing",
        body: `<p>Your Hack Club account has no ${esc(listOf(who.missing.map((m) => MISSING[m] || m)))}. Add ${who.missing.length > 1 ? "them" : "it"} on ${hcaLink}, then check again.</p>`,
        primary: "Check again",
        valid: () => true,
        next: () => consent(r),
      };
    if (who.nameIssue)
      return {
        ...out,
        title: "Your full name, please",
        body:
          who.nameIssue === "initial"
            ? `<p>Your last name on ${hcaLink} is only an initial (${esc(who.identity.familyName)}). The YSWS database needs your full last name. Preferred names are fine. Update it there, then check again.</p>`
            : `<p>Your name on ${hcaLink} (${esc(`${who.identity.givenName} ${who.identity.familyName}`)}) doesn’t look like a real first and last name, which the YSWS database needs. Preferred names are fine. Update it there, then check again.</p>`,
        primary: "Check again",
        valid: () => true,
        next: () => consent(r),
      };
    const i = who.identity;
    const a = i.address || {};
    return {
      ...out,
      body: `<dl class="rd-facts">
          <div><dt>Name</dt><dd>${esc(`${i.givenName} ${i.familyName}`)}</dd></div>
          <div><dt>Email</dt><dd>${esc(i.email)}</dd></div>
          <div><dt>Address</dt><dd>${[a.line1, a.line2, [a.city, a.region, a.postalCode].filter(Boolean).join(", "), a.country].filter(Boolean).map(esc).join("<br />")}</dd></div>
          <div><dt>Birthday</dt><dd>${esc(new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(new Date(i.birthdate)))}</dd></div>
        </dl>
        <p class="modal-aside">Something wrong? Change it on ${hcaLink}, then <button type="button" class="modal-link modal-link-inline ship-recheck">check again</button>.</p>`,
      valid: () => true,
      bind: (root) => $(root, ".ship-recheck").addEventListener("click", () => consent(r)),
    };
  }

  const shipSteps = {
    "ship-who": shipWho,
    "ship-links": (r) => ({
      title: "Where can we see it?",
      body: `<label class="field"><span>Code</span>
          <input name="codeUrl" inputmode="url" autocomplete="off" placeholder="github.com/you/project" value="${esc(ship.codeUrl)}" /></label>
        <p class="modal-aside">A public repo with a README and its commit history.</p>
        <label class="field"><span>Try it out</span>
          <input name="playableUrl" inputmode="url" autocomplete="off" placeholder="you.github.io/project" value="${esc(ship.playableUrl)}" /></label>
        <p class="modal-aside">Somewhere anyone can use it without building it: a website, a download, or a video for hardware. Not a source-only release.</p>`,
      valid: () => validUrl(ship.codeUrl) && validUrl(ship.playableUrl),
      bind(root, sync) {
        const [code, play] = root.querySelectorAll("input");
        code.addEventListener("input", () => ((ship.codeUrl = withScheme(code.value)), saveShip(), sync()));
        play.addEventListener("input", () => ((ship.playableUrl = withScheme(play.value)), saveShip(), sync()));
      },
    }),
    "ship-shot": (r) => ({
      title: "A screenshot of it",
      body: `<label class="shot${ship.screenshot ? " has-shot" : ""}">
          <input type="file" accept="image/png,image/jpeg,image/webp" />
          ${ship.screenshot ? `<img src="/media/${esc(ship.screenshot)}" alt="Your screenshot" />` : ""}
          <span class="shot-cta">${ship.screenshot ? "Choose another" : "Choose an image, or drop it here"}</span>
        </label>
        <p class="modal-aside shot-note" aria-live="polite">PNG, JPEG or WebP, up to 5 MB. Show it running; no GIFs.</p>`,
      valid: () => !!ship.screenshot && !busy,
      bind(root, sync) {
        const zone = $(root, ".shot");
        const input = $(root, "input");
        const note = $(root, ".shot-note");
        const upload = async (file) => {
          if (!file) return;
          if (file.size > 5 * 1024 * 1024) return void ((note.textContent = "That image is over 5 MB."), note.classList.add("modal-error"));
          busy = true;
          sync();
          note.classList.remove("modal-error");
          note.textContent = "Uploading…";
          try {
            const res = await fetch("/api/screenshots", { method: "POST", credentials: "same-origin", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
            const d = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(d.error || "Couldn’t upload that image.");
            ship.screenshot = d.id;
            saveShip();
            busy = false;
            sound.tick();
            show("ship-shot", { dir: 0, data: r });
          } catch (err) {
            busy = false;
            note.textContent = err.message;
            note.classList.add("modal-error");
            sync();
          }
        };
        input.addEventListener("change", () => upload(input.files[0]));
        zone.addEventListener("dragover", (e) => (e.preventDefault(), zone.classList.add("is-over")));
        zone.addEventListener("dragleave", () => zone.classList.remove("is-over"));
        zone.addEventListener("drop", (e) => {
          e.preventDefault();
          zone.classList.remove("is-over");
          upload(e.dataTransfer.files[0]);
        });
      },
    }),
    "ship-about": (r) => {
      const cur = shipFor(r);
      const linked = cur.hackatimeProjects?.length > 0;
      return {
        title: "What does it do?",
        body: `<label class="field"><span>Description</span>
            <textarea name="description" rows="4" maxlength="2000" placeholder="What it is, what it’s built with, and the parts you’re proudest of.">${esc(ship.description)}</textarea></label>
          ${linked
            ? `<p class="modal-aside">Hackatime: ${esc(cur.hackatimeProjects.join(", "))}${cur.trackedHours != null ? `, ${esc(fmtHours(cur.trackedHours))} tracked` : ""}.</p>`
            : `<p class="modal-aside rc-ht is-missing"><span>Reviewers check your hours on Hackatime, so link it before shipping.</span>
                <button type="button" class="modal-link ship-link-ht">Link Hackatime</button></p>`}`,
        valid: () => !!ship.description.trim() && linked,
        bind(root, sync) {
          const area = $(root, "textarea");
          area.addEventListener("input", () => ((ship.description = area.value), saveShip(), sync()));
          $(root, ".ship-link-ht")?.addEventListener("click", () => {
            sound.tick();
            afterLink = (updated) => show("ship-about", { dir: 0, data: updated });
            loadHackatime();
            show("link", { data: cur });
          });
        },
      };
    },
    "ship-go": (r) => {
      const again = r.status === "changes";
      const open = again || (slots && slots.free > 0);
      const due = dateFmt.format(new Date(Date.now() + 7 * DAY));
      return {
        title: again ? "Ship it again" : "Ready to ship",
        wide: true,
        body: `${shippingLabel(shipFor(r), r.id, who?.identity?.name ? { ...getUser(), name: who.identity.name } : getUser(), shipFor(r).trackedHours)}
          <p class="modal-aside ship-slots">${
            !slots && !again
              ? "Checking for a free slot…"
              : open
                ? `${again ? "It keeps its slot." : "A review slot is open."} Reviewed and fulfilled by <b>${due}</b>.`
                : `All ${slots.slots} review slots are taken. You’ll be <b>#${slots.queued + 1}</b> in line, and your 7 days start when a slot opens.`
          }</p>
          <p class="modal-error" role="alert" hidden></p>`,
        primary: open || !slots ? (again ? "Ship it again" : "Ship it") : "Join the line",
        valid: () => !!slots || again,
        bind: () => {
          if (!slots && !again) loadSlots().then(() => current === "ship-go" && show("ship-go", { dir: 0, data: r }));
        },
        next: () => doShip(r),
      };
    },
    shipped: (r) => ({
      title: r.status === "queued" ? "You’re in line" : "Shipped",
      body:
        r.status === "queued"
          ? `<p>You’re <b>#${r.position || 1}</b> for the next review slot. When one opens, review starts and your 7 days begin. Your dashboard shows where you stand.</p>`
          : `<p>It’s with the reviewers now. You’ll hear back by <b>${dateFmt.format(new Date(r.dueAt))}</b>, and your dashboard shows each step.</p>`,
      primary: "See your reships",
      back: false,
      next: () => view("home"),
    }),
  };
  Object.assign(steps, shipSteps);

  async function doShip(r) {
    busy = true;
    const go = $(modal, ".modal-go");
    const label = $(go, "span");
    const was = label.textContent;
    go.disabled = true;
    label.textContent = "Shipping…";
    try {
      const res = await fetch(`/api/reships/${encodeURIComponent(r.id)}/ship`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ codeUrl: ship.codeUrl, playableUrl: ship.playableUrl, description: ship.description.trim(), screenshot: ship.screenshot }),
      });
      const d = await res.json().catch(() => ({}));
      busy = false;
      if (d.code === "consent" || d.code === "missing" || d.code === "unverified" || d.code === "ineligible") return (who = null), show("ship-who", { dir: -1, data: r });
      if (d.code === "hackatime") return show("ship-about", { dir: -1, data: r });
      if (!res.ok) throw new Error(d.fields ? `Check the ${d.fields.join(", ")} and try again.` : d.error || "Couldn’t ship it.");
      reships = reships.map((x) => (x.id === r.id ? d.reship : x));
      ship = null;
      saveShip();
      sound.stamp(false);
      show("shipped", { data: d.reship });
    } catch (err) {
      busy = false;
      go.disabled = false;
      label.textContent = was;
      const e = $(modal, ".modal-error");
      e.hidden = false;
      e.textContent = err.message;
    }
  }

  // ---------- Hackatime ----------
  // Seconds Hackatime tracked on the picked projects, or null if unknown.
  function trackedSeconds(names = draft.hackatime) {
    if (!ht?.projects || !names?.length) return null;
    const picked = ht.projects.filter((p) => names.includes(p.name));
    return picked.length ? picked.reduce((t, p) => t + p.seconds, 0) : null;
  }
  function connectHackatime(linkId) {
    // Signed out, the server sends them through Hack Club sign-in first.
    if (linkId) draft.linkAfter = linkId;
    else draft.resume = true;
    save();
    location.assign("/auth/hackatime?next=/dashboard");
  }
  const htLink = '<a href="https://hackatime.hackclub.com" target="_blank" rel="noopener">Hackatime</a>';
  // One step, two uses: in the flow (picks go on the draft) and from a home
  // card (r: a submitted reship with no Hackatime yet; picks are saved to it).
  function hackatimeStep(r) {
    const here = r ? "link" : "hackatime";
    const sel = r ? (linkSel[r.id] ??= { hackatime: [] }) : draft;
    const again = () => ((ht = null), loadHackatime(true), show(here, { dir: 0, data: r }));
    // Every state can be put off: the flow moves on, a card goes back home.
    const later = r
      ? { back: false, backAction: () => (afterLink ? afterLink(r) : view("home")) }
      : { later: () => ((draft.hackatime = []), (draft.htLater = true), save(), show("hours")) };
    const why = `<p>We check every project’s hours against ${htLink}, the coding-time tracker Hack Club runs. Reship only reads your projects and their time.</p>`;
    const title = r ? `Link Hackatime to ${r.project}` : "Connect Hackatime";
    if (!getUser())
      return {
        ...later,
        title,
        body: `${why}<p class="modal-aside">You’ll sign in with Hack Club, approve Hackatime, then come straight back. Your answers are saved.</p>`,
        primary: "Sign in and connect",
        valid: () => true,
        next: () => connectHackatime(r?.id),
      };
    if (!ht)
      return {
        ...later,
        title,
        body: `<p class="modal-aside ht-wait">Checking Hackatime…</p>`,
        valid: () => false,
        bind: () => loadHackatime().then(() => current === here && show(here, { dir: 0, data: r })),
      };
    if (!ht.configured)
      return {
        ...later,
        title,
        body: `${why}<p class="modal-error">Hackatime isn’t set up on this server yet. You can link it once it is.</p>`,
        valid: () => false,
      };
    if (!ht.connected)
      return {
        ...later,
        title,
        body: `${why}${ht.reason && ht.reason !== "Connect Hackatime first." ? `<p class="modal-error">${esc(ht.reason)}</p>` : ""}
          <p class="modal-aside">New to Hackatime? It sets you up first, then press Connect again.</p>`,
        primary: "Connect Hackatime",
        valid: () => true,
        next: () => connectHackatime(r?.id),
      };
    if (ht.error)
      return {
        ...later,
        title: "Hackatime didn’t answer",
        body: `<p class="modal-error">${esc(ht.error)}</p>`,
        primary: "Try again",
        valid: () => true,
        next: again,
      };
    if (!ht.projects.length)
      return {
        ...later,
        title: "No tracked time yet",
        body: `<p>Hackatime is connected but hasn’t tracked any coding. Install it in your editor from ${htLink}, work on the project, then check again.</p>`,
        primary: "Check again",
        valid: () => true,
        next: again,
      };
    return {
      ...later,
      ...(r && {
        primary: "Link projects",
        valid: () => sel.hackatime.length > 0,
        next: () => linkReship(r, sel.hackatime),
      }),
      title: r ? `Where did Hackatime track ${r.project}?` : "Where did Hackatime track it?",
      hint: `<span class="modal-keys" aria-hidden="true">${glyph("M3 7.25 6 4.25l3 3")}${glyph("M3 4.75l3 3 3-3")}<span>Space picks</span></span>`,
      body: `<p class="modal-aside">Pick every project name the work was tracked under.</p>
        <div class="ht-list" role="group" aria-label="Hackatime projects">
          ${ht.projects
            .map(
              (p, i) => `<label class="ht-opt">
                <input type="checkbox" value="${esc(p.name)}" ${sel.hackatime?.includes(p.name) ? "checked" : ""} />
                <span class="ht-box" aria-hidden="true">${check}</span>
                <span class="ht-name">${esc(p.name)}</span>
                <span class="ht-meta">${esc(htTime(p.seconds))}${p.lastHeartbeat ? `<span class="ht-ago"> · ${esc(ago(p.lastHeartbeat))}</span>` : ""}</span>
              </label>`,
            )
            .join("")}
        </div>
        <p class="modal-aside ht-foot"><span class="ht-sum" aria-live="polite"></span>
          <button type="button" class="modal-link ht-disconnect">Disconnect</button></p>`,
      bind(root, sync) {
        // Nothing picked yet: start on the one named like the project.
        if (!sel.hackatime?.length) {
          const name = compact((r || draft).project || "").text;
          const same = name && ht.projects.find((p) => compact(p.name).text === name);
          sel.hackatime = same ? [same.name] : [];
          if (same) root.querySelector(`input[value="${CSS.escape(same.name)}"]`).checked = true;
        }
        const boxes = [...root.querySelectorAll(".ht-opt input")];
        const sum = $(root, ".ht-sum");
        const update = () => {
          sel.hackatime = boxes.filter((b) => b.checked).map((b) => b.value);
          if (!r && sel.hackatime.length) delete draft.htLater;
          const t = trackedSeconds(sel.hackatime);
          const n = sel.hackatime.length;
          sum.textContent = t == null ? "Nothing picked yet." : `${htTime(t)} tracked across ${n} ${n === 1 ? "project" : "projects"}.`;
          sync();
        };
        root.addEventListener("change", (e) => {
          if (e.target.matches(".ht-opt input")) sound.tick(), update();
        });
        // Arrows move between projects; Enter moves on once one is picked.
        $(root, ".ht-list").addEventListener("keydown", (e) => {
          const i = boxes.indexOf(e.target);
          if (i < 0) return;
          const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: boxes.length - 1 }[e.key];
          if (to != null) {
            e.preventDefault();
            boxes[Math.max(0, Math.min(boxes.length - 1, to))].focus();
          } else if (e.key === "Enter") {
            e.preventDefault();
            root.requestSubmit();
          }
        });
        $(root, ".ht-disconnect").addEventListener("click", async () => {
          await fetch("/api/hackatime", { method: "DELETE", credentials: "same-origin" }).catch(() => {});
          sel.hackatime = [];
          save();
          ht = { configured: true, connected: false };
          htReq = Promise.resolve(ht);
          show(here, { dir: 0, data: r });
        });
        update();
      },
    };
  }

  const linkSel = {};
  // Where linking Hackatime to a saved reship returns to (the ship flow), or home.
  let afterLink = null;
  async function linkReship(r, names) {
    busy = true;
    const go = $(modal, ".modal-go");
    go.disabled = true;
    $(go, "span").textContent = "Linking…";
    try {
      const res = await fetch(`/api/reships/${encodeURIComponent(r.id)}/hackatime`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ hackatimeProjects: names }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn’t link Hackatime.");
      reships = reships.map((x) => (x.id === r.id ? data.reship : x));
      delete linkSel[r.id];
      busy = false;
      sound.stamp(false);
      const then = afterLink;
      afterLink = null;
      then ? then(data.reship) : view("home");
    } catch (err) {
      busy = false;
      go.disabled = false;
      $(go, "span").textContent = "Link projects";
      let e = $(modal, ".modal-error");
      if (!e) $(modal, ".modal-body").insertAdjacentHTML("beforeend", '<p class="modal-error" role="alert"></p>');
      $(modal, ".modal-error").textContent = err.message;
    }
  }

  // ---------- Program picker ----------
  // A combobox: the field keeps focus, ↑/↓ move the active option, Enter
  // picks it and moves on, Esc clears the search before it goes back.
  function bindPicker(root, sync) {
    const input = $(root, "#pp-input");
    const list = $(root, "#pp-list");
    const note = $(root, ".pp-note");
    const live = $(root, ".pp-count");
    const toggle = $(root, ".pp-toggle");
    let opts = [];
    let active = 0;
    // The field still shows the current pick until it's edited; Enter then
    // just moves on.
    let dirty = false;

    const placeholder = (pool) =>
      (pool?.length ? pool.slice(0, 3).map((p) => p.name).join(", ") : "Haven, Terra, Blueprint") + "…";
    const icon = (p) => {
      const letter = esc([...p.name][0].toUpperCase());
      return /^https:\/\//.test(p.icon || "")
        ? `<span class="pp-icon" data-letter="${letter}"><img src="${esc(p.icon)}" alt="" loading="lazy" referrerpolicy="no-referrer" /></span>`
        : `<span class="pp-icon is-mono">${letter}</span>`;
    };
    const row = (o, i) =>
      `<div class="pp-opt${o.custom ? " is-custom" : ""}" role="option" id="pp-opt-${i}" aria-selected="false">
        ${o.custom ? `<span class="pp-icon is-plus">${plus}</span>` : icon(o.p)}
        <span class="pp-name">${o.html}</span>
        ${o.p?.active ? `<span class="pp-meta">Running</span>` : ""}${check}
      </div>`;

    function render() {
      const q = input.value.trim().slice(0, MAX_PROGRAM);
      const pool = programs && runningOnly ? programs.filter((p) => p.active) : programs;
      const hits = pool ? searchPrograms(pool, q) : null;
      opts = pool
        ? hits
          ? hits.map((h) => ({ value: h.p.name, p: h.p, html: highlight(h) }))
          : pool.slice(0, TOP).map((p) => ({ value: p.name, p, html: esc(p.name) }))
        : [];
      // Anything typed that isn't a program's name can still be used as-is.
      const qKey = compact(q).text;
      if (q && !(pool || []).some((p) => p.key.text === qKey))
        opts.push({ value: q, custom: true, html: `Use “<b>${esc(q)}</b>”` });
      const picker = root.querySelector(".picker");
      picker.classList.toggle("is-offline", programs === null);
      picker.classList.toggle("is-running", runningOnly);
      toggle.setAttribute("aria-pressed", String(runningOnly));
      toggle.hidden = !programs;
      note.hidden = programs !== null;
      input.placeholder = placeholder(pool);
      list.innerHTML = opts.map(row).join("");
      list.scrollTop = 0;
      const n = opts.filter((o) => !o.custom).length;
      const kind = runningOnly ? "running" : n === 1 ? "program" : "programs";
      live.textContent =
        programs === undefined
          ? "Loading programs"
          : programs === null
            ? ""
            : q
              ? n ? `${n} ${kind}` : runningOnly ? "No running programs match" : "No programs match"
              : `${pool.length} ${runningOnly ? "running" : "programs"}`;
      paint();
    }
    function paint(scroll) {
      active = opts.length ? Math.min(Math.max(active, 0), opts.length - 1) : -1;
      list.querySelectorAll(".pp-opt").forEach((el, i) => {
        el.classList.toggle("is-active", i === active);
        el.setAttribute("aria-selected", String(opts[i].value === draft.program));
      });
      const el = active >= 0 && $(list, `#pp-opt-${active}`);
      if (el) input.setAttribute("aria-activedescendant", el.id);
      else input.removeAttribute("aria-activedescendant");
      if (el && scroll) el.scrollIntoView({ block: "nearest" });
    }
    function choose(i) {
      const o = opts[i];
      if (!o) return false;
      draft.program = o.value;
      dirty = false;
      active = i;
      sound.tick();
      paint();
      sync();
      return true;
    }
    function move(to) {
      if (!opts.length) return;
      active = (to + opts.length) % opts.length;
      paint(true);
    }

    input.addEventListener("keydown", (e) => {
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (step) {
        e.preventDefault();
        move(active + step);
      } else if ((e.key === "Home" || e.key === "End") && opts.length) {
        e.preventDefault();
        move(e.key === "Home" ? 0 : opts.length - 1);
      } else if (e.key === "Enter") {
        // Handled here so the form doesn't also submit on its own.
        e.preventDefault();
        if ((!dirty && answered.program()) || choose(active)) root.requestSubmit();
      } else if (e.key === "Escape" && input.value) {
        e.preventDefault();
        input.value = "";
        dirty = true;
        active = 0;
        render();
      }
    });
    input.addEventListener("input", () => {
      dirty = true;
      active = 0;
      render();
    });
    input.addEventListener("focus", () => input.select(), { once: true });
    toggle.addEventListener("mousedown", (e) => e.preventDefault());
    toggle.addEventListener("click", () => {
      runningOnly = !runningOnly;
      sound.tick();
      active = 0;
      render();
      const at = opts.findIndex((o) => o.value === draft.program);
      if (at >= 0 && !dirty) (active = at), paint(true);
    });
    // Pointer: hover moves the active option, a click picks without moving on.
    list.addEventListener("mousedown", (e) => e.preventDefault());
    list.addEventListener("pointermove", (e) => {
      const el = e.target.closest(".pp-opt");
      const i = el ? +el.id.slice(7) : -1;
      if (i >= 0 && i !== active) {
        active = i;
        paint();
      }
    });
    list.addEventListener("click", (e) => {
      const el = e.target.closest(".pp-opt");
      if (el) choose(+el.id.slice(7));
    });
    // A missing or broken icon falls back to the program's first letter.
    list.addEventListener(
      "error",
      (e) => {
        const img = e.target;
        if (img.tagName !== "IMG") return;
        const tile = img.parentElement;
        tile.classList.add("is-mono");
        tile.textContent = tile.dataset.letter;
      },
      true,
    );

    // Start on the current pick, if it's in view.
    const prime = () => {
      render();
      const at = opts.findIndex((o) => o.value === draft.program);
      if (at >= 0) {
        active = at;
        paint(true);
      }
    };
    prime();
    if (programs === undefined)
      loadPrograms().then(() => {
        if (dirty) render();
        else prime();
      });
  }

  function shippingLabel(d, id, user, tracked = null) {
    const link = d.projectUrl ? `<a href="${esc(d.projectUrl)}" target="_blank" rel="noopener">${esc(host(d.projectUrl))}</a>` : "";
    return `<figure class="ship-label" aria-label="Shipping label ${esc(id)}">
        <div class="sl-head"><img class="sl-mark" src="${logoOutline}" alt="Reship" width="60" height="24" /><span>7-day review</span></div>
        <div class="sl-route">
          <div><span>From</span><b>${esc(d.program)}</b></div>
          <div><span>To</span><b>${esc(user?.name || "You")}</b></div>
        </div>
        <dl class="sl-rows">
          <div><dt>Contents</dt><dd>${esc(d.project)}${link ? `<br />${link}` : ""}</dd></div>
          <div><dt>Declared</dt><dd>${esc(fmtHours(d.hours))}, up to ${money.format(d.hours * RATE)}</dd></div>
          <div><dt>Tracked</dt><dd>${tracked != null ? `${esc(fmtHours(tracked))} on Hackatime` : "Hackatime not linked yet"}</dd></div>
          <div><dt>Reward</dt><dd>${esc(d.wish)}</dd></div>
        </dl>
        <div class="sl-foot">${barcode(id)}<span>${esc(id)}</span></div>
      </figure>`;
  }

  function show(id, { dir = 1, data } = {}) {
    if (QUESTIONS.includes(id) || id === "label") store.set(SEEN, true);
    if (INTRO.includes(id)) walkedIntro = true;
    const first = current == null;
    current = id;
    queueMicrotask(syncReset);
    const s = steps[id](data);
    const inIntro = INTRO.indexOf(id);
    const inAsk = QUESTIONS.indexOf(id);
    const inShip = SHIP_STEPS.indexOf(id);
    const seq = inShip >= 0 ? SHIP_STEPS : ORDER;
    const count =
      inIntro >= 0 ? `${inIntro + 1} of 3` : inAsk >= 0 ? `${inAsk + 1} of ${QUESTIONS.length}` : inShip >= 0 ? `${inShip + 1} of ${SHIP_STEPS.length}` : "";
    const toHome = !s.backAction && backHome(id);
    if (toHome) s.backAction = () => view("home");
    const backTo = s.back === false || toHome ? null : seq[seq.indexOf(id) - 1];
    const hasBack = !!(backTo || s.backAction);
    const skip = inIntro >= 0 && inIntro < 2;

    const form = document.createElement("form");
    form.className = "modal-inner";
    form.noValidate = true;
    form.innerHTML = `
      <h2 id="modal-title" tabindex="-1">${esc(s.title)}</h2>
      <div class="modal-body">${s.body}</div>
      <footer class="modal-foot">
        <span class="modal-count">${count}${s.hint || ""}</span>
        ${skip ? `<button type="button" class="modal-link" data-skip>Skip</button>` : ""}
        ${hasBack ? `<button type="button" class="modal-back" aria-keyshortcuts="Escape">Back <kbd aria-hidden="true">Esc</kbd></button>` : ""}
        <button type="submit" class="modal-go" aria-keyshortcuts="Enter"><span>${esc(s.primary || "Next")}</span> ${arrow}<kbd class="kbd-glyph" aria-hidden="true"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M9.75 1.75v3.5a2 2 0 0 1-2 2h-5.5M5 4.5 2.25 7.25 5 10" /></svg></kbd></button>
      </footer>
      ${s.later ? `<p class="modal-later"><button type="button" class="modal-link" data-later>${esc(s.laterLabel || "Skip, I’ll do this later")}</button></p>` : ""}`;
    const go = $(form, ".modal-go");
    const valid = () => (s.valid ? s.valid() : answered[id] ? answered[id]() : true);
    const sync = () => {
      go.disabled = !valid();
      save();
    };
    s.bind?.(form, sync);
    sync();
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!valid() || busy) return;
      sound.tick();
      if (s.next) return s.next();
      show(seq[seq.indexOf(id) + 1], { data });
    });
    $(form, ".modal-back")?.addEventListener("click", () => {
      sound.tick();
      if (s.backAction) s.backAction();
      else show(backTo, { dir: -1, data });
    });
    $(form, "[data-later]")?.addEventListener("click", () => {
      sound.tick();
      s.later();
    });
    $(form, "[data-skip]")?.addEventListener("click", () => {
      sound.tick();
      show("program");
    });

    modal.classList.toggle("is-wide", !!s.wide);
    swap(form, first || entering ? 0 : dir);
    entering = false;
  }

  // Pages turn sideways: the old one slides out, the new one in.
  function swap(next, dir) {
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const old = modal.firstElementChild;
    const enter = () => {
      modal.replaceChildren(next);
      onLayout?.();
      const field = [...next.querySelectorAll("input:not([type=file]), textarea")].find((i) => !i.closest("[hidden]"));
      (field || next.querySelector("h2")).focus({ preventScroll: true });
      if (!reduce && dir)
        next.animate(
          [
            { opacity: 0, transform: `translateX(${dir * 28}px)`, filter: "blur(3px)" },
            { opacity: 1, transform: "none", filter: "blur(0)" },
          ],
          { duration: 420, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
        );
    };
    if (!old || reduce || !dir) return enter();
    old
      .animate([{ opacity: 1 }, { opacity: 0, transform: `translateX(${dir * -20}px)`, filter: "blur(2px)" }], {
        duration: 150,
        easing: "cubic-bezier(0.4, 0, 1, 1)",
        fill: "forwards",
      })
      .finished.then(enter, enter);
  }

  function signIn() {
    draft.pending = true;
    save();
    location.assign("/auth/login?next=/dashboard");
  }

  async function submit() {
    busy = true;
    const label = $(modal, ".modal-go span");
    $(modal, ".modal-go").disabled = true;
    label.textContent = "Saving…";
    try {
      const res = await fetch("/api/reships", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          program: draft.program.trim(),
          project: draft.project.trim(),
          projectUrl: draft.projectUrl,
          hours: draft.hours,
          wish: draft.wish.trim(),
          wishUrl: draft.wishUrl || undefined,
          hackatimeProjects: draft.htLater ? [] : draft.hackatime,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "We couldn’t save your label.");
      reships = [data.reship, ...reships];
      draft = {};
      save();
      busy = false;
      sound.stamp(false);
      show("done", { data: data.reship });
    } catch (err) {
      busy = false;
      $(modal, ".modal-go").disabled = false;
      label.textContent = "Save label";
      const e = $(modal, ".modal-error");
      e.hidden = false;
      e.textContent = `${err.message} Your answers are saved, so you can try again.`;
    }
  }

  // ---------- Home ----------
  function renderHome() {
    const user = getUser();
    const first = (user?.nickname || user?.name || "").split(" ")[0];
    $(desk, "#greeting").textContent = first ? `Hey, ${first}.` : "Hey there.";
    const list = $(desk, "#reship-list");
    if (!reships.length) {
      list.innerHTML = `<p class="home-empty">Nothing here yet. Start a new reship when you have a project waiting.</p>`;
      return;
    }
    const meta = (r) => {
      if (r.status === "draft") return `<div><dt>Status</dt><dd>Not shipped</dd></div><div><dt>Value</dt><dd>${money.format(r.value)}</dd></div>`;
      if (r.status === "queued") return `<div><dt>Status</dt><dd>${esc(stageOf(r))}</dd></div><div><dt>Value</dt><dd>${money.format(r.value)}</dd></div>`;
      const value = r.approvedValue != null ? r.approvedValue : r.value;
      return `<div><dt>Status</dt><dd>${esc(stageOf(r))}</dd></div>
        ${clockRuns(r) ? `<div><dt>Due</dt><dd>${dateFmt.format(new Date(r.dueAt))}</dd></div>` : ""}
        <div><dt>${r.approvedValue != null ? "Approved" : "Value"}</dt><dd>${money.format(value)}</dd></div>`;
    };
    const action = (r) =>
      canShip(r)
        ? `<button type="button" class="rc-ship" data-action="ship" data-id="${esc(r.id)}">${r.status === "changes" ? "Ship it again" : "Ship it"} ${arrow}</button>`
        : "";
    list.innerHTML = reships
      .map((r) => {
        const elapsed = dayOf(r);
        return `<article class="reship-card paper is-${esc(r.status)}" data-id="${esc(r.id)}">
          <div class="rc-main">
            <h2>${esc(r.project)}</h2>
            <p>${esc(r.program)} ${arrow} ${esc(r.wish)}</p>
          </div>
          <dl class="rc-meta">${meta(r)}</dl>
          ${clockRuns(r) ? `<div class="rc-clock" role="img" aria-label="Day ${Math.floor(elapsed)} of 7"><span style="--t:${(elapsed / 7).toFixed(3)}"></span></div>` : ""}
          ${r.status === "review" && r.phase ? `<p class="rc-ht">${esc(r.phase)}</p>` : ""}
          ${r.note && (r.status === "changes" || r.status === "rejected") ? `<p class="rc-note">${esc(r.note)}</p>` : ""}
          ${r.hackatimeProjects?.length
            ? `<p class="rc-ht">${r.trackedHours != null ? `${esc(fmtHours(r.trackedHours))} on Hackatime` : "Hackatime linked"}</p>`
            : `<p class="rc-ht is-missing"><span>Hackatime not linked yet</span>
                <button type="button" class="modal-link" data-action="link" data-id="${esc(r.id)}">Link Hackatime</button></p>`}
          <p class="rc-foot"><span class="rc-id">${esc(r.id)}</span>
            <span class="rc-actions"><button type="button" class="modal-link" data-action="details" data-id="${esc(r.id)}">Details</button>${action(r)}</span></p>
        </article>`;
      })
      .join("");
    requestAnimationFrame(() => {
      for (const card of desk.querySelectorAll(".reship-card")) card.style.setProperty("--shadow", shadow(card.offsetWidth + 64));
    });
  }

  // ---------- Sign-in ----------
  // Signed out, the box opens onto Hack Club Auth: once the opening has played
  // through, the page goes straight there. The sign-in card only shows if that
  // can't happen: sign-in isn't reachable, the page didn't leave within a few
  // seconds, or someone came Back from Hack Club Auth.
  const LOGIN = "/auth/login?next=/dashboard";
  const signInCard = () => {
    if (getUser() || isClosed() || desk.dataset.view === "flow") return;
    view("flow");
    show("signin");
  };
  async function goSignIn(opened) {
    view("loading");
    const [reachable] = await Promise.all([
      fetch(LOGIN, { redirect: "manual", credentials: "same-origin" })
        .then((res) => res.type === "opaqueredirect" || res.redirected || (res.status >= 300 && res.status < 400))
        .catch(() => false),
      opened,
    ]);
    if (desk.hidden) return; // closed again while it opened
    if (!reachable) return signInCard();
    // A beat for the desk to settle, then off to Hack Club Auth.
    await new Promise((ok) => setTimeout(ok, 220));
    if (desk.hidden) return;
    location.assign(LOGIN);
    setTimeout(signInCard, 5000);
  }
  // Back from Hack Club Auth restores this page from the cache: show the card
  // rather than bouncing them straight back.
  addEventListener("pageshow", (e) => e.persisted && !desk.hidden && !getUser() && signInCard());

  // ---------- Entry ----------
  // Reships are fetched as soon as the page knows who's signed in, so the box
  // opens straight onto the right view. Remembered locally too: if the fetch
  // fails, someone with reships still lands on the dashboard.
  let prefetched = null;
  const fetchReships = () =>
    fetch("/api/reships", { credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((d) => d.reships)
      .catch(() => null);
  return {
    prefetch() {
      if (getUser() && !prefetched) prefetched = fetchReships();
    },
    async open({ opened } = {}) {
      if (isClosed()) {
        view("flow");
        return show("soon");
      }
      loadPrograms();
      if (getUser()) {
        // Show nothing until we know where to go, never a flash of onboarding.
        view("loading");
        loadHackatime(true);
        const got = await (prefetched || fetchReships());
        prefetched = null;
        if (got) reships = got;
        const hadReships = !got && store.get(HAS_RESHIPS, false);
        // Back from connecting Hackatime for a submitted reship: link it.
        if (draft.linkAfter) {
          const r = reships.find((x) => x.id === draft.linkAfter);
          delete draft.linkAfter;
          save();
          if (r) {
            view("flow");
            return show("link", { data: r });
          }
        }
        // Back from the ship consent on Hack Club Auth: carry on shipping.
        const resumeShip = store.get("reship-ship-resume", null);
        if (resumeShip) {
          store.set("reship-ship-resume", null);
          const r = reships.find((x) => x.id === resumeShip);
          if (r && canShip(r)) return startShip(r);
        }
        // Back from connecting Hackatime: carry on where they left off.
        if (draft.resume) {
          delete draft.resume;
          save();
          view("flow");
          return show(firstOpen());
        }
        // Back from sign-in with a finished label: send it now.
        if (draft.pending && complete()) {
          delete draft.pending;
          save();
          view("flow");
          show("label");
          return submit();
        }
        if (reships.length || hadReships) return view("home");
      } else return goSignIn(opened);
      // Signed in with no reships: the intro, unless a label is half done.
      // (The "seen the intro" flag is per browser, not per account, so it
      // doesn't get to skip it.)
      view("flow");
      const started = QUESTIONS.some((q) => draft[q] != null);
      show(started ? firstOpen() : "guarantee");
    },
    close() {},
  };
}
