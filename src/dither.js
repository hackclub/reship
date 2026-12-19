// Ordered dithering for DOM surfaces, in three layers:
//   --dither        fine 4×4 grain over paper (multiplied in at low strength)
//   --dither-shade  a 1-bit ramp that darkens the foot of a sheet
//   shadow(w)       a 1-bit contact shadow under a sheet, built for its width
// Every layer is drawn one image pixel per cell and shown at 2 CSS px per
// cell with pixelated scaling, so the dots line up with the WebGL dither pass.

const CELL = 2;
const INK = [23, 20, 16];
const BLACK = [8, 6, 5];
const LIGHT = [236, 226, 202];

// 8×8 Bayer matrix, thresholds in (0, 1).
const BAYER = (() => {
  let m = [[0]];
  for (let n = 1; n < 8; n *= 2)
    m = Array.from({ length: n * 2 }, (_, y) =>
      Array.from({ length: n * 2 }, (_, x) => 4 * m[y % n][x % n] + [0, 2, 3, 1][(y >= n) * 2 + (x >= n)]),
    );
  return m.map((row) => row.map((v) => (v + 0.5) / 64));
})();

// A w×h 1-bit image: a cell is inked where coverage(x, y) beats the threshold.
function bits(w, h, coverage, alpha, rgb = INK) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d");
  const img = g.createImageData(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (coverage(x, y) <= BAYER[y & 7][x & 7]) continue;
      const i = (y * w + x) * 4;
      img.data[i] = rgb[0];
      img.data[i + 1] = rgb[1];
      img.data[i + 2] = rgb[2];
      img.data[i + 3] = alpha;
    }
  g.putImageData(img, 0, 0);
  return c.toDataURL();
}

export function installDither(root = document.documentElement) {
  // Layer 1: grain. The 4×4 Bayer levels in grey, multiplied over a surface.
  const m = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const c = document.createElement("canvas");
  c.width = c.height = 4;
  const g = c.getContext("2d");
  m.forEach((v, i) => {
    const k = Math.round((v / 15) * 255);
    g.fillStyle = `rgb(${k},${k},${k})`;
    g.fillRect(i % 4, i >> 2, 1, 1);
  });
  root.style.setProperty("--dither", `url(${c.toDataURL()})`);

  // Layer 2: shade. 96 cells tall, tiles across; heavier toward the bottom.
  const H = 96;
  root.style.setProperty("--dither-shade", `url(${bits(8, H, (x, y) => Math.pow(y / H, 2.2) * 0.62, 30)})`);
  root.style.setProperty("--dither-shade-size", `${8 * CELL}px ${H * CELL}px`);

  // Layer 4: pool. An ellipse of light, densest in the middle. Only the desk
  // shows it, so it waits for an idle moment instead of delaying first paint.
  const PW = 480, PH = 300;
  const later = window.requestIdleCallback || ((fn) => setTimeout(fn, 200));
  later(() => {
    const pool = bits(PW, PH, (x, y) => {
      const dx = (x - PW / 2) / (PW / 2), dy = (y - PH / 2) / (PH / 2);
      return Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy)) ** 1.8 * 0.34;
    }, 22, LIGHT);
    root.style.setProperty("--dither-pool", `url(${pool})`);
    root.style.setProperty("--dither-pool-size", `${PW * CELL}px ${PH * CELL}px`);
  }, { timeout: 2000 });
}

// Layer 4 (installDither): --dither-pool, sparse cream dots: a pool of light on the floor.
// Layer 3: a soft-edged contact shadow, as wide as the sheet plus a margin.
const shadows = new Map();
export function shadow(widthPx, heightPx = 64) {
  const w = Math.max(8, Math.round(widthPx / CELL));
  const h = Math.round(heightPx / CELL);
  const key = `${w}x${h}`;
  if (!shadows.has(key)) {
    const cx = (w - 1) / 2;
    shadows.set(
      key,
      bits(w, h, (x, y) => {
        const across = 1 - Math.pow(Math.abs(x - cx) / cx, 2.4);
        const down = 1 - y / h;
        return Math.max(0, across) * Math.pow(down, 1.5) * 0.85;
      }, 235, BLACK),
    );
  }
  return `url(${shadows.get(key)})`;
}
