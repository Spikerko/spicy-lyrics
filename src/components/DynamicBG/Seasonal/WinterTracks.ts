import { atom } from "nanostores";
import { toast } from "sonner";
import Global from "../../Global/Global.ts";
import { SpotifyPlayer } from "../../Global/SpotifyPlayer.ts";
import { GetExpireStore } from "../../../modules/Store.ts";
import { Query, type QueryObjectResult } from "../../../utils/API/Query.ts";
import { getRemoteConfig } from "../../../utils/remoteConfig.ts";
import { getSnowWhen } from "./WinterSnowSettings.tsx";

// Whether a track is on the winter song list is asked from the API with the
// `pebbles` query, sent next to that track's lyrics query, and the answer is
// kept per track for `pebbles.cacheDays`. A track whose lyrics don't come from
// the API asks with `pebbles` alone. Until an answer arrives, only the keyword
// check applies.

const AnswerStore = GetExpireStore<boolean>("SpicyLyrics_Pebbles", 2, {
  Unit: "Days",
  get Duration() {
    return getRemoteConfig().pebbles.cacheDays;
  },
});

/** Answers known this session, by track id. */
export const $winterAnswers = atom<ReadonlyMap<string, boolean>>(new Map());

function remember(id: string, hit: boolean) {
  if ($winterAnswers.get().get(id) === hit) return;
  $winterAnswers.set(new Map($winterAnswers.get()).set(id, hit));
}

// "none" also covers the remote config being off.
const wanted = () => getSnowWhen() !== "none";

async function load(id: string): Promise<boolean | undefined> {
  const known = $winterAnswers.get().get(id);
  if (known !== undefined) return known;
  const stored = await AnswerStore.GetItem(id).catch(() => undefined);
  if (typeof stored === "boolean") remember(id, stored);
  return stored;
}

/** Whether the API said this track is on the list. */
export const IsOnWinterList = (id: string) => $winterAnswers.get().get(id) === true;

// Tracks already asked about this session, answered or not: a failed ask isn't repeated on its own.
const asked = new Set<string>();

/** The query to send with this track's lyrics query, or null when its answer is already kept. */
export async function GetWinterTrackQuery(trackId: string): Promise<Query | null> {
  if (!wanted() || (await load(trackId)) !== undefined) return null;
  asked.add(trackId);
  return { operation: "pebbles", variables: { id: trackId } };
}

/**
 * Asks on its own for a track whose lyrics didn't come from the API (cached, local,
 * or known missing). A lyrics request already carried the question, so this only
 * sends one when nothing has asked about the track this session.
 */
export async function EnsureWinterTrack(uri: string) {
  if (!uri.startsWith("spotify:track:")) return;
  const trackId = uri.slice("spotify:track:".length);
  if (asked.has(trackId)) return;
  const query = await GetWinterTrackQuery(trackId);
  if (!query) return;
  try {
    TakeWinterTrack(trackId, (await Query([query])).get("0"));
  } catch {
    // Unreachable or held back by the breaker: the keyword check covers it until the next lyrics request.
  }
}

/** Takes the answer to that query. A failed one is ignored and asked again next time. */
export function TakeWinterTrack(trackId: string, result: QueryObjectResult | undefined) {
  const hit = result?.httpStatus === 200 ? result.data?.hit : undefined;
  if (typeof hit !== "boolean") return;
  remember(trackId, hit);
  AnswerStore.SetItem(trackId, hit).catch(() => undefined);
}

// A track whose lyrics come from the cache sends no query, so its kept answer is loaded here.
Global.Event.listen("playback:songchange", () => {
  const id = SpotifyPlayer.GetId();
  if (id && wanted()) void load(id);
});

/** Forgets every kept answer, then asks again for the playing track. */
export async function ClearWinterTrackCache() {
  try {
    await AnswerStore.Destroy();
    $winterAnswers.set(new Map());
    asked.clear();
    toast.success("The winter song cache has been cleared");
    const uri = SpotifyPlayer.GetUri();
    if (uri) void EnsureWinterTrack(uri);
  } catch (error) {
    toast.error("The winter song cache couldn't be cleared. Check the console for more info.");
    console.error(error);
  }
}
