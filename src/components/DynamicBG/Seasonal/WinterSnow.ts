import Global from "../../Global/Global.ts";
import { SpotifyPlayer } from "../../Global/SpotifyPlayer.ts";
import { PageContainer } from "../../Pages/PageView.ts";
import Fullscreen from "../../Utils/Fullscreen.ts";
import { onAnimationFrame } from "../../../utils/AnimationFrameLoop.ts";
import { $backgroundStyle, $showNpvDynamicBg } from "../../../utils/stores.ts";
import type { AudioAnalysisData, TimeInterval } from "../BackgroundAnimationController.ts";
import { getAudioAnalysisForTrack, getBackgroundStyle } from "../dynamicBackground.ts";
import { $winterAnswers, IsOnWinterList } from "./WinterTracks.ts";
import {
  $winterAvailable,
  $snowAlways,
  $snowAmount,
  $snowFrost,
  $snowReactsToMusic,
  $snowWhen,
  getSnowWhen,
} from "./WinterSnowSettings.tsx";

const WINTER_KEYWORDS = new RegExp(
  String.raw`(?<!\p{L})(${[
    String.raw`christmas\p{L}*`, "xmas", "x-mas", "navidad", String.raw`weihnacht\p{L}*`, String.raw`noël(?!\s+gallagher)`, "first noel",
    "jingle bells?", "santa claus", "santa baby", "santa tell me", "here comes santa", "sleigh ride", "mistletoe",
    "rudolph the red", "run,? rudolph,? run", "run,? run,? rudolph", "frosty the snow ?man", "winter wonderland", "let it snow", "silver bells",
    "happy holidays", "nutcracker", "little drummer boy", "carol of the bells", "silent night", "stille nacht",
    "oh?,? holy night", "deck the halls?", "god rest (ye|you)", "hark[!,]? the herald",
    "away in a manger", "oh?,? come,? all ye faithful", "oh?,? little town of bethlehem",
    "we wish you a merry", "angels we have heard", "oh?,? come,? oh?,? come,? emmanuel",
    "good king wenceslas", "we three kings", "in the bleak midwinter", "the holly and the ivy",
    "it came upon (a|the) midnight clear", "what child is this", "do you hear what i hear",
    "i saw three ships", "ding dong merrily", "oh?,? tannenbaum",
  ].join("|")})(?!\p{L})`,
  "iu"
);

export function IsWinterTrack(): boolean {
  if (SpotifyPlayer.GetContentType() === "episode") return false;
  const id = SpotifyPlayer.GetId();
  if (id && IsOnWinterList(id)) return true;
  const text = `${SpotifyPlayer.GetName() ?? ""}\n${SpotifyPlayer.GetAlbumName() ?? ""}`;
  return WINTER_KEYWORDS.test(text);
}

function isSnowTime(): boolean {
  if (SpotifyPlayer.GetContentType() === "episode") return false;
  const when = getSnowWhen();
  if (when === "none") return false;
  return when === "all" || IsWinterTrack();
}

type Flake = {
  x: number;
  y: number;
  depth: number;
  radius: number;
  fallSpeed: number;
  swayPhase: number;
  swaySpeed: number;
  swayAmount: number;
  opacity: number;
  fade: number;
};

const FLAKES_PER_FULL_HD = 240;
const MIN_FLAKES = 40;
const MAX_FLAKES = 400;
const MAX_FRAME_DELTA_S = 0.1;
// About 90 fps, minus vsync jitter: 60 and 100 Hz draw every frame, 120 and 144 Hz every 2nd, 240 Hz every 3rd.
const MIN_SNOW_FRAME_MS = 1000 / 90 - 1.5;
const FADE_OUT_MS = 1200;
const FLAKE_FADE_S = 0.8;
const FROST_REDRAW_DELAY_MS = 200;
const TEXT_REGION_INTERVAL_MS = 1000;
const TEXT_REGION_SAMPLE_LINES = 60;

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

let analysis: AudioAnalysisData | null = null;
let analysisUri: string | null = null;

const music = {
  energy: 0.5,
  speed: 1,
  wind: 0,
};

