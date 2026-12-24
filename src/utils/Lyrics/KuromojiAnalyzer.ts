// deno-lint-ignore-file no-explicit-any
import { RetrievePackage } from "../ImportPackage.ts";

const DictionaryUrl = "https://kuromoji.pkgs.spikerko.org";

let Analyzer: any;
let Loading: Promise<void> | undefined;

const build = async (): Promise<void> => {
  await RetrievePackage("Kuromoji", "1.0.0", "js");
  // The package is a script that sets window.kuromoji when it runs.
  for (let tries = 0; !(window as any).kuromoji; tries++) {
    if (tries > 200) throw new Error("Kuromoji didn't load");
    await new Promise((r) => setTimeout(r, 50));
  }
  Analyzer = await new Promise((resolve, reject) => {
    (window as any).kuromoji
      .builder({ dicPath: DictionaryUrl })
      .build((error: any, analyzer: any) => (error ? reject(error) : resolve(analyzer)));
  });
};

/**
 * Loads the tokenizer and its dictionary once. A failed load is forgotten, so
 * the next caller tries again (after a dropped connection, say).
 */
export const init = (): Promise<void> => {
  if (Analyzer !== undefined) return Promise.resolve();
  Loading ??= build().catch((error) => {
    Loading = undefined;
    throw error;
  });
  return Loading;
};

/** Whether the tokenizer is ready to use right now. */
export const isReady = (): boolean => Analyzer !== undefined;

/** Characters outside the basic plane: most emoji, some rare kanji. */
const ASTRAL = /[\u{10000}-\u{10FFFF}]/gu;
/**
 * A private-use character. The dictionary takes it for a space, so the word
 * after an emoji reads as the start of a phrase (🎵君 → kimi, not kun).
 */
const STAND_IN = "\uE000";

/**
 * Tokenizes with a one-unit stand-in for every character outside the basic
 * plane, then puts the originals back. The tokenizer counts such a character
 * as one, but a run of them as two each, and skips as much of the text after
 * the run as it overcounted (君🎵🎵の君を loses の君).
 */
const tokenize = (text: string): any[] => {
  const masked = text.replace(ASTRAL, STAND_IN);
  const tokens = Analyzer.tokenize(masked) as any[];
  if (masked === text) return tokens;
  const characters = Array.from(text);
  let at = 0;
  for (const token of tokens) {
    const end = at + token.surface_form.length;
    token.surface_form = characters.slice(at, end).join("");
    at = end;
  }
  return tokens;
};

export const parse = (text = ""): Promise<any> => {
  if (text.trim() === "" || Analyzer === undefined) {
    return Promise.resolve([]);
  }

  const result = tokenize(text);
  for (const token of result) {
    token.verbose = {
      word_id: token.word_id,
      word_type: token.word_type,
      word_position: token.word_position,
    };
    delete token.word_id;
    delete token.word_type;
    delete token.word_position;
  }

  return Promise.resolve(result);
};
