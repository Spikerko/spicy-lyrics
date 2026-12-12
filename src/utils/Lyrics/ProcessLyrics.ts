import cyrillicToLatin from "cyrillic-romanization";
import { franc } from "franc-all";
import langs from "langs";
import { RetrievePackage } from "../ImportPackage.ts";
import * as KuromojiAnalyzer from "./KuromojiAnalyzer.ts";
import { PageContainer } from "../../components/Pages/PageView.ts";
import Logger from "../Logger.ts";
import { getRemoteConfig } from "../remoteConfig.ts";
import { HasLyricsText, StripEmptyLyricsLines } from "./EmptyLines.ts";
import { NeedsRomanization } from "./NeedsRomanization.ts";
import { RomanizeJapaneseLine, RomanizeKanaOnly } from "./RomanizeJapaneseLine.ts";
import {
  RomanizeJapaneseLineLegacy,
  RomanizeJapaneseTextLegacy,
  RomanizeKanaOnlyLegacy,
} from "./RomanizeJapaneseLineLegacy.ts";
import { isExperimentEnabled } from "../experiments.ts";
import { KoreanCharReadings } from "./RomanizeKorean.ts";
import { ChineseCharReadings, IsHan, JoinChineseReadings } from "./RomanizeChinese.ts";

const romanizationLogger = new Logger("Lyrics Romanization");

// The Japanese dictionary is large, so it starts loading at startup and is
// ready by the time a Japanese song needs it.
KuromojiAnalyzer.init().catch((error) =>
  romanizationLogger.warn("Japanese dictionary didn't load", error)
);

const KoreanTextTest =
  /[가-힯]|[ᄀ-ᇿ]|[㄰-㆏]|[ꥠ-꥿]|[ힰ-퟿]/;
const ChineseTextText = /([一-鿿])/;
const JapaneseTextText = /([ぁ-んァ-ン])/;

// Cyrillic (basic + supplements + extended). The {2,} threshold avoids false
// positives on single Latin-lookalike Cyrillic letters at the song level.
const CyrillicTextTest = /[Ѐ-ӿԀ-ԯⷠ-ⷿꙀ-ꚟ]{2,}/;

// Greek (Basic + Extended)
const GreekTextTest = /[Ͱ-Ͽἀ-῿]/;

// Letters only Ukrainian uses, which read differently there (и is y, і is i).
const UkrainianTextTest = /[ЄєІіЇїҐґ]/;

// Per-item (1-char) presence tests. Once a script is confirmed present in the
// whole song, a single matching character in an item is enough to romanize it.
// Japanese includes 々, which repeats the kanji before it.
const ItemJapaneseTest = /[぀-ヿ一-鿿々]/;
const ItemChineseTest = /[一-鿿]/;
const ItemKoreanTest = KoreanTextTest;
const ItemCyrillicTest = /[Ѐ-ӿԀ-ԯⷠ-ⷿꙀ-ꚟ]/;
const ItemGreekTest = GreekTextTest;

// Any original (non-Latin) romanizable script — used to flag residue.
const ResidualScriptTest =
  /[぀-ヿ一-鿿가-힯ᄀ-ᇿ㄰-㆏Ѐ-ԯͰ-Ͽἀ-῿]/;

// Load Packages
// Note: pinyin@4's segmenter still misreads some heteronyms (看着 → kàn zháo,
// where it is kàn zhe); pinyin-pro reads these right. Bundled it adds about
// 450 kB (143 kB gzipped), so before this reaches main it should be hosted on
// pkgs.spikerko.org and loaded lazily here in place of pinyin@4.
RetrievePackage("pinyin", "4.0.0", "mjs").catch(() => {});

RetrievePackage("GreekRomanization", "1.0.0", "js").catch(() => {});

type RomanizationBranch = "Japanese" | "Chinese" | "Korean" | "Cyrillic" | "Greek";

// Priority order used both for detection and for composing converters per line.
const SCRIPT_PRIORITY: RomanizationBranch[] = ["Japanese", "Chinese", "Korean", "Cyrillic", "Greek"];

type RomanizationPackages = {
  pinyin?: any;
  greekRomanization?: any;
};