function loadAnalysis() {
  const uri = SpotifyPlayer.GetUri() ?? null;
  if (uri === analysisUri) return;
  analysisUri = uri;
  analysis = null;
  if (!uri || uri.startsWith("spotify:local:")) return;
  void getAudioAnalysisForTrack(uri)
    .then((data) => {
      if (analysisUri === uri) analysis = Array.isArray(data?.segments) ? data : null;
    })
    .catch(() => undefined);
}

function intervalAt<T extends TimeInterval>(list: T[], time: number): T | null {
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].start <= time) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const item = found >= 0 ? list[found] : null;
  return item && time < item.start + item.duration ? item : null;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const approach = (current: number, target: number, rate: number, dt: number) =>
  current + (target - current) * (1 - Math.exp(-rate * dt));

function updateMusic(dt: number, timestamp: number): number {
  const playing = SpotifyPlayer.IsPlaying;
  const reacts = $snowReactsToMusic.get();

  let loudness = 0.5;
  let beatPulse = 0;
  if (reacts && analysis) {
    const time = SpotifyPlayer.GetPosition() / 1000;
    const segment = intervalAt(analysis.segments, time);
    if (segment) loudness = clamp01((segment.loudness_max + 30) / 25);
    const beat = intervalAt(analysis.beats, time);
    if (beat && beat.confidence > 0.4) {
      beatPulse = Math.exp(-6 * ((time - beat.start) / beat.duration)) * beat.confidence;
    }
  }

  music.energy = approach(music.energy, loudness, 4, dt);
  const pace = reacts ? 0.75 + 0.7 * music.energy : 1;
  music.speed = approach(music.speed, playing ? pace : 0, 3, dt);

  const gust = Math.sin(timestamp * 0.00009) * (reacts ? 10 + 45 * music.energy : 15);
  music.wind = approach(music.wind, playing ? gust : 0, playing ? 1 : 3, dt);

  return music.speed + (playing ? 0.25 * beatPulse : 0);
}

const FROST_REACH = 0.1;
const FROST_CRYSTALS_PER_1000PX = 22;
const FROST_SEED = 0x5eed;

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawFrost(frost: HTMLCanvasElement, width: number, height: number) {
  const c = frost.getContext("2d");
  if (!c || width === 0 || height === 0) return;
  const dpr = frost.ownerDocument.defaultView?.devicePixelRatio ?? 1;
  frost.width = Math.round(width * dpr);
  frost.height = Math.round(height * dpr);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, width, height);

  const reach = Math.min(width, height) * FROST_REACH;
  const rand = seededRandom(FROST_SEED);

  const edges: [number, number, number, number][] = [
    [0, 0, 0, reach],
    [0, height, 0, height - reach],
    [0, 0, reach, 0],
    [width, 0, width - reach, 0],
  ];
  for (const [x0, y0, x1, y1] of edges) {
    const g = c.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, "rgba(225, 238, 255, 0.10)");
    g.addColorStop(1, "rgba(225, 238, 255, 0)");
    c.fillStyle = g;
    c.fillRect(0, 0, width, height);
  }
  for (const [cx, cy] of [[0, 0], [width, 0], [0, height], [width, height]]) {
    const g = c.createRadialGradient(cx, cy, 0, cx, cy, reach);
    g.addColorStop(0, "rgba(235, 244, 255, 0.12)");
    g.addColorStop(1, "rgba(235, 244, 255, 0)");
    c.fillStyle = g;
    c.fillRect(0, 0, width, height);
  }

  const nearEdge = (): [number, number, number] => {
    const depth = reach * rand() ** 3;
    const along = rand();
    switch (Math.floor(rand() * 4)) {
      case 0: return [along * width, depth, Math.PI / 2];
      case 1: return [along * width, height - depth, -Math.PI / 2];
      case 2: return [depth, along * height, 0];
      default: return [width - depth, along * height, Math.PI];
    }
  };

  c.lineCap = "round";
  const branch = (x: number, y: number, angle: number, length: number, level: number) => {
    const x2 = x + Math.cos(angle) * length;
    const y2 = y + Math.sin(angle) * length;
    c.globalAlpha = 0.07 + 0.05 * level;
    c.lineWidth = 0.35 + 0.25 * level;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x2, y2);
    c.stroke();
    if (level === 0) return;
    const forks = 2 + Math.floor(rand() * 3);
    for (let i = 1; i <= forks; i++) {
      const t = i / (forks + 1);
      const bx = x + (x2 - x) * t;
      const by = y + (y2 - y) * t;
      const sub = length * (0.45 - 0.25 * t);
      branch(bx, by, angle + Math.PI / 3, sub, level - 1);
      branch(bx, by, angle - Math.PI / 3, sub, level - 1);
    }
  };
  c.strokeStyle = "rgb(235, 244, 255)";
  const crystals = Math.round(((width + height) * 2) / 1000 * FROST_CRYSTALS_PER_1000PX);
  for (let i = 0; i < crystals; i++) {
    const [x, y, inward] = nearEdge();
    const angle = inward + (rand() - 0.5) * 1.6;
    branch(x, y, angle, reach * (0.12 + rand() * 0.28), 2);
  }

  c.fillStyle = "rgb(240, 247, 255)";
  const specks = Math.round((width + height) * 1.6);
  for (let i = 0; i < specks; i++) {
    const [x, y] = nearEdge();
    c.globalAlpha = 0.08 + rand() * 0.22;
    const r = 0.4 + rand() * 0.9;
    c.fillRect(x - r / 2, y - r / 2, r, r);
  }
  c.globalAlpha = 1;

  const inset = reach * 0.5;
  c.globalCompositeOperation = "destination-out";
  c.filter = `blur(${reach * 0.3 * dpr}px)`;
  c.fillStyle = "#000";
  c.beginPath();
  c.roundRect(inset, inset, width - inset * 2, height - inset * 2, reach * 0.8);
  c.fill();
  c.filter = "none";
  c.globalCompositeOperation = "source-over";
}

