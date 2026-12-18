import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";

// Opening timeline, as fractions of the full sequence (0 = sealed, 1 = open).
const TEAR = [0.02, 0.42]; // peel front runs the length of the tape
const DETACH = [0.3, 0.46]; // the loose strip is pulled away
const TOP_FLAP = [0.33, 0.74];
const BOTTOM_FLAP = [0.37, 0.78];
const OVERHEAD = [0.5, 1]; // camera rises square over the open box

// Load-in: a roll of tape runs along the seam and seals the box.
const INTRO_MS = 1800;
const ROLL = [0.04, 0.9];

const W = 30; // flap width (box-local units, along the tape)
const HF = 10; // flap depth, seam to hinge
const PPU = 96; // artwork pixels per unit
const FOV = 28;
const TAB = 1.15; // lifted grip at the free end of the tape

const clamp01 = (v) => Math.min(Math.max(v, 0), 1);
const range = (p, [a, b]) => clamp01((p - a) / (b - a));
const easeOutCubic = (t) => 1 - (1 - t) ** 3;
const easeInCubic = (t) => t * t * t;
const easeInOut = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

function random(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Tears a ragged, fibrous edge into a canvas strip along its top and bottom.
function tearEdges(ctx, width, height, depth, seed, fibres) {
  const rnd = random(seed);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = "destination-out";
  for (const top of [true, false]) {
    ctx.beginPath();
    ctx.moveTo(0, top ? 0 : height);
    let drift = 0;
    for (let x = 0; x <= width; x += 3 + rnd() * 9) {
      drift = drift * 0.82 + (rnd() - 0.5) * 0.6;
      const bite = depth * (0.35 + rnd() * 0.65 + Math.max(0, drift)) *
        (rnd() < 0.06 ? 2.1 : 1);
      ctx.lineTo(x, top ? bite : height - bite);
    }
    ctx.lineTo(width, top ? 0 : height);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalCompositeOperation = "source-over";
  if (fibres) {
    ctx.strokeStyle = fibres;
    ctx.lineWidth = 1.1;
    for (let i = 0; i < width / 4; i++) {
      const top = rnd() < 0.5;
      const x = rnd() * width;
      const y = top ? depth * (0.5 + rnd()) : height - depth * (0.5 + rnd());
      const len = 2 + rnd() * depth * 0.9;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + (rnd() - 0.5) * len, y + (top ? -len : len));
      ctx.stroke();
    }
  }
  ctx.restore();
}

export async function createParcelScene(host, { reducedMotion, onFailure, onFrame }) {
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: false,
    powerPreference: "low-power",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setClearColor(0x0d0d0b);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.35;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 220);

  // Ordered (Bayer) dither over the finished frame, in 2-CSS-px cells, so
  // gradients and lighting break into a fine printed pattern.
  const composer = new EffectComposer(
    renderer,
    new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }),
  );
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new OutputPass());
  const dither = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, uCell: { value: 2 }, uLevels: { value: 14 } },
    vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform sampler2D tDiffuse; uniform float uCell; uniform float uLevels; varying vec2 vUv;
      float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
      float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
      float bayer8(vec2 a) { return bayer4(0.5 * a) * 0.25 + bayer2(a); }
      void main() {
        vec4 c = texture2D(tDiffuse, vUv);
        float t = bayer8(floor(gl_FragCoord.xy / uCell)) - 0.5;
        vec3 q = floor(c.rgb * uLevels + 0.5 + t) / uLevels;
        gl_FragColor = vec4(mix(c.rgb, q, 0.8), 1.0);
      }`,
  });
  composer.addPass(dither);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();

  scene.add(new THREE.AmbientLight(0xfff1dc, 1.1));
  const key = new THREE.DirectionalLight(0xfff2db, 3.2);
  key.position.set(-10, 12, 18);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, {
    left: -26, right: 26, top: 22, bottom: -22, near: 1, far: 70,
  });
  key.shadow.bias = -0.0008;
  key.shadow.normalBias = 0.02;
  key.shadow.radius = 4;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xc8d7e4, 0.55);
  rim.position.set(7, -2, 5);
  scene.add(rim);

  const loader = new THREE.TextureLoader();
  const [cardboard, adhesive] = await Promise.all([
    loader.loadAsync("/assets/cardboard.png"),
    loader.loadAsync("/assets/tape.png"),
  ]);
  await Promise.all([
    document.fonts.load("800 48px Manrope"),
    document.fonts.load("400 48px Manrope"),
  ]);
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  cardboard.colorSpace = THREE.SRGBColorSpace;
  cardboard.wrapS = cardboard.wrapT = THREE.RepeatWrapping;
  cardboard.repeat.set(4.5, 3);
  adhesive.colorSpace = THREE.SRGBColorSpace;

  // ---------- Flap artwork: big print, painted wordmark, 7-day sticker ----------
  const artwork = document.createElement("canvas");
  artwork.width = W * PPU;
  artwork.height = 2 * HF * PPU;
  const art = artwork.getContext("2d");
  const artTexture = new THREE.CanvasTexture(artwork);
  artTexture.colorSpace = THREE.SRGBColorSpace;
  artTexture.anisotropy = anisotropy;

  // Chalk lettering: a clean heavy face, hand-set letter by letter, then
  // dragged chalk grain and a faint dust halo.
  const chalk = document.createElement("canvas");
  const chalkDust = document.createElement("canvas");
  {
    const FS = 240;
    const g = chalk.getContext("2d");
    g.font = `800 ${FS}px Manrope`;
    const letters = [..."reship"];
    const track = 10;
    const widths = letters.map((l) => g.measureText(l).width);
    const width = Math.ceil(widths.reduce((a, b) => a + b + track, 0)) + 80;
    chalk.width = chalkDust.width = width;
    chalk.height = chalkDust.height = 330;
    const rnd = random(5);
    const setLetters = (ctx, jitter) => {
      ctx.font = `800 ${FS}px Manrope`;
      ctx.textBaseline = "alphabetic";
      let x = 40;
      letters.forEach((l, i) => {
        ctx.save();
        ctx.translate(x + widths[i] / 2 + jitter[0], 250 + Math.sin(i * 1.7) * 5 + jitter[1]);
        ctx.rotate(((i % 2 ? 1 : -1) * (0.6 + (i * 37) % 5 * 0.25) * Math.PI) / 180);
        ctx.fillText(l, -widths[i] / 2, 0);
        ctx.restore();
        x += widths[i] + track;
      });
    };
    g.fillStyle = "#fff";
    // Several faint, slightly offset passes rough up the edges like chalk.
    for (let i = 0; i < 7; i++) {
      g.globalAlpha = i === 0 ? 1 : 0.28;
      setLetters(g, i === 0 ? [0, 0] : [(rnd() - 0.5) * 4, (rnd() - 0.5) * 4]);
    }
    g.globalAlpha = 1;
    // Grain: chalk skips over the board's tooth, in short angled drags.
    g.globalCompositeOperation = "destination-out";
    for (let i = 0; i < 9000; i++) {
      g.globalAlpha = 0.25 + rnd() * 0.7;
      g.beginPath();
      g.arc(rnd() * width, rnd() * 330, 0.5 + rnd() * 1.5, 0, Math.PI * 2);
      g.fill();
    }
    g.lineCap = "round";
    g.strokeStyle = "#000";
    for (let i = 0; i < 520; i++) {
      g.globalAlpha = 0.25 + rnd() * 0.55;
      g.lineWidth = 0.8 + rnd() * 2.2;
      const x = rnd() * width,
        y = rnd() * 330,
        len = 8 + rnd() * 34;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + len * 0.94, y - len * 0.34);
      g.stroke();
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-in";
    g.fillStyle = "#efe9dc";
    g.fillRect(0, 0, width, 330);
    g.globalCompositeOperation = "source-over";
    const d = chalkDust.getContext("2d");
    // A board-dark rub behind the letters keeps them legible where they
    // cross the cream print; on the black board it disappears.
    d.filter = "blur(5px)";
    d.lineJoin = "round";
    d.lineWidth = 26;
    d.strokeStyle = "rgba(22,20,17,.92)";
    d.fillStyle = "rgba(22,20,17,.92)";
    const strokeLetters = (ctx) => {
      ctx.font = `800 ${FS}px Manrope`;
      let x = 40;
      letters.forEach((l, i) => {
        ctx.save();
        ctx.translate(x + widths[i] / 2, 250 + Math.sin(i * 1.7) * 5);
        ctx.rotate(((i % 2 ? 1 : -1) * (0.6 + (i * 37) % 5 * 0.25) * Math.PI) / 180);
        ctx.strokeText(l, -widths[i] / 2, 0);
        ctx.fillText(l, -widths[i] / 2, 0);
        ctx.restore();
        x += widths[i] + track;
      });
    };
    strokeLetters(d);
    d.filter = "blur(9px)";
    d.fillStyle = "rgba(239,233,220,.16)";
    setLetters(d, [0, 2]);
  }

  // Maps world units (y down, so text draws upright) onto the rotated flap canvas.
  function worldTransform(ctx, angle) {
    const c = Math.cos(angle) * PPU,
      s = Math.sin(angle) * PPU;
    ctx.setTransform(c, s, -s, c, (W / 2) * PPU, HF * PPU);
  }
  function screenTransform(ctx, view) {
    worldTransform(ctx, view.angle);
    ctx.scale(view.upp, view.upp);
    ctx.translate(-view.w / 2, -view.h / 2);
  }

  function drawArtwork(view) {
    art.setTransform(1, 0, 0, 1, 0, 0);
    art.fillStyle = art.createPattern(cardboard.image, "repeat");
    art.fillRect(0, 0, artwork.width, artwork.height);
    art.fillStyle = "rgba(0,0,0,.18)";
    art.fillRect(0, 0, artwork.width, artwork.height);

    // Oversized print, laid out on the original 2048 × 1400 board.
    worldTransform(art, view.angle);
    art.translate(view.shiftX - 10, -6.836);
    art.scale(1 / 102.4, 1 / 102.4);
    art.translate(1040, 700);
    art.rotate(-0.16);
    art.fillStyle = "#eee3c7";
    art.font = "800 1190px Manrope";
    art.textBaseline = "alphabetic";
    art.fillText("re", -430, -5);
    art.fillText("ship", -700, 1040);

    // The rest is placed in screen pixels so it tracks the responsive layout.
    screenTransform(art, view);
    const { w, h, mobile } = view;
    // Chalked along the top edge of the tape, so it follows the ribbon.
    {
      const size = mobile ? 1.3 : Math.min(Math.max(view.h * view.upp * 0.22, 2), 2.35);
      const cw = (chalk.width / 240) * size,
        ch = (chalk.height / 240) * size;
      art.save();
      worldTransform(art, 0);
      // Canvas y runs down; the chalk baseline sits just above the tape.
      const x = view.start + TAB + (mobile ? 0.15 : 0.35);
      const y = -(view.tapeWidth / 2 + 0.16) - (250 / 240) * size;
      art.drawImage(chalkDust, x - (40 / 240) * size, y, cw, ch);
      art.drawImage(chalk, x - (40 / 240) * size, y, cw, ch);
      art.restore();
    }

    const sticker = mobile
      ? { w: 176, h: 104, right: 0.08, bottom: 0.25, rot: -9, big: 39, mid: 12, small: 5, pad: 14 }
      : { w: 330, h: 176, right: 0.055, bottom: 0.27, rot: -13, big: Math.min(Math.max(w * 0.05, 38), 71), mid: 18, small: 7, pad: 24 };
    art.save();
    art.translate(
      w * (1 - sticker.right) - sticker.w / 2,
      h * (1 - sticker.bottom) - sticker.h / 2,
    );
    art.rotate((sticker.rot * Math.PI) / 180);
    const x0 = -sticker.w / 2,
      y0 = -sticker.h / 2;
    art.shadowColor = "rgba(0,0,0,.35)";
    art.shadowBlur = 14;
    art.shadowOffsetY = 7;
    art.fillStyle = "rgba(24,24,21,.86)";
    art.fillRect(x0, y0, sticker.w, sticker.h);
    art.shadowColor = "transparent";
    const sheen = art.createLinearGradient(x0, y0, x0 + sticker.w, y0 + sticker.h);
    sheen.addColorStop(0, "rgba(255,250,235,.10)");
    sheen.addColorStop(0.45, "rgba(255,250,235,.02)");
    sheen.addColorStop(0.62, "rgba(255,250,235,.09)");
    sheen.addColorStop(1, "rgba(255,250,235,.01)");
    art.fillStyle = sheen;
    art.fillRect(x0, y0, sticker.w, sticker.h);
    art.strokeStyle = "rgba(214,206,186,.4)";
    art.lineWidth = 1;
    art.strokeRect(x0 + 0.5, y0 + 0.5, sticker.w - 1, sticker.h - 1);
    art.fillStyle = "#ece2ca";
    art.textBaseline = "alphabetic";
    art.font = `800 ${sticker.big}px Manrope`;
    art.letterSpacing = `${mobile ? -1.5 : -3}px`;
    const bigY = y0 + sticker.pad + sticker.big * 0.86;
    art.fillText("7 DAYS", x0 + sticker.pad, bigY);
    art.fillRect(x0 + sticker.pad, bigY + sticker.big * 0.16, sticker.w - sticker.pad * 2, mobile ? 2 : 3);
    art.letterSpacing = "-0.5px";
    art.font = `800 ${sticker.mid}px Manrope`;
    const midY = bigY + sticker.big * 0.16 + sticker.mid * 1.5;
    art.fillText("Review + fulfillment", x0 + sticker.pad, midY);
    art.letterSpacing = "1px";
    art.font = `400 ${sticker.small}px Manrope`;
    art.fillText("FROM SUBMISSION TO RESHIP", x0 + sticker.pad, midY + sticker.small * 2.6);
    art.letterSpacing = "0px";
    art.restore();
    artTexture.needsUpdate = true;
  }

  // ---------- Kraft interior ----------
  const kraftCanvas = document.createElement("canvas");
  kraftCanvas.width = kraftCanvas.height = 512;
  {
    const k = kraftCanvas.getContext("2d");
    k.fillStyle = "#7b5c3a";
    k.fillRect(0, 0, 512, 512);
    k.globalAlpha = 0.45;
    k.globalCompositeOperation = "soft-light";
    k.drawImage(cardboard.image, 0, 0, 512, 512);
    k.globalCompositeOperation = "source-over";
    const rnd = random(3);
    for (let i = 0; i < 900; i++) {
      k.globalAlpha = 0.05 + rnd() * 0.08;
      k.fillStyle = rnd() < 0.5 ? "#2b1d10" : "#c9a77a";
      k.fillRect(rnd() * 512, rnd() * 512, 1 + rnd() * 18, 1);
    }
    k.globalAlpha = 1;
  }
  const kraft = new THREE.CanvasTexture(kraftCanvas);
  kraft.colorSpace = THREE.SRGBColorSpace;
  kraft.wrapS = kraft.wrapT = THREE.RepeatWrapping;
  kraft.repeat.set(6, 4);

  // ---------- Materials ----------
  const artMaterial = new THREE.MeshStandardMaterial({
    map: artTexture,
    bumpMap: cardboard,
    bumpScale: 0.035,
    roughness: 0.89,
    metalness: 0,
  });
  const kraftMaterial = new THREE.MeshStandardMaterial({
    map: kraft,
    roughness: 1,
    bumpMap: kraft,
    bumpScale: 0.02,
  });
  const interiorMaterial = new THREE.MeshStandardMaterial({
    map: kraft,
    color: 0x7a6b5a,
    roughness: 1,
    side: THREE.BackSide,
  });
  const edgeMaterial = new THREE.MeshStandardMaterial({
    color: 0xa58459,
    roughness: 1,
  });

  // ---------- Box: two flaps meeting under the tape ----------
  const box = new THREE.Group();
  scene.add(box);
  const flaps = [1, -1].map((sign) => {
    const hinge = new THREE.Group();
    hinge.position.y = sign * HF;
    const faceGeometry = new THREE.PlaneGeometry(W, HF);
    const uv = faceGeometry.attributes.uv;
    for (let i = 0; i < uv.count; i++)
      uv.setY(i, uv.getY(i) * 0.5 + (sign === 1 ? 0.5 : 0));
    const face = new THREE.Mesh(faceGeometry, artMaterial);
    face.position.set(0, (-sign * HF) / 2, 0.05);
    face.castShadow = face.receiveShadow = true;
    const back = new THREE.Mesh(new THREE.PlaneGeometry(W, HF), kraftMaterial);
    back.rotation.y = Math.PI;
    back.position.set(0, (-sign * HF) / 2, -0.05);
    back.receiveShadow = true;
    // The cut edge of the board shows as the flap lifts.
    const edge = new THREE.Mesh(new THREE.BoxGeometry(W, 0.03, 0.094), edgeMaterial);
    edge.position.set(0, -sign * (HF - 0.015), 0);
    hinge.add(face, back, edge);
    box.add(hinge);
    return { hinge, sign, range: sign === 1 ? TOP_FLAP : BOTTOM_FLAP };
  });

  const depth = 7;
  // Dark table, only seen past the box ends from overhead.
  const table = new THREE.Mesh(
    new THREE.PlaneGeometry(400, 400),
    new THREE.MeshStandardMaterial({ color: 0x15120f, roughness: 0.9 }),
  );
  table.position.z = -depth - 0.1;
  table.receiveShadow = true;
  scene.add(table);
  const interior = new THREE.Mesh(
    new THREE.BoxGeometry(W, 2 * HF, depth),
    interiorMaterial,
  );
  interior.position.z = -depth / 2 - 0.06;
  interior.receiveShadow = true;
  box.add(interior);
  const glow = new THREE.PointLight(0xffc690, 0, 30, 1.4);
  glow.position.set(0, 0, -4.2);
  box.add(glow);
  // ---------- Torn board under the tape ----------
  const scarCanvas = document.createElement("canvas");
  scarCanvas.width = 2048;
  scarCanvas.height = 192;
  {
    const sc = scarCanvas.getContext("2d");
    const rnd = random(11);
    sc.fillStyle = "#cdb58c";
    sc.fillRect(0, 0, 2048, 192);
    for (let i = 0; i < 5200; i++) {
      sc.globalAlpha = 0.12 + rnd() * 0.3;
      sc.fillStyle = rnd() < 0.55 ? "#efe2c3" : "#9c8158";
      sc.fillRect(rnd() * 2048, rnd() * 192, 3 + rnd() * 26, 0.6 + rnd());
    }
    sc.globalAlpha = 1;
    // Islands of the printed top layer the tape failed to lift.
    for (let i = 0; i < 70; i++) {
      const top = rnd() < 0.5;
      const x = rnd() * 2048,
        w = 18 + rnd() * 120,
        h = 10 + rnd() * 34;
      sc.fillStyle = "#1f1e1a";
      sc.beginPath();
      sc.moveTo(x, top ? 0 : 192);
      for (let t = 0; t <= 1; t += 0.12)
        sc.lineTo(x + t * w, top ? h * (0.4 + rnd() * 0.6) * Math.sin(t * Math.PI) : 192 - h * (0.4 + rnd() * 0.6) * Math.sin(t * Math.PI));
      sc.closePath();
      sc.fill();
    }
    // Soft shadow where the board lip stands above the tear.
    for (const top of [true, false]) {
      const gr = sc.createLinearGradient(0, top ? 0 : 192, 0, top ? 34 : 158);
      gr.addColorStop(0, "rgba(20,14,8,.55)");
      gr.addColorStop(1, "rgba(20,14,8,0)");
      sc.fillStyle = gr;
      sc.fillRect(0, top ? 0 : 158, 2048, 34);
    }
    tearEdges(sc, 2048, 192, 13, 19, "rgba(224,206,170,.9)");
  }
  const scarTexture = new THREE.CanvasTexture(scarCanvas);
  scarTexture.colorSpace = THREE.SRGBColorSpace;
  scarTexture.anisotropy = anisotropy;
  const scarUniforms = { uFront: { value: -99 }, uStart: { value: 0 }, uLength: { value: 1 } };
  const scarMaterial = new THREE.MeshStandardMaterial({
    map: scarTexture,
    roughness: 1,
    alphaTest: 0.5,
    transparent: false,
  });
  scarMaterial.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, scarUniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uStart;\nuniform float uLength;\nvarying vec2 vScar;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvScar = vec2(uStart + (position.x + 0.5) * uLength, uv.y);");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uFront;\nvarying vec2 vScar;")
      .replace(
        "#include <clipping_planes_fragment>",
        "#include <clipping_planes_fragment>\nfloat ragged = sin(vScar.y * 157.0) * 0.035 + sin(vScar.y * 61.0 + 1.3) * 0.05;\nif (vScar.x > uFront + ragged) discard;",
      );
  };
  scarMaterial.customProgramCacheKey = () => "reship-scar";
  const scars = flaps.map(({ hinge, sign }) => {
    const geometry = new THREE.PlaneGeometry(1, 1);
    const uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++)
      uv.setY(i, uv.getY(i) * 0.5 + (sign === 1 ? 0.5 : 0));
    const mesh = new THREE.Mesh(geometry, scarMaterial);
    mesh.receiveShadow = true;
    mesh.userData.sign = sign;
    hinge.add(mesh);
    return mesh;
  });

  // ---------- Tape: printed strip bent around a travelling peel front ----------
  const print = document.createElement("canvas");
  print.width = 4096;
  print.height = 320;
  const ink = print.getContext("2d");
  const printTexture = new THREE.CanvasTexture(print);
  printTexture.colorSpace = THREE.SRGBColorSpace;
  printTexture.anisotropy = anisotropy;
  // Adhesive side: same torn outline, plain glue-coated film with only a
  // faint ghost of the print showing through.
  const backPrint = document.createElement("canvas");
  backPrint.width = print.width;
  backPrint.height = print.height;
  const backInk = backPrint.getContext("2d");
  const backTexture = new THREE.CanvasTexture(backPrint);
  backTexture.colorSpace = THREE.SRGBColorSpace;
  backTexture.anisotropy = anisotropy;

  function drawTape(view) {
    const { length, tapeWidth, visible } = view;
    ink.setTransform(1, 0, 0, 1, 0, 0);
    ink.globalCompositeOperation = "source-over";
    ink.clearRect(0, 0, print.width, print.height);
    for (let x = 0; x < print.width; x += 512)
      ink.drawImage(adhesive.image, x, 0, 512, print.height);
    const sheen = ink.createLinearGradient(0, 0, 0, print.height);
    sheen.addColorStop(0, "rgba(255,190,140,.10)");
    sheen.addColorStop(0.5, "rgba(255,255,255,0)");
    sheen.addColorStop(1, "rgba(60,10,0,.12)");
    ink.fillStyle = sheen;
    ink.fillRect(0, 0, print.width, print.height);

    // Work in hundredths of a world unit along and across the strip.
    const sx = print.width / length / 100,
      sy = print.height / tapeWidth / 100;
    ink.setTransform(sx, 0, 0, sy, 0, 0);
    const H = tapeWidth * 100;
    // Hazard-striped grip tab.
    ink.save();
    ink.beginPath();
    ink.rect(0, 0, TAB * 100, H);
    ink.clip();
    ink.fillStyle = "#1c1813";
    for (let x = -H; x < TAB * 100 + H; x += 34) {
      ink.beginPath();
      ink.moveTo(x, H);
      ink.lineTo(x + 16, H);
      ink.lineTo(x + 16 + H * 0.6, 0);
      ink.lineTo(x + H * 0.6, 0);
      ink.fill();
    }
    ink.restore();
    ink.fillStyle = "#1c1813";
    ink.fillRect(TAB * 100 - 4, 0, 4, H);

    // Big, bold packaging print sized to the visible run of tape.
    const label = "PULL TO OPEN";
    ink.font = "800 100px Manrope";
    ink.letterSpacing = "1px";
    const ratio = ink.measureText(label).width / 100;
    const room = visible - TAB - 0.5;
    const fontSize = Math.min(tapeWidth * 0.84, room / (ratio + 0.95)) * 100;
    ink.font = `800 ${fontSize}px Manrope`;
    ink.textBaseline = "middle";
    const textX = TAB * 100 + 34;
    const textY = H / 2 + fontSize * 0.04;
    ink.fillText(label, textX, textY);
    // Arrow drawn as strokes so it carries the same weight as the type.
    const ax = textX + ratio * fontSize + fontSize * 0.28,
      aw = fontSize * 0.58,
      ah = fontSize * 0.22;
    ink.strokeStyle = "#1c1813";
    ink.lineWidth = fontSize * 0.13;
    ink.lineCap = "round";
    ink.lineJoin = "round";
    ink.beginPath();
    ink.moveTo(ax, textY);
    ink.lineTo(ax + aw, textY);
    ink.moveTo(ax + aw - ah, textY - ah);
    ink.lineTo(ax + aw, textY);
    ink.lineTo(ax + aw - ah, textY + ah);
    ink.stroke();
    ink.letterSpacing = "0px";

    tearEdges(ink, print.width, print.height, (print.height / tapeWidth) * 0.045, 5, "rgba(255,226,196,.85)");
    // Torn free end.
    ink.setTransform(1, 0, 0, 1, 0, 0);
    ink.globalCompositeOperation = "destination-out";
    const rnd = random(23);
    ink.beginPath();
    ink.moveTo(0, 0);
    for (let y = 0; y <= print.height; y += 6 + rnd() * 10)
      ink.lineTo(4 + rnd() * 22, y);
    ink.lineTo(0, print.height);
    ink.fill();
    ink.globalCompositeOperation = "source-over";
    printTexture.needsUpdate = true;
    backInk.globalCompositeOperation = "source-over";
    backInk.clearRect(0, 0, backPrint.width, backPrint.height);
    backInk.drawImage(print, 0, 0);
    backInk.globalCompositeOperation = "source-in";
    backInk.fillStyle = "#e9a46e";
    backInk.fillRect(0, 0, backPrint.width, backPrint.height);
    backInk.globalCompositeOperation = "source-atop";
    backInk.globalAlpha = 0.1;
    backInk.drawImage(print, 0, 0);
    backInk.globalAlpha = 0.18;
    const glue = random(41);
    for (let i = 0; i < 1400; i++) {
      backInk.fillStyle = glue() < 0.5 ? "#fff3e2" : "#8a4b22";
      backInk.fillRect(glue() * backPrint.width, glue() * backPrint.height, 2 + glue() * 30, 1 + glue() * 2);
    }
    backInk.globalAlpha = 1;
    backInk.globalCompositeOperation = "source-over";
    backTexture.needsUpdate = true;
  }

  const tapeGeometry = new THREE.PlaneGeometry(1, 1, 300, 8);
  const tapeBase = tapeGeometry.attributes.position.array.slice();
  const tapeFront = new THREE.MeshPhysicalMaterial({
    map: printTexture,
    alphaTest: 0.5,
    transparent: true,
    roughness: 0.32,
    clearcoat: 0.35,
    clearcoatRoughness: 0.3,
    envMap: environment,
    envMapIntensity: 0.16,
    side: THREE.FrontSide,
    shadowSide: THREE.DoubleSide,
  });
  // The adhesive side: matte glue film, print only faintly through.
  const tapeBack = new THREE.MeshStandardMaterial({
    map: backTexture,
    alphaTest: 0.5,
    transparent: true,
    roughness: 0.85,
    side: THREE.BackSide,
  });
  const tape = new THREE.Group();
  const tapeMeshFront = new THREE.Mesh(tapeGeometry, tapeFront);
  const tapeMeshBack = new THREE.Mesh(tapeGeometry, tapeBack);
  tapeMeshFront.castShadow = true;
  // The strip is re-shaped every frame (roll, peel), so its bounds go stale.
  tapeMeshFront.frustumCulled = tapeMeshBack.frustumCulled = false;
  tapeMeshFront.receiveShadow = tapeMeshBack.receiveShadow = true;
  tape.add(tapeMeshFront, tapeMeshBack);
  tape.position.z = 0.066;
  box.add(tape);

  // ---------- Layout ----------
  const view = { w: 1, h: 1, mobile: false, angle: 0.33, upp: 0.01, shiftX: 0, length: 1, tapeWidth: 1.6, visible: 1, start: 0, end: W / 2, distance: 20 };
  let raf = 0,
    last = 0,
    target = 0,
    current = 0,
    dirty = true,
    alive = true,
    visible = true;

  function resize() {
    const rect = host.getBoundingClientRect();
    const w = rect.width,
      h = rect.height;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(w, h);
    dither.uniforms.uCell.value = 2 * renderer.getPixelRatio();
    const aspect = w / h;
    const mobile = aspect < 0.8;
    const viewHeight = mobile ? 13.5 : 10;
    const halfH = viewHeight / 2,
      halfW = halfH * aspect;
    Object.assign(view, {
      w, h, mobile,
      angle: mobile ? 0.436 : 0.33,
      upp: viewHeight / h,
      shiftX: mobile ? -2.8 : 0,
      tapeWidth: mobile ? 1.3 : 1.6,
      distance: halfH / Math.tan(THREE.MathUtils.degToRad(FOV / 2)),
    });
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    box.rotation.z = view.angle;
    box.updateMatrixWorld();
    placeOverhead();
    // Where the seam leaves the screen, measured along the tape.
    const run = Math.min(halfW / Math.cos(view.angle), halfH / Math.sin(view.angle));
    view.start = -run + 0.55;
    view.end = W / 2;
    view.length = view.end - view.start;
    view.visible = run * 2 - 0.55;
    drawArtwork(view);
    drawTape(view);
    scarUniforms.uStart.value = view.start;
    scarUniforms.uLength.value = view.length;
    const scarWidth = view.tapeWidth / 2 + 0.07;
    for (const mesh of scars) {
      const sign = mesh.userData.sign;
      mesh.scale.set(view.length, scarWidth, 1);
      // Hinge-local: the seam sits at -sign * HF.
      mesh.position.set((view.start + view.end) / 2, -sign * HF + (sign * scarWidth) / 2, 0.056);
    }
    dirty = true;
    request();
  }

  // Tape roll for the intro: everything past `layFront` is still wound on a
  // roll whose bottom touches the box at the front.
  const CORE = 0.5,
    PLY = 0.03;
  function deformTape(p, layFront = Infinity, rollLift = 0) {
    const { start, length, tapeWidth } = view;
    const k = PLY / (2 * Math.PI);
    const outer = Math.sqrt(CORE * CORE + Math.max(0, view.end - layFront) * PLY / Math.PI);
    const tear = easeInOut(range(p, TEAR));
    // Stick-slip: the front lurches rather than wiping smoothly.
    const f = tear + 0.016 * Math.sin(tear * Math.PI * 16) * Math.sin(tear * Math.PI);
    const front0 = start + TAB;
    const front = front0 + f * (view.end + 1.5 - front0);
    const radius = 0.42 + 0.2 * tear;
    // Early on the strip folds back flat over itself; as it frees up it lifts.
    const bend = Math.PI * (0.93 - 0.13 * tear);
    const dx = -Math.cos(bend),
      dz = Math.sin(bend);
    const pos = tapeGeometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const u = tapeBase[i * 3] + 0.5;
      const y = tapeBase[i * 3 + 1] * tapeWidth;
      const x = start + u * length;
      let nx = x,
        ny = y,
        nz = 0;
      if (x < front) {
        const d = front - x;
        const a = Math.min(d / radius, bend);
        nx = front - radius * Math.sin(a);
        nz = radius * (1 - Math.cos(a));
        const s = Math.max(0, d - radius * bend);
        if (s > 0) {
          nx += s * dx;
          nz += s * dz;
          // A long free strip twists and sags under its own weight.
          nz += y * s * 0.045;
          ny += s * s * 0.006;
          if (nz > 8) nz = 8 + (nz - 8) * 0.25;
        }
      }
      // Tension ripple just ahead of the tear.
      const ahead = x - front;
      if (ahead > 0 && tear > 0 && tear < 1)
        nz += Math.exp(-ahead * 5) * 0.035 * (0.5 + 0.5 * Math.sin(y * 9 + p * 70));
      if (x > layFront) {
        const d = x - layFront;
        const theta = (outer - Math.sqrt(Math.max(outer * outer - 2 * k * d, 0))) / k;
        const r = outer - k * theta;
        nx = layFront + r * Math.sin(theta);
        nz = outer - r * Math.cos(theta) + rollLift;
        ny = y;
      }
      pos.setXYZ(i, nx, ny, nz);
    }
    pos.needsUpdate = true;
    tapeGeometry.computeVertexNormals();
    scarUniforms.uFront.value = front;

    const away = easeInCubic(range(p, DETACH));
    tape.position.set(away * 9 * dx, 0, 0.066 + away * 6 * dz);
    tape.rotation.y = -away * 0.5;
    tapeFront.opacity = tapeBack.opacity = 1 - range(p, [0.4, 0.46]);
    tape.visible = p < 0.46;
  }

  let intro = 1,
    introStart = 0,
    introDone = null;
  function update(p) {
    const laying = intro < 1;
    deformTape(
      p,
      // The roll enters from off-screen left and runs off the right edge.
      laying ? view.start - 1.8 + easeInOut(range(intro, ROLL)) * (view.end + 2.4 - view.start) : Infinity,
      0,
    );

    for (const { hinge, sign, range: span } of flaps) {
      const t = range(p, span);
      // Cardboard springs once the seal lets go.
      const angle = 0.06 * range(p, [span[0] - 0.05, span[0]]) + 1.95 * easeInOut(t);
      hinge.rotation.x = -sign * angle;
    }
    const opening = range(p, [0.34, 0.8]);
    interior.visible = p > TOP_FLAP[0] - 0.06;
    const square = easeInOut(range(p, OVERHEAD));
    glow.intensity = 34 * easeOutCubic(opening) * (1 - 0.55 * square);
    // Lean over the box while it opens so the flaps read as hinged boards,
    // then rise square above it so its floor becomes the dashboard's desk.
    const lean = easeInOut(range(p, [0.28, 0.6])) * (1 - square);
    const from = new THREE.Vector3(-0.9 * lean, -2.6 * lean, view.distance * (1 - 0.06 * lean));
    camera.position.copy(from).lerp(overhead.position, square);
    camera.up.set(0, 1, 0).lerp(overhead.up, square).normalize();
    camera.lookAt(0, -0.2 * lean * (1 - square), (-2.5 * lean) * (1 - square) + overhead.target.z * square);
  }

  // Straight down over the open box, rolled so it sits square on screen:
  // long side across on landscape screens, down the screen on portrait.
  const overhead = { position: new THREE.Vector3(), up: new THREE.Vector3(), target: new THREE.Vector3() };
  function placeOverhead() {
    const a = view.angle;
    const portrait = view.w / view.h < 1;
    overhead.up.set(-Math.sin(a), Math.cos(a), 0);
    if (portrait) overhead.up.set(Math.cos(a), Math.sin(a), 0);
    const rimW = portrait ? 2 * HF : W,
      rimH = portrait ? W : 2 * HF;
    const tan = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const aspect = view.w / view.h;
    // Cover on landscape (walls frame every edge); fit width on portrait.
    const span = portrait ? rimW / aspect : Math.min(rimH, rimW / aspect) * 0.99;
    overhead.position.set(0, 0, span / (2 * tan));
    overhead.target.set(0, 0, -depth);
  }

  // Screen rectangle of the box floor, in CSS px, for laying out the desk.
  const floorCorner = new THREE.Vector3();
  function floorRect(inset = 0) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      floorCorner.set(sx * (W / 2 - inset), sy * (HF - inset), -depth - 0.06);
      box.localToWorld(floorCorner).project(camera);
      const x = (floorCorner.x * 0.5 + 0.5) * view.w,
        y = (-floorCorner.y * 0.5 + 0.5) * view.h;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    return { left: x0, top: y0, width: x1 - x0, height: y1 - y0 };
  }

  function frame(time) {
    raf = 0;
    if (!alive || !visible) return;
    const delta = Math.min((time - last) / 1000, 1) || 0.016;
    last = time;
    if (intro < 1 && introStart) {
      // Advance by capped frame time, so a slow first frame (shader compile)
      // plays the intro slower instead of skipping it.
      intro = Math.min(intro + (Math.min(delta, 1 / 30) * 1000) / INTRO_MS, 1);
      dirty = true;
      if (intro === 1) {
        introStart = 0;
        introDone?.();
      }
    }
    const diff = target - current;
    if (Math.abs(diff) > 0.0005) {
      current = reducedMotion ? target : current + diff * (1 - Math.exp(-delta * 7));
      dirty = true;
    } else current = target;
    if (dirty) {
      update(current);
      composer.render();
      onFrame?.(current);
      dirty = false;
    }
    if (Math.abs(target - current) > 0.0005 || (intro < 1 && introStart)) request();
  }
  function request() {
    if (!raf && alive && visible) raf = requestAnimationFrame(frame);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();
  const visibility = () => {
    visible = !document.hidden;
    if (visible) {
      last = 0;
      dirty = true;
      request();
    } else {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };
  document.addEventListener("visibilitychange", visibility);
  renderer.domElement.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    alive = false;
    cancelAnimationFrame(raf);
    onFailure();
  });
  return {
    // Plays the load-in; resolves when the box is sealed and framed.
    playIntro() {
      if (reducedMotion) return Promise.resolve();
      intro = 0;
      introStart = performance.now();
      dirty = true;
      request();
      return new Promise((resolve) => (introDone = resolve));
    },
    finishIntro() {
      if (intro >= 1) return;
      intro = 1;
      introStart = 0;
      dirty = true;
      request();
      introDone?.();
    },
    floorRect,
    // Dev capture: freeze the intro at a fraction.
    setIntro(value) {
      intro = THREE.MathUtils.clamp(value, 0, 1);
      introStart = 0;
      dirty = true;
      request();
      if (intro === 1) introDone?.();
    },
    setProgress(value, immediate = false) {
      target = THREE.MathUtils.clamp(value, 0, 1);
      if (immediate || reducedMotion) current = target;
      dirty = true;
      request();
    },
    dispose() {
      alive = false;
      cancelAnimationFrame(raf);
      observer.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      scene.traverse((o) => o.geometry?.dispose());
      for (const m of [artMaterial, kraftMaterial, interiorMaterial, edgeMaterial, scarMaterial, tapeFront, tapeBack])
        m.dispose();
      for (const t of [cardboard, adhesive, artTexture, kraft, scarTexture, printTexture, backTexture, environment])
        t.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
