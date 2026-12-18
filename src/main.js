import "./style.css";
import { sound } from "./sound.js";

const parcel = document.querySelector("#parcel");
const peel = document.querySelector("#peel");
const pill = document.querySelector("#pill");
const pillLabel = document.querySelector("#pill-label");
const desk = document.querySelector("#desk");
const soundToggle = document.querySelector("#sound-toggle");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const DURATION = 2600;
const INTRO_SECONDS = 1.8;
// Dragging tears the strip; release and the box finishes opening.
const TEAR_END = 0.32;
// From here the desk fades in on the box floor.
const DESK_AT = 0.82;
let scene = null,
  user = null,
  phase = "closed",
  timer = null,
  drag = null,
  suppressClick = false,
  dragProgress = 0,
  lastGrain = 0;

// ---------- Dither texture for DOM surfaces (4×4 Bayer, 2px cells) ----------
{
  const c = document.createElement("canvas");
  c.width = c.height = 8;
  const g = c.getContext("2d");
  const m = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  for (let i = 0; i < 16; i++) {
    const v = Math.round((m[i] / 15) * 255);
    g.fillStyle = `rgb(${v},${v},${v})`;
    g.fillRect((i % 4) * 2, Math.floor(i / 4) * 2, 2, 2);
  }
  document.documentElement.style.setProperty("--dither", `url(${c.toDataURL()})`);
}

// ---------- Session ----------
const signedIn = (async () => {
  try {
    const res = await fetch("/api/me", { credentials: "same-origin" });
    ({ user } = res.ok ? await res.json() : { user: null });
  } catch {
    user = null;
  }
  parcel.classList.toggle("signed-in", !!user);
  if (user) {
    pill.href = "/dashboard";
    pillLabel.textContent = "Open dashboard";
    const first = (user.nickname || user.name || "").split(" ")[0];
    document.querySelector("#greeting").textContent = first ? `Hey, ${first}.` : "Hey there.";
    document.querySelector("#user-name").textContent = user.name;
    document.querySelector("#avatar").textContent = (first || "?").slice(0, 1).toUpperCase();
  }
  return !!user;
})();

// ---------- Sound ----------
function syncSoundToggle() {
  soundToggle.setAttribute("aria-pressed", String(sound.enabled));
  soundToggle.title = sound.enabled ? "Sound on" : "Sound off";
}
syncSoundToggle();
soundToggle.addEventListener("click", () => {
  sound.setEnabled(!sound.enabled);
  syncSoundToggle();
  sound.press();
});
pill.addEventListener("pointerenter", () => sound.hover());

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
function showDesk() {
  if (!desk.hidden) return;
  desk.hidden = false;
  placeDesk();
  requestAnimationFrame(() => parcel.classList.add("desk-open"));
}
function hideDesk() {
  parcel.classList.remove("desk-open");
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
  showDesk();
  if (push && location.pathname !== "/dashboard" && user) history.pushState({ open: true }, "", "/dashboard");
  desk.querySelector(user ? "#greeting" : ".desk-out h1")?.focus?.();
}
function open({ instant = false, push = true } = {}) {
  if (phase !== "closed") return;
  cancelAnimationFrame(timer);
  phase = "opening";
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
  if (phase === "closed" && !drag) scene?.setProgress(on ? 0.035 : 0);
}
peel.addEventListener("pointerenter", () => lift(true));
peel.addEventListener("pointerleave", () => lift(false));
peel.addEventListener("focus", () => lift(true));
peel.addEventListener("blur", () => lift(false));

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