function makeSprite(doc: Document): HTMLCanvasElement {
  const size = 64;
  const el = doc.createElement("canvas");
  el.width = el.height = size;
  const c = el.getContext("2d");
  if (c) {
    const g = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, "rgba(255, 255, 255, 1)");
    g.addColorStop(0.3, "rgba(255, 255, 255, 0.9)");
    g.addColorStop(0.5, "rgba(230, 236, 245, 0.55)");
    g.addColorStop(0.7, "rgba(70, 85, 105, 0.22)");
    g.addColorStop(1, "rgba(70, 85, 105, 0)");
    c.fillStyle = g;
    c.fillRect(0, 0, size, size);
  }
  return el;
}

const FLAKE_VERTEX = `#version 300 es
in vec2 corner;
in vec4 flake;
uniform vec2 size;
out vec2 uv;
out float alpha;
void main() {
  uv = corner;
  alpha = flake.w;
  vec2 p = flake.xy + (corner * 2.0 - 1.0) * flake.z;
  gl_Position = vec4(p / size * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
}`;

const FLAKE_FRAGMENT = `#version 300 es
precision mediump float;
uniform sampler2D sprite;
in vec2 uv;
in float alpha;
out vec4 color;
void main() {
  color = texture(sprite, uv) * alpha;
}`;

type GlFlakes = {
  /** `data` holds x, y, radius and alpha per flake, in CSS pixels. */
  draw(data: Float32Array, count: number, width: number, height: number): void;
  /** Frees the context now rather than at GC, since a page only gets a handful of them. */
  dispose(): void;
};

