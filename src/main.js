import "./style.css";
import { sound } from "./sound.js";
import { createDesk } from "./desk.js";
import { installDither } from "./dither.js";
import { bindStickers } from "./stickers.js";

const parcel = document.querySelector("#parcel");
const peel = document.querySelector("#peel");
const pill = document.querySelector("#pill");
const pillLabel = document.querySelector("#pill-label");
const desk = document.querySelector("#desk");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const DURATION = 2600;
const INTRO_SECONDS = 1.8;
// Dragging tears the strip; release and the box finishes opening.
const TEAR_END = 0.32;
// From here the desk fades in on the box floor.
const DESK_AT = 0.82;
let scene = null,
  user = null,
  closed = false,
  phase = "closed",
  timer = null,
  drag = null,
  suppressClick = false,
  dragProgress = 0,
  lastGrain = 0;

// ---------- Dither layers for DOM surfaces ----------
installDither();

// ---------- Session ----------
const signedIn = (async () => {
  try {
    const res = await fetch("/api/me", { credentials: "same-origin" });
    ({ user, closed = false } = res.ok ? await res.json() : { user: null });
  } catch {
    user = null;
  }
  parcel.classList.toggle("signed-in", !!user);
  if (user) {
    pill.href = "/dashboard";
    pillLabel.textContent = "Open dashboard";
    document.querySelector("#user-name").textContent = user.name;
  }
  return !!user;
})();

// ---------- Sound ----------
// One toggle on the scene, one in the desk bar; M flips either.
const soundToggles = document.querySelectorAll(".sound-toggle-btn");
function syncSoundToggle() {
  for (const btn of soundToggles) {
    btn.setAttribute("aria-pressed", String(sound.enabled));
    btn.title = sound.enabled ? "Sound on (M)" : "Sound off (M)";
  }
}
function toggleSound() {
  sound.setEnabled(!sound.enabled);
  syncSoundToggle();
  sound.press();
}
syncSoundToggle();
for (const btn of soundToggles) btn.addEventListener("click", toggleSound);
const typingIn = (t) => t?.matches?.("input, textarea, select, [contenteditable]");
addEventListener("keydown", (e) => {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
  if (e.key === "m" || e.key === "M") toggleSound();
});
pill.addEventListener("pointerenter", () => sound.hover());

// ---------- Fulfillment Bounty FAQ: a paper slip ----------
const bountyFaq = document.querySelector("#bounty-faq");
bountyFaq.addEventListener("toggle", (e) => sound.slip(e.newState === "open"));
// Keyboard: ? opens the slip, Enter or Esc puts it away. Capture phase so the
// key never also opens the box, or moves or closes the desk underneath it.
addEventListener(
  "keydown",
  (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
    const open = bountyFaq.matches(":popover-open");
    if (open && (e.key === "Escape" || (e.key === "Enter" && !e.target.closest?.("a")))) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) bountyFaq.hidePopover();
    } else if (!open && e.key === "?" && !e.repeat && !parcel.classList.contains("intro")) {
      e.preventDefault();
      e.stopPropagation();
      bountyFaq.showPopover();
    }
  },
  { capture: true },
);
for (const el of document.querySelectorAll(".corner-flag, .corner-faq, .footer-q"))
  el.addEventListener("pointerenter", () => sound.hover());

// ---------- Desk: the dashboard laid on the box floor ----------
function placeDesk() {
  if (!scene || desk.hidden) return;
  const r = scene.floorRect(0.35);
  Object.assign(desk.style, {
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
  });
}
const deskView = createDesk(desk, { getUser: () => user, isClosed: () => closed, onLayout: placeDesk, onEscape: () => close() });
signedIn.then((ok) => ok && deskView.prefetch());

