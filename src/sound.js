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

// Paper moving: unbroken noise through a sweeping band-pass with a smooth
// swell, so it reads as a slide rather than crackle.
function swish(c, { at = 0, from, to, duration, level }) {
  const t0 = c.currentTime + at;
  const src = noiseSource(c, at + duration);
  const band = c.createBiquadFilter();
  band.type = "bandpass";
  band.Q.value = 1.1;
  band.frequency.setValueAtTime(from, t0);
  band.frequency.exponentialRampToValueAtTime(to, t0 + duration);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(level, t0 + duration * 0.45);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  src.connect(band).connect(g).connect(master);
}

// A soft bell: a sine with a quiet octave partial, quick attack, long tail.
function chime(c, { at = 0, freq, level, length = 0.6 }) {
  const t0 = c.currentTime + at;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(level, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + length);
  g.connect(master);
  for (const [mult, amp] of [[1, 1], [2, 0.18]]) {
    const osc = c.createOscillator();
    osc.frequency.value = freq * mult;
    const p = c.createGain();
    p.gain.value = amp;
    osc.connect(p).connect(g);
    osc.start(t0);
    osc.stop(t0 + length + 0.05);
  }
}

// ---------- Music: a quiet generative pad for the packing room ----------
// Everything is scheduled a little ahead on the audio clock, so timers only
// need to be roughly on time. Notes build their own nodes and drop them when done.
// Peaks near -28 dBFS into master, well under the UI ticks.
const MUSIC_LEVEL = 0.42;
const midi = (n) => 440 * 2 ** ((n - 69) / 12);
// D major leaning Lydian over a held D, so any chord sits on the drone.
const CHORDS = [
  { pad: [50, 57, 64, 66], notes: [62, 64, 66, 69, 71, 73, 76, 78] }, // Dmaj9
  { pad: [55, 59, 61, 66], notes: [62, 66, 67, 69, 71, 73, 74, 78] }, // Gmaj7#11
  { pad: [47, 54, 57, 64], notes: [62, 64, 66, 69, 71, 74, 76, 78] }, // Bm11
  { pad: [45, 52, 59, 61], notes: [64, 66, 69, 71, 73, 76, 78, 81] }, // A6/9
];
const MAX_PLUCKS = 5;

// Two damped feedback delays feeding each other: cheap space without a convolver.
function room(c, out) {
  const input = c.createGain();
  const wet = c.createGain();
  wet.gain.value = 0.55;
  wet.connect(out);
  const lines = [0.197, 0.283, 0.419].map((time) => {
    const delay = c.createDelay(1);
    delay.delayTime.value = time;
    const damp = c.createBiquadFilter();
    damp.type = "lowpass";
    damp.frequency.value = 1700;
    const self = c.createGain();
    self.gain.value = 0.42;
    const cross = c.createGain();
    cross.gain.value = 0.28;
    input.connect(delay).connect(damp);
    damp.connect(self).connect(delay);
    damp.connect(cross);
    damp.connect(wet);
    return { delay, cross };
  });
  lines.forEach((line, i) => line.cross.connect(lines[(i + 1) % lines.length].delay));
  return input;
}