const romanizationBranchFromFranc = (
  primaryLanguage: string,
  iso2Language: string | undefined
): RomanizationBranch | undefined => {
  if (primaryLanguage === "jpn") return "Japanese";
  if (primaryLanguage === "cmn") return "Chinese";
  if (primaryLanguage === "kor") return "Korean";
  if (
    primaryLanguage === "bel" ||
    primaryLanguage === "bul" ||
    primaryLanguage === "kaz" ||
    iso2Language === "ky" ||
    primaryLanguage === "mkd" ||
    iso2Language === "mn" ||
    primaryLanguage === "rus" ||
    primaryLanguage === "srp" ||
    primaryLanguage === "tgk" ||
    primaryLanguage === "ukr"
  ) {
    return "Cyrillic";
  }
  if (primaryLanguage === "ell") return "Greek";
  return undefined;
};

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T | undefined> =>
  Promise.race([
    promise,
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms)),
  ]);

// Load every package needed for the scripts present in the current song, once.
// Korean and Cyrillic need none. A package that fails to load leaves its
// script as written instead of failing the lyrics.
const loadPackagesForScripts = async (
  scripts: RomanizationBranch[]
): Promise<RomanizationPackages> => {
  const packages: RomanizationPackages = {};
  const load = async (name: string, version: string, type: "js" | "mjs") => {
    try {
      return await RetrievePackage(name, version, type);
    } catch (error) {
      romanizationLogger.warn(`${name} didn't load`, error);
      return undefined;
    }
  };
  for (const script of scripts) {
    if (script === "Japanese") {
      // Waits a while for the dictionary; without it, kana are still spelled out.
      await withTimeout(
        KuromojiAnalyzer.init().catch(() => {}),
        getRemoteConfig().romanization.dictionaryWaitMs
      );
    } else if (script === "Chinese") {
      packages.pinyin = await load("pinyin", "4.0.0", "mjs");
    } else if (script === "Greek") {
      packages.greekRomanization = await load("GreekRomanization", "1.0.0", "js");
    }
  }
  return packages;
};

const romanizeCyrillicText = (text: string, ukrainian: boolean): string => {
  // х is kh, the usual spelling, where the Russian table writes x. It's swapped
  // before converting, so a Latin x already in the text stays as it is.
  const spelled = text
    .replace(/Х(?=\p{Ll})/gu, "Kh")
    .replace(/Х/g, "KH")
    .replace(/х/g, "kh");
  const result = cyrillicToLatin(spelled, ukrainian ? "ukr" : "rus");
  if (result == null) return text;
  // щ is shch, and the hard and soft signs aren't said on their own.
  return result.replace(/([Ss])hh/g, "$1hch").replace(/[ʺʹ]/g, "");
};

const romanizeGreekText = (text: string, greekRomanization: any): string => {
  if (!greekRomanization) return text;
  const result = greekRomanization.default(text);
  // A capital written as two letters is capitalized once (Θεσσαλονίκη → Thessalonikē).
  return result != null ? String(result).replace(/(TH|CH|PS)(?=\p{Ll})/gu, (m) => m[0] + m[1].toLowerCase()) : text;
};

// One unit of romanization work: the syllables of one lead or background vocal
// (Syllable lyrics), or a single line (Line and Static lyrics, where the line is
// its only "syllable", and `whole` is set). Every syllable receives its own
// TransliteratedText; `line` receives the HasTransliterations flag.
type RomanizeUnit = { syllables: any[]; line: any; whole?: boolean };

// Collect the units that get romanized plus the text franc analyses.
// Only Lead syllables feed franc; Background syllables are still romanized.
const gatherText = (
  lyrics: any
): {
  francText: string;
  scriptText: string;
  units: RomanizeUnit[];
} => {
  const units: RomanizeUnit[] = [];
  const textLines: string[] = [];
  const bgTextLines: string[] = [];

  if (lyrics.Type === "Static") {
    for (const line of lyrics.Lines) {
      units.push({ syllables: [line], line, whole: true });
      textLines.push(line.Text);
    }
  } else if (lyrics.Type === "Line") {
    for (const vocalGroup of lyrics.Content) {
      if (vocalGroup.Type === "Vocal") {
        units.push({ syllables: [vocalGroup], line: vocalGroup, whole: true });
        textLines.push(vocalGroup.Text);
      }
    }
  } else if (lyrics.Type === "Syllable") {
    for (const vocalGroup of lyrics.Content) {
      if (vocalGroup.Type !== "Vocal") continue;

      const syllables = vocalGroup.Lead.Syllables;
      if (syllables.length > 0) {
        units.push({ syllables, line: vocalGroup });
        textLines.push(spacedText(syllables));
      }

      // A line can carry several background vocals, and all of them render.
      for (const background of vocalGroup.Background ?? []) {
        if (background?.Syllables?.length > 0) {
          units.push({ syllables: background.Syllables, line: vocalGroup });
          for (const syllable of background.Syllables) bgTextLines.push(syllable.Text);
        }
      }
    }
  }

  // franc analyses lead text only (so Language detection is unchanged); script
  // detection additionally considers background vocals, which are romanized too.
  const francText = textLines.join("\n");
  const scriptText = bgTextLines.length > 0 ? `${francText}\n${bgTextLines.join("\n")}` : francText;
  return { francText, scriptText, units };
};