// ---------- Inside the box: the work lamp follows the pointer ----------
// The scene moves a real spotlight; the dithered pool on the desk tracks it.
const pool = { x: 0, y: 0, gx: 0, gy: 0, raf: 0, placed: false };
function stepPool() {
  pool.raf = 0;
  const k = reduced ? 1 : 0.14;
  pool.x += (pool.gx - pool.x) * k;
  pool.y += (pool.gy - pool.y) * k;
  // Whole cells only, so the dots never shimmer between pixels.
  desk.style.setProperty("--pool-x", `${Math.round(pool.x / 2) * 2}px`);
  desk.style.setProperty("--pool-y", `${Math.round(pool.y / 2) * 2}px`);
  if (Math.abs(pool.gx - pool.x) + Math.abs(pool.gy - pool.y) > 1) pool.raf = requestAnimationFrame(stepPool);
}
function aimAt(x, y) {
  const r = desk.getBoundingClientRect();
  if (x == null) {
    x = r.left + r.width / 2;
    y = r.top + r.height * 0.46;
    scene?.aim(null);
  } else scene?.aim(x, y);
  pool.gx = x - r.left;
  pool.gy = y - r.top;
  if (!pool.placed) {
    pool.placed = true;
    pool.x = pool.gx;
    pool.y = pool.gy;
  }
  if (!pool.raf) pool.raf = requestAnimationFrame(stepPool);
}
addEventListener("pointermove", (e) => {
  if (phase === "open" && e.pointerType === "mouse") aimAt(e.clientX, e.clientY);
});
document.documentElement.addEventListener("pointerleave", () => phase === "open" && aimAt(null));
// Touch: the lamp goes where you tap.
addEventListener("pointerdown", (e) => {
  if (phase === "open" && e.pointerType !== "mouse") aimAt(e.clientX, e.clientY);
});

// ---------- Keyboard on the closed box ----------
// Enter or Space pulls the tape when nothing else has focus.
addEventListener("keydown", (e) => {
  if (phase !== "closed" || parcel.classList.contains("intro") || e.repeat) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (document.activeElement !== document.body && document.activeElement !== peel) return;
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    sound.press();
    open();
  }
});
// Settles once the box has finished opening (the full animation, not just
// the moment the desk appears).
let boxOpened = Promise.resolve();
let markOpened = () => {};
async function showDesk() {
  if (!desk.hidden) return;
  desk.hidden = false;
  placeDesk();
  requestAnimationFrame(() => parcel.classList.add("desk-open"));
  await signedIn;
  deskView.open({ opened: boxOpened });
}
function hideDesk() {
  parcel.classList.remove("desk-open");
  deskView.close();
  desk.hidden = true;
}
addEventListener("resize", placeDesk);

// ---------- Intro: tape goes on, then the controls ----------
if (!reduced && location.pathname === "/") parcel.classList.add("intro");
function endIntro() {
  parcel.classList.remove("intro");
  peel.inert = false;
}
async function playIntro() {
  if (!scene || reduced) return;
  parcel.classList.add("intro");
  peel.inert = true;
  const skip = () => scene?.finishIntro();
  addEventListener("pointerdown", skip, { once: true });
  addEventListener("keydown", skip, { once: true });
  sound.tapeRoll(INTRO_SECONDS);
  await scene.playIntro();
  removeEventListener("pointerdown", skip);
  removeEventListener("keydown", skip);
}

// ---------- Opening and closing ----------
function opened(push) {
  phase = "open";
  markOpened();
  showDesk();
  // Without the 3D room there are no lights to cue the music.
  if (!scene) sound.music.start(0.4);
  pool.placed = false;
  aimAt(null);
  if (push && location.pathname !== "/dashboard" && user) history.pushState({ open: true }, "", "/dashboard");
}
function open({ instant = false, push = true } = {}) {
  if (phase !== "closed") return;
  cancelAnimationFrame(timer);
  phase = "opening";
  boxOpened = new Promise((done) => (markOpened = done));
  parcel.classList.add("opening");
  if (!scene || reduced || instant) {
    scene?.setProgress(1, true);
    opened(push);
    return;
  }
  sound.rip();
  const from = dragProgress;
  dragProgress = 0;
  const started = performance.now() - from * DURATION;
  let thumped = false;
  function animate(now) {
    const progress = Math.min((now - started) / DURATION, 1);
    scene?.setProgress(progress, true);
    if (!thumped && progress > 0.36) {
      thumped = true;
      sound.flaps();
    }
    if (progress >= DESK_AT) showDesk();
    if (progress < 1) timer = requestAnimationFrame(animate);
    else opened(push);
  }
  timer = requestAnimationFrame(animate);
}
// Closing reseals the box: a fade, then a fresh strip of tape rolls on.
async function close({ push = true } = {}) {
  if (phase === "closed") return;
  cancelAnimationFrame(timer);
  sound.press();
  sound.music.stop();
  parcel.classList.add("leaving");
  await new Promise((r) => setTimeout(r, reduced ? 0 : 260));
  hideDesk();
  scene?.setProgress(0, true);
  parcel.classList.remove("opening", "leaving");
  phase = "closed";
  if (push && location.pathname !== "/") history.pushState({}, "", "/");
  await playIntro();
  endIntro();
}
document.querySelector("#close-box").addEventListener("click", () => close());
addEventListener("popstate", () => {
  if (location.pathname === "/dashboard") open({ instant: true, push: false });
  else close({ push: false });
});