export function createMusic(c, out, { live = true } = {}) {
  const t0 = c.currentTime + 0.05;
  const bus = c.createGain();
  bus.gain.setValueAtTime(0, t0);
  bus.gain.linearRampToValueAtTime(MUSIC_LEVEL, t0 + 4);
  bus.connect(out);
  const send = room(c, bus);
  const held = [];
  // Every source that is still playing, so stop() can cut them all at once.
  const sources = new Set();
  function track(src, done) {
    sources.add(src);
    src.onended = () => {
      sources.delete(src);
      done?.();
    };
  }

  // Pad bus: a soft lowpass that breathes slowly so the pad never sits still.
  const padFilter = c.createBiquadFilter();
  padFilter.type = "lowpass";
  padFilter.frequency.value = 720;
  padFilter.Q.value = 0.4;
  const lfo = c.createOscillator();
  lfo.frequency.value = 0.043;
  const lfoDepth = c.createGain();
  lfoDepth.gain.value = 260;
  lfo.connect(lfoDepth).connect(padFilter.frequency);
  lfo.start(t0);
  held.push(lfo);
  padFilter.connect(bus);
  const padSend = c.createGain();
  padSend.gain.value = 0.35;
  padFilter.connect(padSend).connect(send);

  // A barely-there D and A underneath, swelling a touch now and then.
  for (const [note, level] of [[38, 0.012], [45, 0.004]]) {
    const osc = c.createOscillator();
    osc.frequency.value = midi(note);
    const g = c.createGain();
    g.gain.value = level;
    const swell = c.createOscillator();
    swell.frequency.value = 0.031 + Math.random() * 0.02;
    const swellDepth = c.createGain();
    swellDepth.gain.value = level * 0.4;
    swell.connect(swellDepth).connect(g.gain);
    osc.connect(g).connect(bus);
    osc.start(t0);
    swell.start(t0);
    held.push(osc, swell);
  }

  // A short pre-shaped felt click for each pluck's attack.
  const click = c.createBuffer(1, Math.ceil(c.sampleRate * 0.04), c.sampleRate);
  const clickData = click.getChannelData(0);
  for (let i = 0; i < clickData.length; i++) clickData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (c.sampleRate * 0.006));

  function padChord(chord, at, length) {
    for (const note of chord.pad) {
      const g = c.createGain();
      g.gain.setValueAtTime(0, at);
      g.gain.setTargetAtTime(0.009, at, 1.3);
      g.gain.setTargetAtTime(0, at + length, 1.6);
      g.connect(padFilter);
      for (const cents of [-6, 5]) {
        const osc = c.createOscillator();
        osc.type = "triangle";
        osc.frequency.value = midi(note);
        osc.detune.value = cents;
        osc.connect(g);
        osc.start(at);
        osc.stop(at + length + 9);
        track(osc, cents > 0 ? () => g.disconnect() : null);
      }
    }
  }

  const ringing = [];
  function pluck(note, at, level) {
    while (ringing.length && ringing[0] < at) ringing.shift();
    if (ringing.length >= MAX_PLUCKS) return;
    const length = 2.2 + Math.random() * 1.6;
    ringing.push(at + length);
    ringing.sort((a, b) => a - b);
    const f = midi(note);
    // Felt: the hammer is bright for a moment, then the tone darkens.
    const tone = c.createBiquadFilter();
    tone.type = "lowpass";
    tone.frequency.setValueAtTime(Math.min(f * 6, 5000), at);
    tone.frequency.exponentialRampToValueAtTime(f * 1.6, at + 0.35);
    const g = c.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(level, at + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, at + length);
    tone.connect(g);
    g.connect(bus);
    g.connect(send);
    const body = c.createOscillator();
    body.frequency.value = f;
    body.connect(tone);
    const over = c.createOscillator();
    over.frequency.value = f * 2.005;
    const overGain = c.createGain();
    overGain.gain.setValueAtTime(0.3, at);
    overGain.gain.exponentialRampToValueAtTime(0.001, at + 0.6);
    over.connect(overGain).connect(tone);
    const hit = c.createBufferSource();
    hit.buffer = click;
    const band = c.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = Math.min(f * 3, 4000);
    band.Q.value = 0.8;
    const hitGain = c.createGain();
    hitGain.gain.value = 0.35;
    hit.connect(band).connect(hitGain).connect(g);
    for (const src of [body, over, hit]) src.start(at);
    body.stop(at + length + 0.05);
    over.stop(at + 0.7);
    track(body, () => g.disconnect());
    track(over);
    track(hit);
  }

  let chordIndex = 0;
  let chordAt = t0;
  let noteAt = t0 + 2.5 + Math.random() * 2;
  let last = 3;
  // Lay down every chord and note that starts before `until` (audio time).
  function schedule(until) {
    while (chordAt < until) {
      const length = 8 + Math.random() * 4;
      padChord(CHORDS[chordIndex], chordAt, length);
      chordAt += length;
      chordIndex = (chordIndex + 1) % CHORDS.length;
    }
    while (noteAt < until) {
      // The chord sounding at noteAt is the one before the next change.
      const chord = CHORDS[(chordIndex + CHORDS.length - 1) % CHORDS.length];
      // Wander by small steps so it sounds like noodling, not dice.
      last = Math.max(0, Math.min(chord.notes.length - 1, last + Math.round((Math.random() - 0.5) * 4)));
      pluck(chord.notes[last], noteAt, 0.018 + Math.random() * 0.01);
      if (Math.random() < 0.25) {
        const step = Math.max(0, Math.min(chord.notes.length - 1, last + (Math.random() < 0.5 ? -1 : 2)));
        pluck(chord.notes[step], noteAt + 0.28 + Math.random() * 0.3, 0.012);
      }
      noteAt += 2 + Math.random() * 4;
    }
  }

  let timer = 0;
  function loop() {
    schedule(c.currentTime + 1.5);
    timer = setTimeout(loop, 500);
  }
  if (live) loop();

  return {
    schedule,
    stop(fade = 1.5) {
      clearTimeout(timer);
      const now = c.currentTime;
      if (bus.gain.cancelAndHoldAtTime) bus.gain.cancelAndHoldAtTime(now);
      else {
        bus.gain.cancelScheduledValues(now);
        bus.gain.setValueAtTime(bus.gain.value, now);
      }
      bus.gain.linearRampToValueAtTime(0, now + fade);
      for (const src of [...held, ...sources]) src.stop(now + fade + 0.05);
      setTimeout(() => bus.disconnect(), (fade + 0.2) * 1000);
    },
  };
}