/** All flakes in one instanced draw. Null when WebGL 2 isn't available, so the caller falls back to 2D. */
function createGlFlakes(canvas: HTMLCanvasElement, sprite: HTMLCanvasElement): GlFlakes | null {
  const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, antialias: false, depth: false });
  if (!gl) return null;
  let instances: WebGLBuffer | null = null;
  let sizeUniform: WebGLUniformLocation | null = null;
  let ready = false;

  const setup = () => {
    const shader = (type: number, source: string) => {
      const s = gl.createShader(type);
      if (!s) return null;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      return s;
    };
    const program = gl.createProgram();
    const vertex = shader(gl.VERTEX_SHADER, FLAKE_VERTEX);
    const fragment = shader(gl.FRAGMENT_SHADER, FLAKE_FRAGMENT);
    if (!program || !vertex || !fragment) return false;
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
    gl.useProgram(program);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(program, "corner");
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);

    instances = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, instances);
    const flake = gl.getAttribLocation(program, "flake");
    gl.enableVertexAttribArray(flake);
    gl.vertexAttribPointer(flake, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(flake, 1);

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sprite);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    sizeUniform = gl.getUniformLocation(program, "size");
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    return true;
  };

  ready = setup();
  if (!ready) {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }
  // The snow just stops while the GPU process recovers, and comes back with it.
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    ready = false;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    ready = setup();
  });

  return {
    draw(data, count, width, height) {
      if (!ready) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(sizeUniform, width, height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindBuffer(gl.ARRAY_BUFFER, instances);
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * 4), gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    },
    dispose() {
      ready = false;
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

type TextRegion = {
  axis: "x" | "y";
  elements: (host: HTMLElement) => Iterable<Element>;
};

class SnowLayer {
  readonly host: HTMLElement;
  private readonly textRegion: TextRegion;
  private readonly el: HTMLElement;
  private readonly flakesCanvas: HTMLCanvasElement;
  private readonly gl: GlFlakes | null;
  private readonly ctx: CanvasRenderingContext2D | null;
  private glData = new Float32Array(0);
  private readonly frost: HTMLCanvasElement;
  private readonly sprite: HTMLCanvasElement;
  private readonly resizeObserver: ResizeObserver;
  private readonly backgroundObserver: MutationObserver;
  private flakes: Flake[] = [];
  private flakeCount = 0;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private frostTimer: ReturnType<typeof setTimeout> | null = null;
  private frostDrawn = false;
  rendering = false;
  /** Flakes are still fading in or out. */
  fading = false;

  constructor(host: HTMLElement, textRegion: TextRegion) {
    this.host = host;
    this.textRegion = textRegion;
    const doc = host.ownerDocument;
    this.el = doc.createElement("div");
    this.el.classList.add("SpicySnow");
    this.el.setAttribute("aria-hidden", "true");
    this.frost = doc.createElement("canvas");
    this.frost.classList.add("SnowFrost");
    this.sprite = makeSprite(doc);
    const glCanvas = doc.createElement("canvas");
    this.gl = createGlFlakes(glCanvas, this.sprite);
    // A canvas that ever held a WebGL context can't give a 2D one, so the fallback gets a fresh canvas.
    this.flakesCanvas = this.gl ? glCanvas : doc.createElement("canvas");
    this.flakesCanvas.classList.add("SnowFlakes");
    this.ctx = this.gl ? null : this.flakesCanvas.getContext("2d");
    this.el.append(this.frost, this.flakesCanvas);
    host.prepend(this.el);
    this.keepAboveBackground();
    this.backgroundObserver = new MutationObserver(() => this.keepAboveBackground());
    this.backgroundObserver.observe(host, { childList: true });
    // The entry's size, not clientWidth: reading layout in here forced a layout on every frame of a sidebar animation.
    this.resizeObserver = new ResizeObserver(([entry]) => this.resize(entry.contentRect.width, entry.contentRect.height));
    this.resizeObserver.observe(this.el);
  }

  /** True on the 2D fallback, where every flake is its own draw call. */
  get drawsPerFlake(): boolean {
    return this.ctx !== null;
  }

  get isAttached(): boolean {
    return this.el.isConnected && this.el.parentElement === this.host;
  }

  private keepAboveBackground() {
    const backgrounds = this.host.querySelectorAll(":scope > .spicy-dynamic-bg");
    const last = backgrounds[backgrounds.length - 1];
    if (last && last.nextElementSibling !== this.el) last.after(this.el);
  }

  private resize(width = this.width, height = this.height) {
    if (!this.ctx && !this.gl) return;
    if (width === 0 || height === 0) return;
    const dpr = this.currentDpr();
    const scaleX = this.width ? width / this.width : 1;
    const scaleY = this.height ? height / this.height : 1;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.flakesCanvas.width = Math.round(width * dpr);
    this.flakesCanvas.height = Math.round(height * dpr);
    this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const flake of this.flakes) {
      flake.x *= scaleX;
      flake.y *= scaleY;
    }
    this.populate();
    this.scheduleFrostRedraw();
    if (this.rendering) {
      this.updateTextRegion();
      this.render(0, music.speed);
    }
  }

  private get hostWindow(): Window {
    return this.host.ownerDocument.defaultView ?? window;
  }

  private currentDpr(): number {
    return this.hostWindow.devicePixelRatio;
  }

  syncScale() {
    if (this.width && this.currentDpr() !== this.dpr) this.resize();
  }

  private makeFlake(randomY: boolean, fade: number): Flake {
    const depth = Math.random() ** 2;
    return {
      x: Math.random() * this.width,
      y: randomY ? Math.random() * this.height : -10,
      depth,
      radius: 2.5 + depth * 5,
      fallSpeed: 14 + depth * 46,
      swayPhase: Math.random() * Math.PI * 2,
      swaySpeed: 0.3 + Math.random() * 0.7,
      swayAmount: 6 + depth * 18,
      opacity: 0.4 + depth * 0.4,
      fade,
    };
  }

  populate() {
    if (this.width === 0 || this.height === 0) return;
    // 100% on the slider is a quarter of the base density; each further 100% is ten times as much snow.
    const amount = 0.25 * 10 ** (($snowAmount.get() - 100) / 100);
    const target = Math.round(((this.width * this.height) / (1920 * 1080)) * FLAKES_PER_FULL_HD * amount);
    const count = Math.round(Math.max(MIN_FLAKES * amount, Math.min(MAX_FLAKES * amount, target)));
    const fade = this.flakes.length === 0 ? 1 : 0;
    this.flakeCount = count;
    while (this.flakes.length < count) this.flakes.push(this.makeFlake(true, fade));
    this.fading = true;
  }

  redrawFrost() {
    if (this.frostTimer) clearTimeout(this.frostTimer);
    this.frostTimer = null;
    const on = $snowFrost.get();
    this.frost.hidden = !on;
    if (!on || this.width === 0 || this.height === 0) return;
    drawFrost(this.frost, this.width, this.height);
    this.frostDrawn = true;
  }

  private scheduleFrostRedraw() {
    if (!this.frostDrawn) {
      this.redrawFrost();
      return;
    }
    if (this.frostTimer) clearTimeout(this.frostTimer);
    this.frostTimer = setTimeout(() => this.redrawFrost(), FROST_REDRAW_DELAY_MS);
  }

  updateTextRegion() {
    const horizontal = this.textRegion.axis === "x";
    let start = Infinity;
    let end = -Infinity;
    let sampled = 0;
    const range = horizontal ? this.host.ownerDocument.createRange() : null;
    for (const element of this.textRegion.elements(this.host)) {
      if (sampled++ >= TEXT_REGION_SAMPLE_LINES) break;
      range?.selectNodeContents(element);
      const rect = range ? range.getBoundingClientRect() : element.getBoundingClientRect();
      if (rect.width === 0) continue;
      start = Math.min(start, horizontal ? rect.left : rect.top);
      end = Math.max(end, horizontal ? rect.right : rect.bottom);
    }
    const hasText = start < end;
    const hadText = this.el.classList.contains("AvoidText");
    this.el.classList.toggle("AvoidText", hasText);
    this.el.classList.toggle("AvoidTextY", hasText && !horizontal);
    if (!hasText) return;
    const hostRect = this.host.getBoundingClientRect();
    const origin = horizontal ? hostRect.left : hostRect.top;
    if (!hadText) this.flakesCanvas.style.transition = "--SnowTextStrength 1s ease";
    this.flakesCanvas.style.setProperty("--SnowTextStart", `${Math.round(start - origin)}px`);
    this.flakesCanvas.style.setProperty("--SnowTextEnd", `${Math.round(end - origin)}px`);
    if (!hadText) {
      const win = this.hostWindow;
      win.requestAnimationFrame(() => win.requestAnimationFrame(() => (this.flakesCanvas.style.transition = "")));
    }
  }

  render(dt: number, speed: number) {
    const { ctx, gl, width, height } = this;
    if ((!ctx && !gl) || width === 0 || height === 0) return;
    ctx?.clearRect(0, 0, width, height);
    if (gl && this.glData.length < this.flakes.length * 4) this.glData = new Float32Array(this.flakes.length * 8);
    const data = this.glData;
    let drawn = 0;
    this.fading = false;
    const fadeStep = dt / FLAKE_FADE_S;
    for (let i = 0; i < this.flakes.length; i++) {
      const flake = this.flakes[i];
      flake.fade = clamp01(flake.fade + (i < this.flakeCount ? fadeStep : -fadeStep));
      if (flake.fade !== (i < this.flakeCount ? 1 : 0)) this.fading = true;
      flake.y += flake.fallSpeed * speed * dt;
      flake.x += music.wind * (0.4 + 0.6 * flake.depth) * dt;
      flake.swayPhase += flake.swaySpeed * speed * dt;
      const margin = flake.radius + flake.swayAmount;
      if (flake.x < -margin) flake.x += width + margin * 2;
      else if (flake.x > width + margin) flake.x -= width + margin * 2;
      const x = flake.x + Math.sin(flake.swayPhase) * flake.swayAmount;
      if (flake.y - flake.radius > height) {
        Object.assign(flake, this.makeFlake(false, flake.fade));
        flake.y = -flake.radius;
        continue;
      }
      const alpha = flake.opacity * flake.fade;
      if (alpha === 0) continue;
      if (ctx) {
        const size = flake.radius * 2;
        ctx.globalAlpha = alpha;
        ctx.drawImage(this.sprite, x - flake.radius, flake.y - flake.radius, size, size);
        continue;
      }
      const j = drawn++ * 4;
      data[j] = x;
      data[j + 1] = flake.y;
      data[j + 2] = flake.radius;
      data[j + 3] = alpha;
    }
    if (ctx) ctx.globalAlpha = 1;
    else gl?.draw(data, drawn, width, height);
    while (this.flakes.length > this.flakeCount && this.flakes[this.flakes.length - 1].fade === 0) this.flakes.pop();
  }

  show() {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
    if (!this.rendering) {
      this.rendering = true;
      this.updateTextRegion();
    }
    this.hostWindow.requestAnimationFrame(() => {
      if (this.rendering && !this.hideTimer) this.el.classList.add("Visible");
    });
    syncLoop();
  }

  hide() {
    if (!this.rendering || this.hideTimer) return;
    this.el.classList.remove("Visible");
    this.hideTimer = setTimeout(() => {
      this.destroy();
      if (pageLayer === this) pageLayer = null;
      if (npvLayer === this) npvLayer = null;
      syncLoop();
    }, FADE_OUT_MS);
  }

  destroy() {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
    if (this.frostTimer) clearTimeout(this.frostTimer);
    this.frostTimer = null;
    this.rendering = false;
    this.backgroundObserver.disconnect();
    this.resizeObserver.disconnect();
    this.el.remove();
    this.gl?.dispose();
  }
}

const PAGE_TEXT: TextRegion = {
  axis: "x",
  elements: (host) => host.querySelectorAll(".LyricsContainer .line"),
};

const NPV_TEXT: TextRegion = {
  axis: "y",
  elements: (host) => host.querySelectorAll("#SpicyLyricsPage.CardMode .LyricsContainer"),
};

let pageLayer: SnowLayer | null = null;
let npvLayer: SnowLayer | null = null;

const layers = () => [pageLayer, npvLayer].filter((l): l is SnowLayer => l !== null);

function pageHost(): HTMLElement | null {
  if (!PageContainer || PageContainer.classList.contains("CardMode")) return null;
  if (getBackgroundStyle() !== "dynamic" && !$snowAlways.get()) return null;
  return PageContainer.querySelector<HTMLElement>(".ContentBox");
}

function npvHost(): HTMLElement | null {
  if (!$showNpvDynamicBg.get() || Fullscreen.IsOpen) return null;
  return document.querySelector<HTMLElement>("aside.spicy-dynamic-bg-in-this");
}

function syncLayer(current: SnowLayer | null, host: HTMLElement | null, on: boolean, text: TextRegion) {
  if (current && (!host || current.host !== host || !current.isAttached)) {
    current.destroy();
    current = null;
  }
  if (!host) return null;
  if (!on) {
    current?.hide();
    return current;
  }
  current ??= new SnowLayer(host, text);
  current.show();
  return current;
}

export function UpdateWinterSnow() {
  const on = isSnowTime() && (!reducedMotion.matches || $snowAlways.get());
  snowing = on;
  if (on) loadAnalysis();
  pageLayer = syncLayer(pageLayer, pageHost(), on, PAGE_TEXT);
  npvLayer = syncLayer(npvLayer, npvHost(), on, NPV_TEXT);
  syncLoop();
}

/** Paused, the flakes ease to a stop in mid-air, and then there's nothing new to draw. */
function isMoving(): boolean {
  const drawn = layers().filter((l) => l.rendering);
  if (drawn.length === 0) return false;
  return SpotifyPlayer.IsPlaying || music.speed > 0.01 || Math.abs(music.wind) > 0.5 || drawn.some((l) => l.fading);
}

let snowing = false;
let stopFrames: (() => void) | null = null;
let upkeepTimer: ReturnType<typeof setInterval> | null = null;
let lastTimestamp = 0;

function frame(timestamp: number) {
  // The 2D fallback costs a draw call per flake, so while a layer uses it, high-refresh displays draw
  // the snow on every 2nd or 3rd frame; skipping whole frames keeps the pacing even.
  const throttled = layers().some((l) => l.rendering && l.drawsPerFlake);
  if (throttled && lastTimestamp && timestamp - lastTimestamp < MIN_SNOW_FRAME_MS) return;
  const dt = lastTimestamp ? Math.min((timestamp - lastTimestamp) / 1000, MAX_FRAME_DELTA_S) : 0;
  lastTimestamp = timestamp;
  const speed = updateMusic(dt, timestamp);
  for (const layer of layers()) {
    if (layer.rendering) layer.render(dt, speed);
  }
}

function upkeep() {
  if (layers().some((l) => !l.isAttached) || npvLayer?.host !== (npvHost() ?? undefined)) {
    UpdateWinterSnow();
  }
  for (const layer of layers()) {
    if (!layer.rendering) continue;
    layer.syncScale();
    layer.updateTextRegion();
  }
}

function syncLoop() {
  const drawing = layers().some((l) => l.rendering);
  if (drawing && !stopFrames) {
    lastTimestamp = 0;
    stopFrames = onAnimationFrame(frame, isMoving);
  } else if (!drawing && stopFrames) {
    stopFrames();
    stopFrames = null;
  }
  const watching = drawing || snowing;
  if (watching && !upkeepTimer) {
    upkeepTimer = setInterval(upkeep, TEXT_REGION_INTERVAL_MS);
  } else if (!watching && upkeepTimer) {
    clearInterval(upkeepTimer);
    upkeepTimer = null;
  }
}

Global.Event.listen("page:open", UpdateWinterSnow);
Global.Event.listen("page:destroy", () => {
  pageLayer?.destroy();
  pageLayer = null;
  syncLoop();
});
Global.Event.listen("playback:songchange", () => {
  music.energy = 0.5;
  UpdateWinterSnow();
});
Global.Event.listen("fullscreen:open", UpdateWinterSnow);
Global.Event.listen("fullscreen:exit", UpdateWinterSnow);
$backgroundStyle.listen(UpdateWinterSnow);
$showNpvDynamicBg.listen(UpdateWinterSnow);
$winterAvailable.listen(UpdateWinterSnow);
$snowWhen.listen(UpdateWinterSnow);
// The answer can arrive after the song started, with its lyrics.
$winterAnswers.listen(UpdateWinterSnow);
$snowAlways.listen(UpdateWinterSnow);
$snowAmount.listen(() => {
  for (const layer of layers()) layer.populate();
});
$snowFrost.listen(() => {
  for (const layer of layers()) layer.redrawFrost();
});
reducedMotion.addEventListener("change", UpdateWinterSnow);

const NPV_BACKGROUND_CLASS = "SpicyLyrics_NPVDynamicBackground";
let npvHadBackground = document.body.classList.contains(NPV_BACKGROUND_CLASS);
new MutationObserver(() => {
  const has = document.body.classList.contains(NPV_BACKGROUND_CLASS);
  if (has === npvHadBackground) return;
  npvHadBackground = has;
  UpdateWinterSnow();
}).observe(document.body, { attributes: true, attributeFilter: ["class"] });

