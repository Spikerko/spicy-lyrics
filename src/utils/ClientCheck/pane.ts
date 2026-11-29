import { cancelCappedFrame, requestCappedFrame } from "../AnimationFrameLoop.ts";

const PANE_URL = "https://clienttest.pane.spicylyrics.org/";
const PANE_ORIGIN = new URL(PANE_URL).origin;
const TAG = 0x534c;
const HOST_ID = "ClientCheckHost";
const PARK = "translate(-10000px, 0)";
const FADE_MS = 200;

export const enum PaneOp {
  Start = 2,
  Token = 3,
  Error = 4,
  Hold = 5,
  Release = 6,
  Lapse = 7,
  Unsupported = 8,
  Rendered = 9,
}

export type PaneConfig = {
  always: boolean;
  compact: boolean;
};

export type PaneHandler = (op: PaneOp, data: unknown) => void;

export const paneSize = (compact: boolean) => (compact ? { width: 150, height: 140 } : { width: 300, height: 65 });

// Fixed layer on <body>: the iframe lives here for its whole life, because any reparent reloads it.
function hostFor(doc: Document): HTMLElement {
  let host = doc.getElementById(HOST_ID);
  if (!host) {
    host = doc.createElement("div");
    host.id = HOST_ID;
    doc.body.appendChild(host);
  }
  return host;
}

export class Pane {
  readonly element: HTMLIFrameElement;
  private run = 0;
  private view: Window | null = null;
  private target: { slot: HTMLElement; clip: HTMLElement } | null = null;
  private frame: number | null = null;
  private parkTimer: ReturnType<typeof setTimeout> | null = null;
  private placed = "";
  private fading: Animation | null = null;

  constructor(
    private readonly config: PaneConfig,
    private readonly handler: PaneHandler
  ) {
    const iframe = document.createElement("iframe");
    iframe.title = "Verification";
    iframe.className = "ClientCheckPane";
    iframe.setAttribute("scrolling", "no");
    iframe.style.transform = PARK;
    iframe.addEventListener("load", this.onLoad);
    this.element = iframe;
    this.size();
  }

  private size(): void {
    const { width, height } = paneSize(this.config.compact);
    this.element.width = String(width);
    this.element.height = String(height);
  }

  /** Puts the iframe in `doc`'s host. Only a document change moves it, and that reloads it. */
  home(doc: Document): void {
    const host = hostFor(doc);
    if (this.element.parentElement === host) return;
    if (this.element.ownerDocument !== doc) doc.adoptNode(this.element);
    host.appendChild(this.element);
    if (this.element.getAttribute("src") !== PANE_URL) this.element.src = PANE_URL;
  }

  /** Lays the iframe over `slot` every frame, hidden while the slot is outside `clip`; null parks it offscreen. */
  show(target: { slot: HTMLElement; clip: HTMLElement } | null): void {
    if (target) {
      if (this.parkTimer) clearTimeout(this.parkTimer);
      this.parkTimer = null;
      this.fading?.cancel();
      this.home(target.slot.ownerDocument);
      this.target = target;
      if (this.frame === null) this.frame = requestCappedFrame(this.follow);
      return;
    }
    if (!this.target) return;
    this.target = null;
    if (this.frame !== null) cancelCappedFrame(this.frame);
    this.frame = null;
    this.placed = "";
    if (!this.element.classList.contains("Shown")) return;
    this.element.classList.remove("Shown");
    this.fade(1, 0);
    this.parkTimer = setTimeout(() => {
      this.parkTimer = null;
      this.element.style.transform = PARK;
      this.fading?.cancel();
    }, FADE_MS);
  }

  // The resting opacity stays 1 (parked offscreen too, where the invisible run works); only the moves fade.
  private fade(from: number, to: number): void {
    this.fading?.cancel();
    this.fading = this.element.animate([{ opacity: from }, { opacity: to }], {
      duration: FADE_MS,
      easing: "ease-out",
      fill: to === 0 ? "forwards" : "none",
    });
  }

  private follow = (): void => {
    this.frame = null;
    const target = this.target;
    if (!target) return;
    this.frame = requestCappedFrame(this.follow);
    const slot = target.slot.getBoundingClientRect();
    const clip = target.clip.getBoundingClientRect();
    const inside =
      target.slot.isConnected &&
      slot.width > 0 &&
      slot.top >= clip.top &&
      slot.bottom <= clip.bottom &&
      slot.left >= clip.left &&
      slot.right <= clip.right;
    const next = inside ? `translate(${Math.round(slot.left)}px, ${Math.round(slot.top)}px)` : PARK;
    if (next === this.placed) return;
    this.placed = next;
    this.element.style.transform = next;
    const wasShown = this.element.classList.contains("Shown");
    this.element.classList.toggle("Shown", inside);
    if (inside && !wasShown) this.fade(0, 1);
  };

  setCompact(compact: boolean): void {
    if (this.config.compact === compact) return;
    this.config.compact = compact;
    this.size();
    if (this.view) this.post();
  }

  /** Renders the widget visibly on every later start; doesn't restart the one running now. */
  keepVisible(): void {
    this.config.always = true;
  }

  get compact(): boolean {
    return this.config.compact;
  }

  restart(): void {
    this.post();
  }

  destroy(): void {
    const shown = this.element.classList.contains("Shown");
    this.show(null);
    if (this.parkTimer) clearTimeout(this.parkTimer);
    this.parkTimer = null;
    this.view?.removeEventListener("message", this.onMessage);
    this.view = null;
    this.element.removeEventListener("load", this.onLoad);
    // Fades out with the card when it was on screen; removed either way.
    if (shown) setTimeout(() => this.element.remove(), FADE_MS);
    else this.element.remove();
  }

  private post(): void {
    this.run += 1;
    this.element.contentWindow?.postMessage(
      [TAG, PaneOp.Start, this.run, { r: this.run, a: this.config.always ? 1 : 0, z: this.config.compact ? 1 : 0 }],
      PANE_ORIGIN
    );
  }

  private onLoad = (): void => {
    this.view?.removeEventListener("message", this.onMessage);
    this.view = this.element.ownerDocument.defaultView;
    this.view?.addEventListener("message", this.onMessage);
    this.post();
  };

  private onMessage = (event: MessageEvent): void => {
    if (event.source !== this.element.contentWindow || event.origin !== PANE_ORIGIN) return;
    const message = event.data;
    if (!Array.isArray(message) || message[0] !== TAG || message[2] !== this.run) return;
    this.handler(message[1] as PaneOp, message[3]);
  };
}