// Music plays while someone is inside the box: wanted tracks that, live is the
// running graph (null when muted, hidden or not yet unlocked).
let musicWanted = false;
let musicLive = null;
let musicDelay = 0;
let musicArmed = false;

function beginMusic() {
  clearTimeout(musicDelay);
  if (!musicWanted || musicLive || !enabled || document.hidden) return;
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return armMusic();
  const c = ready();
  if (c) {
    musicLive = createMusic(c, master);
    return;
  }
  // The context is still waking up; try again once it runs.
  ctx?.resume().then(() => ctx.state === "running" && beginMusic(), () => {});
}

// No gesture yet (e.g. landing straight on /dashboard): wait for the first one.
function armMusic() {
  if (musicArmed) return;
  musicArmed = true;
  const go = () => {
    musicArmed = false;
    removeEventListener("pointerdown", go);
    removeEventListener("keydown", go);
    const c = context();
    if (c) c.resume().then(beginMusic, () => {});
  };
  addEventListener("pointerdown", go);
  addEventListener("keydown", go);
}

function endMusic(fade) {
  clearTimeout(musicDelay);
  musicLive?.stop(fade);
  musicLive = null;
}

// Background tabs stay quiet; coming back fades in again.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) endMusic(0.3);
  else if (musicWanted) musicDelay = setTimeout(beginMusic, 300);
});

export const sound = {
  get enabled() {
    return enabled;
  },
  setEnabled(value) {
    enabled = value;
    localStorage.setItem(KEY, value ? "on" : "off");
    if (value) {
      context()?.resume();
      beginMusic();
    } else endMusic(0.25);
  },
  music: {
    // Called as the lights come on; waits for the flicker to settle first.
    start(delay = 1.2) {
      musicWanted = true;
      clearTimeout(musicDelay);
      if (!musicLive) musicDelay = setTimeout(beginMusic, delay * 1000);
    },
    stop(fade = 1.5) {
      musicWanted = false;
      endMusic(fade);
    },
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
  // A small click as something moves one notch.
  tick() {
    const c = ready();
    if (c) blip(c, { freq: 1400, level: 0.04, length: 0.035, type: "triangle" });
  },
  // Ceiling tubes starting: a switch clack, a tick per flicker, a short hum.
  lightsOn() {
    const c = ready();
    if (!c) return;
    thump(c, { from: 900, to: 300, level: 0.12, length: 0.05 });
    for (const at of [0.07, 0.37, 0.64]) crackle(c, { at, duration: 0.03, freq: 4200, q: 1.4, level: 0.08, rate: 0.006 });
    const t0 = c.currentTime + 0.64;
    const hum = c.createOscillator();
    hum.type = "sawtooth";
    hum.frequency.value = 100;
    const low = c.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.value = 420;
    const g = c.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(0.025, t0 + 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.6);
    hum.connect(low).connect(g).connect(master);
    hum.start(t0);
    hum.stop(t0 + 1.7);
  },
  // The FAQ slip: a smooth paper swish with a soft two-note chime on top,
  // tuned to the room music's D major. Closing runs it backwards, quieter.
  slip(open = true) {
    const c = ready();
    if (!c) return;
    if (open) {
      swish(c, { from: 700, to: 2600, duration: 0.3, level: 0.05 });
      chime(c, { at: 0.08, freq: midi(86), level: 0.045 }); // D6
      chime(c, { at: 0.16, freq: midi(93), level: 0.035 }); // A6
    } else {
      swish(c, { from: 2200, to: 700, duration: 0.2, level: 0.03 });
      chime(c, { at: 0.02, freq: midi(86), level: 0.025, length: 0.35 });
    }
  },
  // A sticker peeled off the board: a quick rising zip of adhesive letting
  // go, with a breath of air as it comes up.
  peel() {
    const c = ready();
    if (!c) return;
    crackle(c, { duration: 0.15, freq: 1900, sweepTo: 4600, q: 1.2, level: 0.13, rate: 0.0045 });
    swish(c, { at: 0.04, from: 900, to: 2400, duration: 0.16, level: 0.018 });
  },
  // Pressed back down: a soft, dry tap and a thumb smoothing it flat.
  stick() {
    const c = ready();
    if (!c) return;
    thump(c, { from: 260, to: 110, level: 0.15, length: 0.07 });
    blip(c, { freq: 2100, level: 0.012, length: 0.03 });
    swish(c, { at: 0.03, from: 2600, to: 1100, duration: 0.12, level: 0.014 });
  },
  // Rubber stamp on paper: a slap and a low knock; heavier for the last one.
  stamp(heavy = false) {
    const c = ready();
    if (!c) return;
    thump(c, { from: heavy ? 150 : 190, to: heavy ? 55 : 80, level: heavy ? 0.42 : 0.26, length: heavy ? 0.22 : 0.14 });
    crackle(c, { duration: 0.05, freq: 1800, q: 0.5, level: heavy ? 0.22 : 0.14, rate: 0.006 });
  },
};
