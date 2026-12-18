// Small synthesized sound kit: tape, cardboard and UI ticks. No audio files.
// Browsers keep audio locked until the first user gesture, so anything played
// before that is silently dropped.

const KEY = "reship-sound";
let ctx = null;
let master = null;
let noise = null;
let enabled = localStorage.getItem(KEY) !== "off";

function context() {
  if (ctx) return ctx;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  ctx = new Ctor();
  master = ctx.createGain();
  master.gain.value = 0.55;
  // Gentle bus compression keeps stacked crackles from clipping.
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.ratio.value = 3;
  master.connect(comp).connect(ctx.destination);
  noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return ctx;
}

function ready() {
  if (!enabled) return null;
  // Creating a context before any gesture only earns a console warning.
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return null;
  const c = context();
  if (!c) return null;
  if (c.state === "suspended") c.resume();
  return c.state === "running" ? c : null;
}

// Unlock on the first gesture.
for (const type of ["pointerdown", "keydown", "touchstart"])
  addEventListener(type, () => enabled && context()?.resume(), { once: true, capture: true });

function noiseSource(c, duration) {
  const src = c.createBufferSource();
  src.buffer = noise;
  src.loop = true;
  src.loopStart = Math.random();
  src.start(c.currentTime, Math.random() * 1.5, duration + 0.1);
  return src;
}

// Adhesive crackle: noise through a band-pass, gated in short random steps.
function crackle(c, { at = 0, duration, freq = 2600, q = 0.9, level = 0.3, rate = 0.012, sweepTo }) {
  const t0 = c.currentTime + at;
  const src = noiseSource(c, at + duration);
  const band = c.createBiquadFilter();
  band.type = "bandpass";
  band.frequency.setValueAtTime(freq, t0);
  if (sweepTo) band.frequency.exponentialRampToValueAtTime(sweepTo, t0 + duration);
  band.Q.value = q;
  const gate = c.createGain();
  gate.gain.setValueAtTime(0, c.currentTime);
  for (let t = 0; t < duration; t += rate * (0.6 + Math.random() * 0.8)) {
    const fade = Math.min(1, t / 0.04, (duration - t) / 0.08);
    gate.gain.setValueAtTime(level * fade * (0.25 + Math.random() * 0.75), t0 + t);
  }
  gate.gain.setValueAtTime(0, t0 + duration);
  src.connect(band).connect(gate).connect(master);
}

function thump(c, { at = 0, from = 120, to = 48, level = 0.5, length = 0.22 }) {
  const t0 = c.currentTime + at;
  const osc = c.createOscillator();
  osc.frequency.setValueAtTime(from, t0);
  osc.frequency.exponentialRampToValueAtTime(to, t0 + length);
  const g = c.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(level, t0 + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + length);
  osc.connect(g).connect(master);
  osc.start(t0);
  osc.stop(t0 + length + 0.05);
  // Papery body on top of the low end.
  const src = noiseSource(c, at + 0.12);
  const low = c.createBiquadFilter();
  low.type = "lowpass";
  low.frequency.value = 900;
  const n = c.createGain();
  n.gain.setValueAtTime(level * 0.5, t0);
  n.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.1);
  src.connect(low).connect(n).connect(master);
}

function blip(c, { freq, level = 0.06, length = 0.05, type = "sine" }) {
  const t0 = c.currentTime;
  const osc = c.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  osc.frequency.exponentialRampToValueAtTime(freq * 0.82, t0 + length);
  const g = c.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(level, t0 + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + length);
  osc.connect(g).connect(master);
  osc.start(t0);
  osc.stop(t0 + length + 0.02);
}

export const sound = {
  get enabled() {
    return enabled;
  },
  setEnabled(value) {
    enabled = value;
    localStorage.setItem(KEY, value ? "on" : "off");
    if (value) context()?.resume();
  },
  // Tape pulled off a roll and pressed down along the seam.
  tapeRoll(seconds) {
    const c = ready();
    if (!c) return;
    crackle(c, { duration: seconds * 0.86, freq: 2300, sweepTo: 3400, level: 0.22, rate: 0.01 });
    crackle(c, { duration: seconds * 0.86, freq: 900, q: 0.6, level: 0.08, rate: 0.03 });
    // The roll lifts off and the strip is smoothed flat.
    thump(c, { at: seconds * 0.88, from: 160, to: 70, level: 0.22, length: 0.12 });
  },
  // Short tear grains while the tape is dragged.
  tearGrain(strength = 1) {
    const c = ready();
    if (!c) return;
    crackle(c, { duration: 0.06 + Math.random() * 0.05, freq: 2800, level: 0.16 * strength, rate: 0.008 });
  },
  // The strip rips free.
  rip() {
    const c = ready();
    if (!c) return;
    crackle(c, { duration: 0.55, freq: 3400, sweepTo: 1200, level: 0.32, rate: 0.007 });
  },
  // Flaps swing open against each other.
  flaps() {
    const c = ready();
    if (!c) return;
    thump(c, { at: 0, from: 110, to: 52, level: 0.32, length: 0.26 });
    thump(c, { at: 0.11, from: 96, to: 46, level: 0.24, length: 0.3 });
  },
  hover() {
    const c = ready();
    if (c) blip(c, { freq: 1800, level: 0.035, length: 0.04 });
  },
  press() {
    const c = ready();
    if (!c) return;
    blip(c, { freq: 620, level: 0.09, length: 0.09, type: "triangle" });
    blip(c, { freq: 1240, level: 0.03, length: 0.06 });
  },
};