// Syllables joined as the lyrics show them: a space after each that ends a word.
const spacedText = (syllables: any[]): string =>
  syllables
    .map((s, i) => (i < syllables.length - 1 && !s.IsPartOfWord ? `${s.Text} ` : s.Text))
    .join("");

// Which scripts actually appear in the song. CJK is disambiguated to exactly one
// of Japanese/Chinese (kana => Japanese, else Han => Chinese) so pinyin never
// runs over a kana song's kanji. franc is folded in as a hint to cover short
// text where a regex threshold (e.g. Cyrillic {2,}) might miss.
const detectPresentScripts = (
  scriptText: string,
  language: string,
  iso2Language: string | undefined
): RomanizationBranch[] => {
  const present = new Set<RomanizationBranch>();

  if (JapaneseTextText.test(scriptText)) {
    present.add("Japanese");
  } else if (ChineseTextText.test(scriptText)) {
    present.add("Chinese");
  }
  if (KoreanTextTest.test(scriptText)) present.add("Korean");
  if (CyrillicTextTest.test(scriptText)) present.add("Cyrillic");
  if (GreekTextTest.test(scriptText)) present.add("Greek");

  const hint = romanizationBranchFromFranc(language, iso2Language);
  if (hint && !present.has(hint)) {
    if (hint === "Japanese" || hint === "Chinese") {
      if (!present.has("Japanese") && !present.has("Chinese")) present.add(hint);
    } else {
      present.add(hint);
    }
  }

  return SCRIPT_PRIORITY.filter((script) => present.has(script));
};

// Whether an entry already carries a transliteration (e.g. supplied by the API).
const hasTransliteration = (entry: any): boolean =>
  typeof entry.TransliteratedText === "string" && entry.TransliteratedText !== "";

/**
 * Reads a whole unit's text a character at a time with the line as context
 * (Chinese words, Korean sound changes across a syllable seam), then hands each
 * syllable the readings of its own characters.
 */
const byCharacter = (
  texts: string[],
  syllables: any[],
  read: (text: string) => string[]
): string[][] => {
  let text = "";
  const starts: number[] = [];
  texts.forEach((t, i) => {
    if (i > 0 && !syllables[i - 1].IsPartOfWord) text += " ";
    starts.push(text.length);
    text += t;
  });
  const readings = read(text);
  return texts.map((t, i) => readings.slice(starts[i], starts[i] + t.length));
};

type UnitResult = { texts: string[]; gaps: boolean[]; complete: boolean };

// Ends a sentence: ! and ? (either width), 。, or a single full stop ("..."
// trails off, so the next word stays lowercase).
const endsSentence = (chars: string[], at: number): boolean =>
  "!?！？。".includes(chars[at]) || (chars[at] === "." && chars[at - 1] !== "." && chars[at + 1] !== ".");

