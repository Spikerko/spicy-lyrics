import { toast } from "sonner";
import { SpotifyPlayer } from "../../../components/Global/SpotifyPlayer.ts";
import Logger from "../../Logger.ts";
import { $currentLyricsData } from "../../stores.ts";
import fetchLyrics, { PresentTemporaryUpload } from "../fetchLyrics.ts";
import ApplyLyrics from "../Global/Applyer.ts";
import { lrcToTtml } from "../lrc/toTtml.ts";
import { ProcessLyrics } from "../ProcessLyrics.ts";
import { LocalLyricsManager } from "./index.ts";
import { ParseTTML } from "./parseTTML.ts";

const uploadLogger = new Logger("TTML Upload");

/** "persistent" saves to the local DB; "temporary" ("Just once") lasts until the song's lyrics are next fetched. */
export type UploadMode = "persistent" | "temporary";

const fail = (message: string): false => {
  toast.error(message, { duration: 5000 });
  return false;
};

export const IsLyricsFileName = (name: string): boolean => /\.(ttml|lrc)$/i.test(name);

// A FileReader rather than file.text(), which reads UTF-16 files as garbage.
const readFile = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });

/**
 * Reads a lyrics file and shows it on the playing song. Reports its own outcome as a
 * toast; resolves `true` once the lyrics are in place, `false` if they can't be used.
 */
export async function UploadLyricsFile(file: File, mode: UploadMode): Promise<boolean> {
  if (!IsLyricsFileName(file.name)) return fail("Only .ttml and .lrc files are supported.");

  const uri = SpotifyPlayer.GetUri();
  if (!uri) return fail("No track is currently playing.");

  let text: string;
  try {
    text = await readFile(file);
  } catch (err) {
    uploadLogger.error("Error reading lyrics file", err);
    return fail("Error reading lyrics file.");
  }

  try {
    // From here on an LRC is TTML: the DB, download and the renderer see no difference.
    const ttml = file.name.toLowerCase().endsWith(".lrc") ? lrcToTtml(text) : text;
    if (ttml === null) return fail("No timed lines found in this .lrc file.");
    return mode === "persistent" ? await save(uri, ttml) : await showOnce(uri, ttml);
  } catch (err) {
    uploadLogger.error("TTML upload error", err);
    return fail("Upload failed.");
  }
}

async function save(uri: string, ttml: string): Promise<boolean> {
  await LocalLyricsManager.put(uri, ttml);
  $currentLyricsData.set("");
  setTimeout(() => {
    fetchLyrics(uri).then(ApplyLyrics);
  }, 25);
  toast.success("TTML saved to Local DB!", { duration: 5000 });
  return true;
}

async function showOnce(uri: string, ttml: string): Promise<boolean> {
  const parsed = ParseTTML(ttml);
  if (!parsed) return fail("Failed to parse TTML.");

  // The source rides along so a spelling change can romanize it again (fetchLyrics).
  const lyrics = { ...parsed, uri, temporaryUpload: true, uploadedTTML: ttml };
  await ProcessLyrics(lyrics);
  if (SpotifyPlayer.GetUri() !== uri) {
    return fail(
      "The song changed before the lyrics were ready. Add the file again to use it on this song."
    );
  }

  $currentLyricsData.set(JSON.stringify(lyrics));
  // Null when the song's own lyrics are still being fetched, or no lyrics view is open.
  const result = (await fetchLyrics(uri)) ?? PresentTemporaryUpload(uri, lyrics);
  await ApplyLyrics(result);
  if (result?.[1] !== 200) return fail("Lyrics can't be shown for what's playing right now.");
  toast.success("Lyrics Parsed and Applied!", { duration: 5000 });
  return true;
}
