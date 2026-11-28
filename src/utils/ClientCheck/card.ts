const LEAVE_MS = 200;
const CONFIRM_MS = 2000;
const CONFIRM_DEBOUNCE_MS = 350;
const CONFIRM_TEXT = "Community lyrics won't load. Click again to skip.";

export class CheckCard {
  readonly element: HTMLDivElement;
  readonly slot: HTMLDivElement;
  visible = false;
  private readonly observer: ResizeObserver;
  private readonly confirm: HTMLDivElement;
  private readonly skip: HTMLButtonElement;
  private readonly status: HTMLSpanElement;
  private confirmTimer: ReturnType<typeof setTimeout> | null = null;
  private confirmAt = 0;

  constructor(
    readonly host: HTMLElement,
    onSkip: () => void,
    onResize: (width: number) => void
  ) {
    const doc = host.ownerDocument;
    const root = doc.createElement("div");
    root.className = "ClientCheckCard";
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", "Quick check");

    const title = doc.createElement("div");
    title.className = "ClientCheckTitle";
    title.textContent = "Quick check";

    const body = doc.createElement("div");
    body.className = "ClientCheckBody";
    body.setAttribute("aria-live", "polite");
    const ask = doc.createElement("span");
    ask.textContent = "Confirm you're human to load community lyrics.";
    const done = doc.createElement("span");
    done.textContent = "All set. Loading lyrics...";
    const wait = doc.createElement("span");
    wait.textContent = "Your lyrics are next";
    const dots = doc.createElement("span");
    dots.className = "ClientCheckDots";
    dots.setAttribute("aria-hidden", "true");
    dots.append(doc.createElement("i"), doc.createElement("i"), doc.createElement("i"));
    wait.appendChild(dots);
    body.append(ask, done, wait);

    const slot = doc.createElement("div");
    slot.className = "ClientCheckSlot";

    const skip = doc.createElement("button");
    skip.type = "button";
    skip.className = "ClientCheckSkip";
    skip.textContent = "Skip for now";
    skip.addEventListener("click", () => this.onSkipClick(onSkip));
    skip.addEventListener("keydown", (event) => {
      if (event.key === " " || event.key === "Enter") event.stopPropagation();
    });

    const confirm = doc.createElement("div");
    confirm.className = "ClientCheckConfirm";
    confirm.textContent = CONFIRM_TEXT;
    confirm.setAttribute("aria-hidden", "true");
    // Top layer, so it shows over the pane's iframe, which floats above the page.
    confirm.popover = "manual";
    // The popover is display:none until shown, so screen readers hear the notice from this one instead.
    const status = doc.createElement("span");
    status.className = "ClientCheckStatus";
    status.setAttribute("role", "status");
    this.status = status;
    const skipWrap = doc.createElement("div");
    skipWrap.className = "ClientCheckSkipWrap";
    skipWrap.append(confirm, skip);
    this.confirm = confirm;
    this.skip = skip;

    const revealInner = doc.createElement("div");
    revealInner.className = "ClientCheckRevealInner";
    revealInner.append(slot, skipWrap);
    const reveal = doc.createElement("div");
    reveal.className = "ClientCheckReveal";
    reveal.appendChild(revealInner);

    root.append(title, body, reveal, status);
    host.appendChild(root);
    this.element = root;
    this.slot = slot;
    this.observer = new ResizeObserver(() => onResize(host.clientWidth));
    this.observer.observe(host);
  }

  // A skip needs a second click within CONFIRM_MS; one inside the debounce is a double-click, not a confirm.
  private onSkipClick(onSkip: () => void): void {
    const now = performance.now();
    if (!this.confirmTimer) {
      this.confirmAt = now;
      this.status.textContent = CONFIRM_TEXT;
      this.placeConfirm();
      if (this.element.isConnected && !this.confirm.matches(":popover-open")) this.confirm.showPopover();
      this.element.classList.add("Confirming");
      this.confirmTimer = setTimeout(() => this.cancelConfirm(), CONFIRM_MS);
      return;
    }
    if (now - this.confirmAt < CONFIRM_DEBOUNCE_MS) return;
    this.cancelConfirm();
    onSkip();
  }

  private cancelConfirm(): void {
    if (this.confirmTimer) clearTimeout(this.confirmTimer);
    this.confirmTimer = null;
    this.element.classList.remove("Confirming");
    if (this.confirm.isConnected && this.confirm.matches(":popover-open")) this.confirm.hidePopover();
    this.status.textContent = "";
  }

  // shortcut: placed once when it opens; the link doesn't move during the 2 s, so no tracking.
  private placeConfirm(): void {
    const range = this.element.ownerDocument.createRange();
    range.selectNodeContents(this.skip);
    const text = range.getBoundingClientRect();
    const style = this.confirm.style;
    style.setProperty("--ConfirmLeft", `${text.left}px`);
    style.setProperty("--ConfirmCenter", `${text.left + text.width / 2}px`);
    style.setProperty("--ConfirmTop", `${text.top}px`);
    style.setProperty("--ConfirmMax", `${this.element.clientWidth}px`);
  }

  sizeSlot(size: { width: number; height: number }): void {
    this.slot.style.width = `${size.width}px`;
    this.slot.style.height = `${size.height}px`;
  }

  get connected(): boolean {
    return this.element.isConnected;
  }

  show(): void {
    this.cancelConfirm();
    this.visible = true;
    this.element.classList.remove("Waiting", "Leaving");
    this.element.classList.add("Open");
    this.host.classList.add("ClientCheckOpen");
  }

  notice(): void {
    this.visible = true;
    this.element.classList.remove("Leaving");
    this.element.classList.add("Open", "Waiting");
    this.host.classList.add("ClientCheckOpen");
  }

  hide(): void {
    this.cancelConfirm();
    this.visible = false;
    this.host.classList.remove("ClientCheckOpen");
    this.element.classList.remove("Open", "Waiting");
    this.element.classList.add("Leaving");
    setTimeout(() => {
      if (!this.visible) this.element.classList.remove("Leaving");
    }, LEAVE_MS);
  }

  busy(): void {
    this.cancelConfirm();
    this.element.classList.add("Busy");
  }

  idle(): void {
    this.element.classList.remove("Busy");
  }

  destroy(): void {
    if (this.confirmTimer) clearTimeout(this.confirmTimer);
    this.confirmTimer = null;
    this.observer.disconnect();
    this.host.classList.remove("ClientCheckOpen");
    if (!this.visible || !this.element.isConnected) {
      this.element.remove();
      return;
    }
    this.element.classList.remove("Open");
    this.element.classList.add("Leaving");
    setTimeout(() => this.element.remove(), LEAVE_MS);
  }
}