const LATIN_WORDS = /[\p{Script=Latin}\p{M}\p{N}'’]+/gu;
const LATIN_WORD_CHAR = /[\p{Script=Latin}\p{M}\p{N}'’]/u;

/**
 * Capitalizes the first romanized word of the line and of every sentence in
 * it (sou kanzentai? AI? nante → Sou kanzentai? AI? Nante). Words already in
 * Latin letters stay as written, and so does a syllable left unchanged.
 */
const capitalizeSentences = (texts: string[], originals: string[]) => {
  let starts = true;
  texts.forEach((text, i) => {
    // Decided per word: a Line or Static entry holds the whole line, Latin and romanized words alike.
    const written = new Set(originals[i].match(LATIN_WORDS));
    // Text left as it was (a romanizer that didn't load) isn't romanized; a capital would pass for it.
    const changed = text !== originals[i];
    const chars = [...text];
    chars.forEach((c, at) => {
      if (/\p{L}/u.test(c)) {
        if (starts && changed) {
          // The whole word, so 'cause and 2am match the source as written.
          let from = at;
          while (from > 0 && LATIN_WORD_CHAR.test(chars[from - 1])) from--;
          let to = at;
          while (to < chars.length && LATIN_WORD_CHAR.test(chars[to])) to++;
          if (!written.has(chars.slice(from, to).join(""))) chars[at] = c.toUpperCase();
        }
        starts = false;
      } else if (endsSentence(chars, at)) {
        starts = true;
      }
    });
    texts[i] = chars.join("");
  });
};


const romanizeUnit = async (
  unit: RomanizeUnit,
  scripts: RomanizationBranch[],
  packages: RomanizationPackages,
  ukrainian: boolean,
  writtenRomaji: boolean
): Promise<UnitResult> => {
  const { syllables } = unit;
  const texts: string[] = syllables.map((s) => (typeof s.Text === "string" ? s.Text : ""));
  const gaps = texts.map(() => false);
  let complete = true;
  // The previous Japanese spelling adds no capitals, so its lines stay as they were.
  let capitalize = true;

  for (const script of scripts) {
    if (script === "Japanese" && !writtenRomaji) {
      if (!texts.some((t) => ItemJapaneseTest.test(t))) continue;
      capitalize = false;
      const japanese = texts.map((t) => ItemJapaneseTest.test(t));
      let result: string[] | undefined;
      if (KuromojiAnalyzer.isReady()) {
        try {
          result = unit.whole
            ? [await RomanizeJapaneseTextLegacy(texts[0])]
            : await RomanizeJapaneseLineLegacy(
                syllables.map((s, i) => ({ Text: texts[i], IsPartOfWord: s.IsPartOfWord }))
              );
        } catch (error) {
          romanizationLogger.warn("Japanese line didn't tokenize, romanizing per syllable", error);
          try {
            result = await Promise.all(
              texts.map((t, i) => (japanese[i] ? RomanizeJapaneseTextLegacy(t) : t))
            );
          } catch {
            result = undefined;
          }
        }
      }
      // Only a dictionary still loading is worth another try; a line that doesn't
      // tokenize won't the next time either.
      if (!KuromojiAnalyzer.isReady()) complete = false;
      texts.forEach((t, i) => {
        if (japanese[i]) texts[i] = result ? result[i] : RomanizeKanaOnlyLegacy(t);
      });
    } else if (script === "Japanese") {
      if (!texts.some((t) => ItemJapaneseTest.test(t))) continue;
      let result: { text: string; gapAfter: boolean }[] | undefined;
      if (KuromojiAnalyzer.isReady()) {
        try {
          result = await RomanizeJapaneseLine(
            syllables.map((s, i) => ({ Text: texts[i], IsPartOfWord: s.IsPartOfWord }))
          );
        } catch (error) {
          romanizationLogger.warn("Japanese line didn't tokenize, spelling out kana only", error);
        }
      }
      // Only a dictionary still loading is worth another try; a line that doesn't
      // tokenize won't the next time either.
      if (!KuromojiAnalyzer.isReady()) complete = false;
      texts.forEach((t, i) => {
        const japanese = ItemJapaneseTest.test(t);
        if (result) {
          gaps[i] = result[i].gapAfter;
          // Japanese punctuation (『』, 〜) in a syllable of its own is written out too.
          if (japanese || result[i].text !== "") texts[i] = result[i].text;
        } else if (japanese) {
          texts[i] = RomanizeKanaOnly(t);
        }
      });
    } else if (script === "Chinese") {
      if (!texts.some((t) => ItemChineseTest.test(t))) continue;
      if (!packages.pinyin) {
        complete = false;
        continue;
      }
      const readings = byCharacter(texts, syllables, (text) => ChineseCharReadings(text, packages.pinyin));
      const original = [...texts];
      texts.forEach((t, i) => {
        if (!ItemChineseTest.test(t)) return;
        texts[i] = JoinChineseReadings(t.split(""), readings[i]);
      });
      // Pinyin reads by character, so a Han syllable is a word of its own.
      original.forEach((t, i) => {
        const next = original[i + 1];
        if (next === undefined || !/[\p{L}\p{N}]/u.test(next)) return;
        if (IsHan(t[t.length - 1]) || IsHan(next[0])) gaps[i] = true;
      });
    } else if (script === "Korean") {
      if (!texts.some((t) => ItemKoreanTest.test(t))) continue;
      const readings = byCharacter(texts, syllables, KoreanCharReadings);
      texts.forEach((t, i) => {
        if (ItemKoreanTest.test(t)) texts[i] = readings[i].join("");
      });
    } else if (script === "Cyrillic") {
      texts.forEach((t, i) => {
        if (ItemCyrillicTest.test(t)) texts[i] = romanizeCyrillicText(t, ukrainian);
      });
    } else if (script === "Greek") {
      if (!texts.some((t) => ItemGreekTest.test(t))) continue;
      if (!packages.greekRomanization) {
        complete = false;
        continue;
      }
      texts.forEach((t, i) => {
        if (ItemGreekTest.test(t)) texts[i] = romanizeGreekText(t, packages.greekRomanization);
      });
    }
  }

  if (capitalize) capitalizeSentences(texts, syllables.map((s) => s.Text ?? ""));

  return { texts, gaps, complete };
};

// Writes a unit's romanization onto its syllables. A syllable that already has a
// transliteration (from the API or the TTML) keeps it; if any does, the lyrics'
// own word gaps are kept too.
const applyUnit = (unit: RomanizeUnit, result: UnitResult): boolean => {
  const { syllables, line } = unit;
  const supplied = syllables.some(hasTransliteration);
  let changed = false;
  syllables.forEach((syllable, i) => {
    if (hasTransliteration(syllable)) return;
    const text = result.texts[i];
    if (text === syllable.Text) return;
    // An empty romanization is kept only for script that reads as nothing (a っ
    // sung as a stop, a kanji read by the bracketed kana after it).
    if (text.trim() === "" && !ResidualScriptTest.test(syllable.Text ?? "")) return;
    // TransliteratedText lives on the word/syllable; the HasTransliterations flag
    // lives on the line (and the root) — never on individual words/syllables.
    syllable.TransliteratedText = text;
    line.HasTransliterations = true;
    changed = true;
    if (ResidualScriptTest.test(text) && result.complete) {
      romanizationLogger.warn("Incomplete romanization (original-script characters remain)", {
        original: syllable.Text,
        romanized: text,
      });
    }
  });
  if (!supplied) {
    // Where the romaji ends a word the source runs together, the romanized view
    // puts a gap after the syllable.
    syllables.forEach((syllable, i) => {
      if (i < syllables.length - 1 && result.gaps[i] && syllable.IsPartOfWord) {
        syllable.TransliteratedIsPartOfWord = false;
      }
    });
  }
  return changed;
};

// "written2": the written spelling no longer splits Japanese at spaced
// syllables, so lyrics cached as "written" read some kanji alone and are redone.
// "written3": hyphenated words stay joined (doki-doki), so lyrics cached as
// "written2" with a gap after the hyphen are redone.
// "written4": clause linkers stand apart (itai kara), Latin words keep their
// apostrophe (I'm), and a one-kanji noun stays on the noun after it.
// "written5": romaji a lyrics file supplies with its words run together gets
// gaps, capitals and punctuation.
// "written6": lines in Latin letters only lose the romaji a file gives them,
// so lyrics cached as "written5" are redone.
// "written7": kanji the dictionary leaves unread get a reading, so cached
// lyrics are redone.
// "written8": romaji a lyrics file spaces only in part (doudemoiiyouna
// yorudakedo) gets the same gaps, capitals and punctuation, so cached lyrics
// are redone.
// "written9": を is "o", not "wo".
const japaneseRomajiSpelling = () => (isExperimentEnabled("romajiAsWritten") ? "written9" : "said");

// Share of a song's lines with run-together romaji above which the song is
// taken to be written that way throughout. Files that space their romaji have
// a few such lines at most (a one-word line); files that don't have most.
const RUN_TOGETHER_SHARE = 0.25;

const romajiOf = (syllable: any): string =>
  hasTransliteration(syllable) ? syllable.TransliteratedText : (syllable.Text ?? "");

// A line whose Japanese the lyrics file romanizes in full; a Latin word left
// without romaji doesn't count against it. A Line or Static line is one entry.
const isSuppliedJapaneseLine = (unit: RomanizeUnit): boolean => {
  const japanese = unit.syllables.filter((s) => ItemJapaneseTest.test(s.Text ?? ""));
  return japanese.length > 0 && japanese.every(hasTransliteration);
};

// Long enough that run-together romaji says something about the file: a line
// shorter than this is often a single word.
const countsTowardsRunTogether = (unit: RomanizeUnit): boolean =>
  unit.whole
    ? [...(unit.syllables[0].Text ?? "")].filter((c) => ItemJapaneseTest.test(c)).length >= 4
    : unit.syllables.length >= 3;

const romajiHasGaps = (syllables: any[]): boolean =>
  syllables.some(
    (s, i) =>
      (i < syllables.length - 1 && (s.TransliteratedIsPartOfWord ?? s.IsPartOfWord) === false) ||
      /\S\s+\S/.test(romajiOf(s).trim())
  );

// A romaji word this long (in letters) is several words written together
// (kiramekitokimimo). Spaced romaji has few words anywhere near it.
const GLUED_ROMAJI_WORD = 12;

// The longest word of a line's romaji, reading gaps as the line shows them.
const longestRomajiWord = (syllables: any[]): number => {
  let longest = 0;
  let current = 0;
  syllables.forEach((s, i) => {
    for (const c of romajiOf(s)) {
      if (/\s/.test(c)) current = 0;
      else if (IsLetter.test(c)) longest = Math.max(longest, ++current);
      else current = 0;
    }
    if (i < syllables.length - 1 && (s.TransliteratedIsPartOfWord ?? s.IsPartOfWord) === false) {
      current = 0;
    }
  });
  return longest;
};

// Romaji with words written together somewhere in the line, whether it has no
// gaps at all (kimigairunara) or only some ("Ienaikoto mo zenbu").
const romajiIsRunTogether = (syllables: any[]): boolean =>
  !romajiHasGaps(syllables) || longestRomajiWord(syllables) >= GLUED_ROMAJI_WORD;

/**
 * The Japanese lines whose romaji the lyrics file supplies, when the file runs
 * its romaji together (kimigairunara, or doudemoiiyouna yorudakedo) on enough
 * of them. Every supplied line of the song is returned, spaced or not: a file
 * written this way often spaces a line only in part ("Ienaikoto mo zenbu").
 */
const runTogetherLines = (units: RomanizeUnit[]): RomanizeUnit[] => {
  const supplied = units.filter(isSuppliedJapaneseLine);
  const counted = supplied.filter(countsTowardsRunTogether);
  if (counted.length === 0) return [];
  const runTogether = counted.filter((unit) => romajiIsRunTogether(unit.syllables)).length;
  return runTogether / counted.length >= RUN_TOGETHER_SHARE ? supplied : [];
};

const IsLetter = /[\p{L}\p{N}]/u;
// Punctuation carried over from our romaji. Apostrophes and hyphens are part
// of how a word is spelled, so the file's spelling decides those.
const CarriedPunctuation = /[,.!?"~…:;()]/;
const HasPunctuation = /[^\p{L}\p{N}\s]/u;

/**
 * Lays our romaji's gaps and punctuation over the file's romaji of the same
 * text, keeping the file's letters. The two are lined up letter by letter
 * (they spell some words differently: wo and o, ou and oo), and a gap or a
 * comma goes in where the letters on at least one side of it agree. Where the
 * file already has punctuation it stays as it is.
 *
 *   gaii + "ga ii" → ga ii
 *   kimiwazuruizurui + "kimi wa zurui, zurui" → kimi wa zurui, zurui
 */
const carryLayout = (theirs: string, ours: string): string => {
  const oLetters: string[] = [];
  const oBefore: string[] = [];
  let separator = "";
  for (const c of ours) {
    if (IsLetter.test(c)) {
      oLetters.push(c.toLowerCase());
      oBefore.push(separator);
      separator = "";
    } else if (/\s/.test(c)) {
      if (!separator.endsWith(" ")) separator += " ";
    } else if (CarriedPunctuation.test(c)) {
      separator += c;
    }
  }
  const oAfter = separator.trim();

  const chars = [...theirs];
  const tAt: number[] = [];
  chars.forEach((c, k) => {
    if (IsLetter.test(c)) tAt.push(k);
  });
  const tLetters = tAt.map((k) => chars[k].toLowerCase());
  const n = tLetters.length;
  const m = oLetters.length;
  if (n === 0 || m === 0) return theirs;

  // Edit distance, then back from the end to pair the letters up.
  const cost: number[][] = Array.from({ length: n + 1 }, (_, i) =>
    Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      cost[i][j] = Math.min(
        cost[i - 1][j - 1] + (tLetters[i - 1] === oLetters[j - 1] ? 0 : 1),
        cost[i - 1][j] + 1,
        cost[i][j - 1] + 1
      );
    }
  }
  const pairedWith: number[] = Array.from({ length: m }, () => -1);
  for (let i = n, j = m; i > 0 && j > 0; ) {
    if (cost[i][j] === cost[i - 1][j - 1] + (tLetters[i - 1] === oLetters[j - 1] ? 0 : 1)) {
      pairedWith[j - 1] = i - 1;
      i--;
      j--;
    } else if (cost[i][j] === cost[i - 1][j] + 1) {
      i--;
    } else {
      j--;
    }
  }

  // What goes in front of each of the file's letters, where it changes.
  const replaceBefore = new Map<number, string>();
  oBefore.forEach((sep, j) => {
    let i = pairedWith[j];
    if (sep === "" || i < 0) return;
    const agrees =
      tLetters[i] === oLetters[j] || (i > 0 && j > 0 && tLetters[i - 1] === oLetters[j - 1]);
    if (!agrees) return;
    // A file that writes を "wo" where ours is "o": the gap goes before its w,
    // not inside the word.
    const particleO = oLetters[j] === "o" && (j === m - 1 || oBefore[j + 1] !== "");
    if (particleO && i > 0 && tLetters[i - 1] === "w" && !pairedWith.includes(i - 1)) i--;
    const from = i === 0 ? 0 : tAt[i - 1] + 1;
    const existing = chars.slice(from, tAt[i]).join("");
    if (HasPunctuation.test(existing)) return;
    if (i === 0) {
      const lead = sep.trim();
      if (lead !== "") replaceBefore.set(i, existing + lead);
    } else if (sep.trim() !== "") {
      replaceBefore.set(i, sep);
    } else if (!/\s/.test(existing)) {
      replaceBefore.set(i, " ");
    }
  });

  let result = "";
  let from = 0;
  tAt.forEach((k, i) => {
    const replacement = replaceBefore.get(i);
    result += replacement !== undefined ? replacement : chars.slice(from, k).join("");
    result += chars[k];
    from = k + 1;
  });
  const tail = chars.slice(from).join("");
  if (oAfter !== "" && !HasPunctuation.test(tail)) result += oAfter + tail;
  else result += tail;
  return result;
};

/**
 * Gives a line of supplied, run-together romaji the gaps, punctuation and
 * capitals of our own romaji, keeping the file's spelling. Gaps go where our
 * reading of the Japanese ends a word, on top of any the file has: between
 * syllables, and inside a syllable (or a Line or Static line) that holds more
 * than one word.
 */
const tidyRunTogetherLine = async (unit: RomanizeUnit): Promise<boolean> => {
  const { syllables } = unit;
  const ours = await RomanizeJapaneseLine(
    syllables.map((s) => ({ Text: s.Text ?? "", IsPartOfWord: s.IsPartOfWord }))
  );
  const before = syllables.map((s) => `${s.TransliteratedText}|${s.TransliteratedIsPartOfWord}`);
  const supplied = syllables.map(hasTransliteration);
  const texts = syllables.map((s, i) =>
    supplied[i] ? carryLayout(s.TransliteratedText, ours[i].text) : (s.Text ?? "")
  );
  capitalizeSentences(texts, syllables.map((s) => s.Text ?? ""));
  syllables.forEach((s, i) => {
    // A syllable the file left alone is romanized (or not) like any other.
    if (supplied[i]) s.TransliteratedText = texts[i];
    if (
      i < syllables.length - 1 &&
      ours[i].gapAfter &&
      (s.TransliteratedIsPartOfWord ?? s.IsPartOfWord) !== false
    ) {
      s.TransliteratedIsPartOfWord = false;
    }
  });
  return syllables.some((s, i) => `${s.TransliteratedText}|${s.TransliteratedIsPartOfWord}` !== before[i]);
};

/**
 * Whether lyrics (from the cache, say) carry the Japanese spelling currently
 * chosen. Lyrics from before the marker existed were spelled the previous way.
 */
export const JapaneseRomajiIsCurrent = (lyrics: any): boolean => {
  const spelling = lyrics?.JapaneseRomaji ?? (lyrics?.Language === "jpn" ? "said" : undefined);
  return spelling === undefined || spelling === japaneseRomajiSpelling();
};

/**
 * Romanizes the lyrics in place. Resolves to false when a script couldn't be
 * read in full (the Japanese dictionary or a package didn't load), so the
 * caller can skip caching the result and try again next time.
 */
export const ProcessLyrics = async (lyrics: any): Promise<boolean> => {
  // Transliterations the API already shipped are preferred and never overwritten,
  // but we still romanize any entry that's missing one — partial API data should
  // not leave gaps.
  StripEmptyLyricsLines(lyrics);

  const { francText, scriptText, units } = gatherText(lyrics);

  // A line written only in Latin letters has nothing to romanize, so romaji a
  // lyrics file gives one anyway ("ayy" under "Ayy,") is dropped, in both the
  // row under the line and the view that shows romaji in its place.
  for (const unit of units) {
    const text = unit.syllables.map((s) => s.Text ?? "").join("");
    if (!HasLyricsText(text) || NeedsRomanization(text)) continue;
    for (const syllable of unit.syllables) {
      delete syllable.TransliteratedText;
      delete syllable.TransliteratedIsPartOfWord;
    }
  }
  const hadApiTransliterations =
    lyrics.HasTransliterations === true &&
    units.some((unit) => unit.syllables.some(hasTransliteration));

  const language = franc(francText);
  const languageISO2 = langs.where("3", language)?.["1"];
  lyrics.Language = language;
  lyrics.LanguageISO2 = languageISO2;

  const presentScripts = detectPresentScripts(scriptText, language, languageISO2);

  const writtenRomaji = isExperimentEnabled("romajiAsWritten");
  const japanese = presentScripts.includes("Japanese");
  // Which Japanese spelling the lyrics carry, so cached lyrics made with the
  // other one are romanized again (see JapaneseRomajiIsCurrent). Set even when
  // the file supplies all the romaji, or those lyrics would never match.
  if (japanese) lyrics.JapaneseRomaji = japaneseRomajiSpelling();
  // Picked before our own romaji fills any gaps in the file's.
  const runTogether = japanese && writtenRomaji ? runTogetherLines(units) : [];

  let appliedRomanization = false;
  let complete = true;
  const needsRomanizing =
    presentScripts.length > 0 &&
    units.some((unit) => unit.syllables.some((s) => !hasTransliteration(s)));
  // The file's own romaji reads fine as it is, so tidying never waits for the
  // dictionary: without it the lyrics show as supplied, aren't cached, and are
  // tidied on a later fetch.
  const packages = needsRomanizing ? await loadPackagesForScripts(presentScripts) : {};
  if (runTogether.length > 0) {
    if (KuromojiAnalyzer.isReady()) {
      for (const unit of runTogether) {
        try {
          if (await tidyRunTogetherLine(unit)) appliedRomanization = true;
        } catch (error) {
          romanizationLogger.warn("Supplied romaji couldn't be tidied", error);
        }
      }
    } else {
      complete = false;
    }
  }

  // Skip the work when there are no romanizable scripts or every entry already
  // has a transliteration.
  if (needsRomanizing) {
    const ukrainian = UkrainianTextTest.test(scriptText);
    for (const unit of units) {
      if (unit.syllables.every(hasTransliteration)) continue;
      try {
        const result = await romanizeUnit(unit, presentScripts, packages, ukrainian, writtenRomaji);
        if (!result.complete) complete = false;
        if (applyUnit(unit, result)) appliedRomanization = true;
      } catch (error) {
        romanizationLogger.warn("Line romanization failed", error);
      }
    }
  }

  // True if the API shipped transliterations or we generated any here.
  lyrics.HasTransliterations = hadApiTransliterations || appliedRomanization;

  if (lyrics.HasTransliterations === true) {
    PageContainer?.classList.add("Lyrics_RomanizationAvailable");
  } else {
    PageContainer?.classList.remove("Lyrics_RomanizationAvailable");
  }

  return complete;
};