pill.addEventListener("click", async (e) => {
  sound.press();
  // Signed in, the pill opens the box here instead of loading a page.
  if (user) {
    e.preventDefault();
    open();
  }
});
peel.addEventListener("click", () => {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  open();
});
peel.addEventListener("pointerdown", (e) => {
  if (e.pointerType === "touch" || phase !== "closed") return;
  drag = { x: e.clientX, y: e.clientY, moved: false };
  lastGrain = 0;
  peel.setPointerCapture(e.pointerId);
});
peel.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const distance = (e.clientX - drag.x) * 0.9 - (e.clientY - drag.y) * 0.4;
  if (Math.abs(distance) > 6) drag.moved = true;
  if (drag.moved) {
    dragProgress = Math.max(0, Math.min((distance / (innerWidth * 0.55)) * TEAR_END, TEAR_END));
    scene?.setProgress(dragProgress, true);
    if (dragProgress - lastGrain > 0.012) {
      lastGrain = dragProgress;
      sound.tearGrain(0.7 + Math.random() * 0.5);
    }
  }
});
function release() {
  if (!drag) return;
  const moved = drag.moved;
  drag = null;
  if (moved) {
    suppressClick = true;
    open();
  }
}
peel.addEventListener("pointerup", release);
peel.addEventListener("pointercancel", () => {
  drag = null;
  dragProgress = 0;
  scene?.setProgress(0);
});
// The grip tab lifts a little when you reach for it.
function lift(on) {
  if (phase === "closed" && !drag && !stickers.holding) scene?.setProgress(on ? 0.035 : 0);
}
peel.addEventListener("pointerenter", () => lift(true));
peel.addEventListener("pointerleave", () => lift(false));
peel.addEventListener("focus", () => lift(true));
peel.addEventListener("blur", () => lift(false));

// ---------- Stickers: peel them off the box and stick them somewhere else ----------
const stickers = bindStickers(parcel, {
  scene: () => scene,
  canPlay: () => !!scene && phase === "closed" && !drag && !parcel.classList.contains("intro"),
  sound,
});

// ---------- Scene ----------
function fallback() {
  document.querySelector("#scene").style.display = "none";
  parcel.dataset.render = "fallback";
  document.querySelector("#scene-status").textContent = "";
  scene = null;
  endIntro();
}
async function init() {
  const atDashboard = location.pathname === "/dashboard";
  try {
    const { createParcelScene } = await import("./scene.js");
    scene = await createParcelScene(document.querySelector("#scene"), {
      reducedMotion: reduced,
      onFailure: fallback,
      onFrame: placeDesk,
      onSticker: (event) => event === "stick" && sound.stick(),
      // Music starts once the tubes are on and fades when the camera leaves.
      onLights: (on) => {
        if (!on) return sound.music.stop();
        sound.lightsOn();
        sound.music.start();
      },
    });
    parcel.dataset.render = "webgl";
    if (import.meta.env.DEV) window.__reshipScene = scene;
  } catch {
    fallback();
  }
  if (atDashboard) {
    // Arriving from sign-in (or a reload): the box is already open.
    if (!(await signedIn)) {
      location.replace("/auth/login");
      return;
    }
    scene?.finishIntro();
    endIntro();
    open({ instant: true, push: false });
    return;
  }
  await playIntro();
  endIntro();
}
init();
