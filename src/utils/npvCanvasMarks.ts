// Tags the elements around the now playing view's Canvas, so spicy-dynamic-bg.css can
// match an attribute. As stylesheet rules these :has() selectors have nothing to narrow
// them down, and every restyle in the app paid for them.

const ENHANCEMENT = '[data-testid="track-visual-enhancement"]';
const LEGACY_ENHANCEMENT = ".main-nowPlayingView-coverArtVisualEnhancement";
const LEGACY_CANVAS = ".main-nowPlayingView-canvasVisualEnhancement";
const PANEL = ":is(.NowPlayingView, aside)";

const MARKS = [
  {
    // Wrappers of a Canvas (video, or the image Canvas variant), which lose the dark
    // gradients Spotify paints on their pseudo-elements. The album cover is left alone:
    // themes build on its pseudo-elements.
    attribute: "data-sl-canvas-wrapper",
    selector: [
      `:is(.main-nowPlayingView-nowPlayingWidget, .NowPlayingView, aside) :is(${LEGACY_ENHANCEMENT} ~ *, ${LEGACY_ENHANCEMENT} *, ${LEGACY_ENHANCEMENT} ~ * *):not(${LEGACY_ENHANCEMENT}):is(:has(video, ${LEGACY_CANVAS} img), ${LEGACY_CANVAS}:has(img), ${LEGACY_CANVAS} :has(img)):not(.main-image-image.cover-art-image)`,
      // The Canvas container is the enhancement's next sibling, while the album cover is
      // inside the enhancement, so in there only a video counts.
      `${PANEL} :is(${ENHANCEMENT} ~ *, ${ENHANCEMENT} ~ * *):has(video, img)`,
      `${PANEL} ${ENHANCEMENT} *:has(video)`,
    ].join(", "),
  },
  {
    // The cover block, which sits lower while it holds a Canvas.
    attribute: "data-sl-canvas-cover",
    selector: `div:has(> ${ENHANCEMENT}):has(video), div:has(> ${ENHANCEMENT} + * img)`,
  },
];

export function syncNPVCanvasMarks(root: Element): void {
  // Every match sits within two levels above an enhancement, so only look there.
  const scopes = new Set<Element>();
  for (const hook of root.querySelectorAll(`${ENHANCEMENT}, ${LEGACY_ENHANCEMENT}`)) {
    scopes.add(hook.parentElement?.parentElement ?? root);
  }

  for (const { attribute, selector } of MARKS) {
    const matches = new Set<Element>();
    for (const scope of scopes) {
      for (const element of scope.querySelectorAll(selector)) matches.add(element);
    }
    for (const marked of root.querySelectorAll(`[${attribute}]`)) {
      if (!matches.has(marked)) marked.removeAttribute(attribute);
    }
    for (const element of matches) {
      if (!element.hasAttribute(attribute)) element.setAttribute(attribute, "");
    }
  }
}
