/*
 * The DJ's "switch it up": asks the DJ for something different, as the button Spotify shows in its
 * playbar during a DJ session does. The Lyrics / Queue switch (QueueView.ts) carries it while the
 * DJ is playing.
 */

import Logger from "../../utils/Logger.ts";

const djLogger = new Logger("DJ");
const playerApi = (): any => (Spicetify as any).Platform?.PlayerAPI;

// The DJ's own playlist and the other playlists Spotify plays as the DJ.
const DJ_PLAYLISTS = [
  "37i9dQZF1EYkqdzj48dyYq",
  "37i9dQZF1EYkqdzj8OSOas",
  "37i9dQZF1EYkqdzjdvy3mw",
  "37i9dQZF1EYkqdzjicdiyA",
  "37i9dQZF1EYkqdzjmSSxKE",
  "37i9dQZF1EYkqdzjrzxMWI",
].map((id) => `spotify:playlist:${id}`);

const PlayerState = (): any => {
  try {
    return playerApi()?.getState?.() ?? null;
  } catch {
    return null;
  }
};

const IsDJContext = (context: any): boolean =>
  DJ_PLAYLISTS.includes(context?.uri ?? "") || context?.metadata?.lexicon_set_type === "your_dj";

/** Whether what's playing comes from the DJ. */
export const IsDJSession = (): boolean => IsDJContext(PlayerState()?.context);

/**
 * The jump Spotify would make right now, or null when there isn't one (while the DJ is talking,
 * for one). The player offers it as a signal; failing that, the queue holds the DJ's next turn,
 * and skipping to it does the same.
 */
function FindJump(): (() => unknown) | null {
  const api = playerApi();
  const state = PlayerState();
  if (!api || !state) return null;
  if (state.signals?.includes?.("jump") && typeof api.sendSignal === "function") {
    return () => api.sendSignal("jump");
  }
  if (!IsDJContext(state.context) || state.item?.metadata?.is_narration === "true") return null;
  const next: any[] = Array.isArray(state.nextItems) ? state.nextItems : [];
  const turn =
    next.find((item) => item?.metadata?.jump_track) ??
    next.find(
      (item) => item?.metadata?.["narration.intro.ssml"] || item?.metadata?.["narration.jump.ssml"]
    );
  if (!turn || typeof api.skipTo !== "function") return null;
  return () => api.skipTo(turn);
}

export const CanDJJump = (): boolean => FindJump() !== null;

/** Resolves true once the jump was sent, false when there was none or it failed. */
export function DJJump(): Promise<boolean> {
  const jump = FindJump();
  if (!jump) return Promise.resolve(false);
  return Promise.resolve()
    .then(jump)
    .then(() => true)
    .catch((err) => {
      djLogger.warn("Jump failed", err);
      return false;
    });
}

/** Spotify's own words for the button, in the user's language. */
export function DJJumpLabel(): string {
  const label = (Spicetify as any).Locale?.get?.("web-player.your-dj.jumpbutton.tooltip.hover");
  return typeof label === "string" && label && !label.startsWith("web-player.")
    ? label
    : "Get some different DJ picks";
}

/** Calls `onChange` on every player state update. Returns the unsubscribe. */
export function OnPlayerUpdate(onChange: () => void): () => void {
  try {
    const events = playerApi()?.getEvents?.();
    if (typeof events?.addListener !== "function") return () => {};
    const off = events.addListener("update", onChange);
    return typeof off === "function" ? off : () => events.removeListener?.("update", onChange);
  } catch {
    return () => {};
  }
}
