// deno-lint-ignore-file no-explicit-any
// @ts-ignore: plain JS module without types
import { kanaToRomaji as KanaToRomaji } from "kuroshiro/src/util.js";
import * as KuromojiAnalyzer from "./KuromojiAnalyzer.ts";

/**
 * Japanese romanization: kuromoji (IPADIC) reads the whole line, so kanji get
 * their reading in context and words split over several syllables keep it,
 * and Hepburn writes it out. The spelling is the one romanized lyric pages
 * use: long vowels as written ("kyou", "koohii"), particles as said ("wa",
 * "e", "o"), and a gap between words with endings kept on their word
 * ("kimi no namae o yonde ita").
 */

export type LineSyllable = { Text: string; IsPartOfWord?: boolean };
/** One syllable's romaji, and whether a word ends after it. */
export type RomanizedSyllable = { text: string; gapAfter: boolean };

type Token = {
  surface: string;
  /** Katakana as written, with particles as said. */
  reading: string;
  pos: string;
  posDetail: string;
  /** UTF-16 offset in the line. */
  start: number;
};

const MACRONS: Record<string, string> = { ā: "aa", ī: "ii", ū: "uu", ē: "ee", ō: "oo" };

/**
 * Hepburn, with ー written as the vowel again (コーヒー → koohii) and っち as
 * cchi (kocchi), the way romanized lyrics write it. A Latin word in the line
 * keeps its letters (catch).
 */
const romanize = (kana: string): string => {
  const romaji = (KanaToRomaji(kana, "hepburn") as string)
    .trim()
    .replace(/[āīūēō]/g, (c) => MACRONS[c] ?? c);
  return /[a-z]/i.test(kana) ? romaji : romaji.replace(/tch/g, "cch");
};

const isKanaChar = (c: string) => c >= "぀" && c <= "ヿ";
const isKanji = (c: string) =>
  (c >= "一" && c <= "鿏") ||
  (c >= "豈" && c <= "﫿") ||
  (c >= "㐀" && c <= "䶿") ||
  c === "々";
const isJapaneseChar = (c: string) => isKanaChar(c) || isKanji(c);
const hasJapanese = (s: string) => [...s].some(isJapaneseChar);
const toKatakana = (s: string) =>
  s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));

/**
 * Half-width katakana (ｿﾝﾅ) as the dictionary knows it (ソンナ), one
 * character for one, so every syllable keeps its length.
 */
const widenKatakana = (text: string) =>
  text.replace(/[｡-ﾟ]/g, (c) => {
    const wide = c.normalize("NFKC");
    return wide.length === 1 ? wide : c;
  });

/** The particles that aren't said as written. */
const PARTICLES: Record<string, string> = { は: "ワ", へ: "エ", を: "ヲ" };

const known = (value: unknown) =>
  typeof value === "string" && value !== "" && value !== "*" ? value : undefined;

/**
 * Older and variant forms of kanji (樂, 會, 噓) the dictionary only knows in
 * their standard form. One character for one, so the line keeps its length.
 */
const VARIANT_KANJI: Record<string, string> = {
  樂: "楽", 會: "会", 氣: "気", 噓: "嘘", 國: "国", 學: "学", 戀: "恋", 櫻: "桜",
  來: "来", 體: "体", 聲: "声", 實: "実", 變: "変", 廣: "広", 歸: "帰", 處: "処",
  盡: "尽", 單: "単", 傳: "伝", 當: "当", 對: "対", 黑: "黒", 齒: "歯", 爲: "為",
  繪: "絵", 澤: "沢", 鐵: "鉄", 驛: "駅", 觸: "触", 點: "点", 晝: "昼", 壽: "寿",
};

/**
 * Words the dictionary doesn't have, spelled in kana so it reads them, and the
 * words around them, right: 疾うに alone reads as 疾 (unread) + うに (sea
 * urchin). Verbs are listed by their stem, so every form is covered.
 */
const RESPELLED: Record<string, string> = {
  疾う: "とう",
  揺蕩: "たゆた",
  此の: "この",
  其の: "その",
  嘘憑き: "うそつき",
  踠: "もが",
  嗤: "わら",
};
const RESPELLED_KEYS = Object.keys(RESPELLED).sort((a, b) => b.length - a.length);

/**
 * Readings for a kanji the dictionary leaves unread on its own (鬱, 隕), used
 * only when it does: in a word it knows, a kanji keeps that word's reading.
 */
const LONE_KANJI: Record<string, string> = {
  鬱: "ウツ", 躁: "ソウ", 隕: "イン", 頸: "ケイ", 哀: "アイ", 儘: "ママ", 迷: "メイ",
  遊: "ユウ", 違: "チガ", 圧: "アツ", 凡: "ボン", 疾: "シツ", 搏: "ハク", 蕩: "トウ",
  剥: "ハ", 椰: "ヤ",
};

/**
 * The line as the dictionary is given it, and for each offset in it that
 * falls between two characters of the line, that offset in the line. Inside a
 * respelled word there is none.
 */
const respell = (text: string): { spelled: string; toText: Map<number, number> } => {
  let spelled = "";
  const toText = new Map<number, number>();
  let i = 0;
  while (i < text.length) {
    toText.set(spelled.length, i);
    const word = RESPELLED_KEYS.find((key) => text.startsWith(key, i));
    if (word) {
      spelled += RESPELLED[word];
      i += word.length;
    } else {
      spelled += VARIANT_KANJI[text[i]] ?? text[i];
      i++;
    }
  }
  toText.set(spelled.length, text.length);
  return { spelled, toText };
};

/**
 * 側 is gawa as the end of a phrase (右側, 向こう側) but soba when it stands on
 * its own, after の, a particle or at the start (君の側に).
 */
const readsSoba = (t: any, previous: any): boolean => {
  if (t.surface_form !== "側" || known(t.reading) !== "ガワ") return false;
  return !previous || previous.pos === "助詞" || previous.pos === "連体詞";
};

const readingOf = (t: any, previous?: any): string => {
  const surface: string = t.surface_form;
  const reading = known(t.reading);
  if (t.pos === "助詞" && PARTICLES[surface]) return PARTICLES[surface];
  if (readsSoba(t, previous)) return "ソバ";
  if (!hasJapanese(surface)) return surface;
  if (reading) return toKatakana(reading);
  if ([...surface].every(isKanaChar)) return toKatakana(surface);
  const chars = [...surface];
  if (chars.every((c) => isKanaChar(c) || LONE_KANJI[c])) {
    return chars.map((c) => LONE_KANJI[c] ?? toKatakana(c)).join("");
  }
  return surface;
};

/**
 * Words the dictionary reads wrong although it knows them: a counted phrase
 * read as its parts (二人 as ni + nin, 一歩 as ichi + ho) and 明後日 as
 * myougonichi. Matched on the tokens as the dictionary gave them, so the
 * words around keep their context, and not at the end of a number (十二人).
 */
const READINGS: Record<string, string> = {
  二人: "フタリ",
  一人: "ヒトリ",
  一歩: "イッポ",
  明後日: "アサッテ",
};
/** What a respelled counted phrase is marked as, so 先 after it starts a word (一歩 先へ), unlike 二人目. */
const COUNTED = "数詞句";
const READING_LENGTH = Math.max(...Object.keys(READINGS).map((word) => word.length));
const ENDS_IN_NUMBER = /[0-9０-９一二三四五六七八九十百千万]$/;

const applyReadings = (tokens: any[]): any[] => {
  const result: any[] = [];
  for (let i = 0; i < tokens.length; i++) {
    let joined = "";
    let found: { word: string; count: number } | undefined;
    for (let j = i; j < tokens.length && joined.length < READING_LENGTH; j++) {
      joined += tokens[j].surface_form;
      if (READINGS[joined]) found = { word: joined, count: j - i + 1 };
    }
    const previous = result[result.length - 1]?.surface_form ?? "";
    if (found && !(found.count > 1 && ENDS_IN_NUMBER.test(previous))) {
      result.push({
        surface_form: found.word,
        pos: "名詞",
        pos_detail_1: COUNTED,
        reading: READINGS[found.word],
      });
      i += found.count - 1;
    } else result.push(tokens[i]);
  }
  return result;
};

/**
 * The dictionary has names that end in a particle (ときを, ときの), so a
 * particle right after a word written in kana reads as part of it (tokio).
 * Such a name is read as the word and the particle.
 */
const NAME_WITH_PARTICLE = /^[ぁ-ゖー]+[をの]$/;

const parseWithFixes = async (spelled: string): Promise<any[]> => {
  const raw: any[] = await KuromojiAnalyzer.parse(spelled);
  const split: any[] = [];
  for (const t of raw) {
    if (t.pos === "名詞" && t.pos_detail_1 === "固有名詞" && NAME_WITH_PARTICLE.test(t.surface_form)) {
      const particle = t.surface_form.slice(-1);
      split.push(...(await KuromojiAnalyzer.parse(t.surface_form.slice(0, -1))));
      split.push({ surface_form: particle, pos: "助詞", pos_detail_1: particle === "の" ? "連体化" : "格助詞", reading: toKatakana(particle) });
    } else split.push(t);
  }
  return applyReadings(split);
};

const tokenize = async (text: string): Promise<Token[]> => {
  const { spelled, toText } = respell(text);
  const raw = await parseWithFixes(spelled);
  // Back onto the line as written. A token that ends inside a respelled word
  // takes the next one in, so every token is a piece of the line.
  const tokens: Token[] = [];
  let offset = 0;
  let pending: Token | undefined;
  let pendingFrom = 0;
  let previousRaw: any;
  for (const t of raw) {
    const reading = readingOf(t, previousRaw);
    if (t.pos_detail_1 !== "空白") previousRaw = t;
    if (!pending) {
      pending = { surface: "", reading: "", pos: t.pos, posDetail: t.pos_detail_1, start: 0 };
      pendingFrom = offset;
    }
    pending.reading += reading;
    offset += t.surface_form.length;
    const end = toText.get(offset);
    if (end === undefined) continue;
    pending.surface = text.slice(toText.get(pendingFrom), end);
    tokens.push(pending);
    pending = undefined;
  }

  // A verb or adjective ending in っ takes the next token in (言っ|て → itte).
  for (let i = 0; i + 1 < tokens.length; i++) {
    const t = tokens[i];
    if ((t.pos === "動詞" || t.pos === "形容詞") && t.surface.length > 1 && /[っッ]$/.test(t.surface)) {
      t.surface += tokens[i + 1].surface;
      t.reading += tokens[i + 1].reading;
      tokens.splice(i-- + 1, 1);
    }
  }

  let at = 0;
  for (const t of tokens) {
    t.start = at;
    at += t.surface.length;
  }
  if (tokens.map((t) => t.surface).join("") !== text) {
    throw new Error("Tokens don't cover the line");
  }
  return tokens;
};

const INFLECTING = new Set(["動詞", "形容詞", "助動詞"]);
const VOWEL_KANA: Record<string, string> = { ア: "a", イ: "i", ウ: "u", エ: "e", オ: "o" };

/** A lone vowel that holds the sound before it (うるせ|え → urusee). */
const stretches = (token: Token, previous: Token | undefined) => {
  const vowel = VOWEL_KANA[toKatakana(token.surface)];
  if (!vowel || !previous || !hasJapanese(previous.surface)) return false;
  return romanize(previous.reading).slice(-1) === vowel;
};

/** A piece of a Latin word: letters, digits or an apostrophe. */
const LATIN_WORD = /^[\p{Script=Latin}\p{N}'’]+$/u;

/**
 * Conjunctive particles that link two clauses are words of their own (itai
 * kara, iku kedo, ame na node); the ones that make a verb form (te, de, ba,
 * nagara) stay on the verb.
 */
const LINKS_CLAUSES = new Set(["から", "けど", "けれど", "けれども", "が", "のに", "ので", "し", "と", "ものの"]);

/**
 * Endings that stay on the word before: verb and adjective endings (yonde,
 * ita, ikou), て/で, and suffixes (tomodachisan). A copula after a noun stays
 * its own word (suki da).
 */
const attaches = (token: Token, previous: Token | undefined) =>
  (token.pos === "助動詞" && !!previous && INFLECTING.has(previous.pos)) ||
  (token.pos === "助詞" && token.posDetail === "接続助詞" && !LINKS_CLAUSES.has(token.surface)) ||
  (token.posDetail === "接尾" && !(previous?.posDetail === COUNTED && token.surface === "先")) ||
  // Latin letters and marks written together are one word (I'm, don't); the
  // dictionary splits them at the apostrophe.
  (!!previous && LATIN_WORD.test(previous.surface) && LATIN_WORD.test(token.surface)) ||
  // A one-kanji noun the dictionary split off the noun after it is part of it
  // (完|全体 → kanzentai).
  (!!previous &&
    previous.pos === "名詞" &&
    previous.posDetail === "一般" &&
    previous.surface.length === 1 &&
    isKanji(previous.surface) &&
    token.pos === "名詞" &&
    [...token.surface].every(isKanji)) ||
  // Casual ん (やってんの, 抜かしてんだ) is said as part of the word before.
  (!!previous && /^[んン]$/.test(token.surface)) ||
  // A ー on its own stretches the sound before it (せー → see).
  (!!previous && /^[ーｰ〜～]+$/.test(token.surface)) ||
  // A hyphen joins the words on either side (ドキ-ドキ → doki-doki); the
  // dictionary reads it as a token of its own, so the word after it would
  // otherwise start apart.
  (!!previous && /^[-‐‑－]+$/.test(previous.surface)) ||
  stretches(token, previous);

const OPENS = /^[「『（(“‘〈《【]$/;

/**
 * A reading in sounds, the units shared out between kanji: small kana, ー,
 * ン and ッ stay with the kana before them, so a kanji never starts with one
 * (千里眼 → セン|リ|ガン, 一歩 → イッ|ポ).
 */
const morae = (reading: string): string[] => {
  const result: string[] = [];
  for (const c of reading) {
    if (result.length === 0 || !"ャュョァィゥェォヮーンッ".includes(c)) result.push(c);
    else result[result.length - 1] += c;
  }
  return result;
};

/**
 * Shares a reading between characters by mora, the extra mora going to the
 * last (名前 → ナ|マエ); with fewer morae than characters the first ones get
 * them, so nothing sung is left without a reading.
 */
const share = (reading: string, count: number): string[] => {
  const parts = morae(reading);
  const cut = parts.length < count ? Math.round : Math.floor;
  return Array.from({ length: count }, (_, i) =>
    parts.slice(cut((i * parts.length) / count), cut(((i + 1) * parts.length) / count)).join("")
  );
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * One kana reading per character of a word. Kana read as themselves, and each
 * run of kanji takes the reading between them (走り出す → ハシ|リ|ダ|ス); a run
 * of several kanji shares its part by mora.
 */
const charReadings = (surface: string, reading: string): string[] => {
  const runs = surface.match(/[぀-ヿ]+|[^぀-ヿ]+/g) ?? [];
  const pattern = new RegExp(
    `^${runs.map((run) => (isKanaChar(run[0]) ? `(${escapeRegExp(toKatakana(run))})` : "(.+?)")).join("")}$`
  );
  const match = reading.match(pattern);
  // No clean alignment (an unusual reading): share it over the whole word.
  if (!match) return share(reading, surface.length);
  return runs.flatMap((run, i) =>
    isKanaChar(run[0]) ? toKatakana(run).split("") : share(match[i + 1], run.length)
  );
};

const RubyReading = /[(（]([ぁ-ゖァ-ーー]+)[)）]/g;

// Character index -> reading for kanji read by the kana in brackets after them
// (傾(かぶ)けば): the word's kanji and the brackets read nothing, the kana read themselves.
const rubyReadings = (text: string, tokens: Token[]): Map<number, string> => {
  const readings = new Map<number, string>();
  for (const match of text.matchAll(RubyReading)) {
    const open = match.index ?? 0;
    const word = tokens.findLast((t) => t.start + t.surface.length === open);
    if (!word) continue;
    let kanji = 0;
    while (kanji < word.surface.length && isKanji(word.surface[word.surface.length - 1 - kanji]))
      kanji++;
    if (kanji === 0) continue;
    for (let i = open - kanji; i < open; i++) readings.set(i, "");
    const close = open + match[0].length - 1;
    for (let i = open; i <= close; i++)
      readings.set(i, i === open || i === close ? "" : toKatakana(text[i]));
  }
  return readings;
};

/**
 * Romanizes one line's syllables with the whole line as tokenizer context,
 * one entry per syllable. Romanizing each syllable alone loses sounds at the
 * seams: 段|々 reads "dan" + "々", and the っ in 黙っ|て has no consonant to
 * double. Here the line's reading is shared back out to the syllables it spans.
 *
 * A っ ending a syllable keeps the consonant it doubles there (黙っ|て →
 * damat|te, 発|火 → hak|ka); before a vowel, a pause or the line's end it is a
 * stop and unwritten (まっ|いっ|か → ma|ik|ka, あっ → a).
 *
 * `gapAfter` marks a syllable after which a new word starts, so the romaji
 * reads by word ("anata no koto") although the syllables are written glued.
 * A syllable with more than one word in it gets its gaps inside the text.
 */
export const RomanizeJapaneseLine = async (
  syllables: LineSyllable[]
): Promise<RomanizedSyllable[]> => {
  // Syllables that aren't part of the same word are spaced apart, so the
  // tokenizer sees the same word boundaries the lyrics do. Not between two
  // Japanese ones: many lyrics put a space after every syllable of Japanese,
  // and spaced apart the tokenizer would read each kanji on its own (世|界 →
  // "yo sakai").
  let text = "";
  const owner: number[] = [];
  const startsAt: number[] = [];
  syllables.forEach((syllable, index) => {
    const previous = syllables[index - 1];
    if (
      previous &&
      !previous.IsPartOfWord &&
      !(isJapaneseChar([...previous.Text].at(-1) ?? "") && isJapaneseChar([...syllable.Text][0] ?? ""))
    ) {
      text += " ";
      owner.push(-1);
    }
    startsAt.push(text.length);
    text += widenKatakana(syllable.Text);
    for (let i = 0; i < syllable.Text.length; i++) owner.push(index);
  });

  const tokens = await tokenize(text);
  const ruby = rubyReadings(text, tokens);
  const kana: { piece: string; newWord: boolean }[][] = syllables.map(() => []);
  const startsWord = syllables.map(() => false);
  let lastReading: string | undefined;

  tokens.forEach((token, tokenIndex) => {
    // Punctuation never starts a word ("Oh yeah, hashiridasu").
    const newWord =
      tokenIndex > 0 && /[\p{L}\p{N}]/u.test(token.surface) && !attaches(token, tokens[tokenIndex - 1]);
    if (newWord) {
      const syllable = startsAt.indexOf(token.start);
      if (syllable > 0) startsWord[syllable] = true;
    }

    let readings: string[];
    if (/^々+$/.test(token.surface) && !isKanaChar(token.reading[0] ?? "") && lastReading !== undefined) {
      // A 々 the dictionary didn't read repeats the kanji before it (燦々 → san san).
      readings = token.surface.split("").map(() => lastReading as string);
    } else if (hasJapanese(token.surface)) {
      readings = charReadings(token.surface, token.reading);
    } else {
      readings = token.surface.split("");
    }
    readings = readings.map((r, i) => ruby.get(token.start + i) ?? r);
    lastReading = readings.findLast((r) => r !== "") ?? lastReading;

    const bySyllable = new Map<number, string>();
    readings.forEach((r, i) => {
      const syllable = owner[token.start + i];
      if (syllable < 0) return;
      bySyllable.set(syllable, (bySyllable.get(syllable) ?? "") + r);
    });
    let first = true;
    for (const [syllable, piece] of [...bySyllable].sort((a, b) => a[0] - b[0])) {
      if (piece.trim() !== "") kana[syllable].push({ piece, newWord: first && newWord });
      first = false;
    }
  });

  const pieces = kana.flatMap((list, syllable) => list.map((entry) => ({ syllable, ...entry })));
  const romaji: { text: string; newWord: boolean; opens: boolean }[][] = syllables.map(() => []);
  let lastVowel = "";
  pieces.forEach(({ syllable, piece, newWord }, k) => {
    let out: string;
    if (!/[っッ]$/.test(piece)) out = romanize(piece);
    else {
      // The consonant the stop doubles, from the first sound after it.
      const next = pieces[k + 1] ? romanize(pieces[k + 1].piece) : "";
      const doubled = next.startsWith("ch")
        ? "c"
        : /^[a-z]/i.test(next) && !/^[aeioun]/i.test(next)
          ? next[0]
          : "";
      out = romanize(piece.replace(/[っッ]+$/, "")) + doubled;
    }
    // A ー in a syllable of its own holds the vowel before it (セ|ー → se|e).
    out = out
      .replace(/^ー+/, (marks) => lastVowel.repeat(marks.length))
      .replace(/[『』]/g, '"')
      .replace(/〜/g, "~");
    const vowel = out.match(/[aeiou](?=[^a-z]*$)/i)?.[0];
    if (vowel) lastVowel = vowel.toLowerCase();
    romaji[syllable].push({ text: out, newWord, opens: OPENS.test(piece.trim()) });
  });

  return romaji.map((list, index) => {
    const kept = list.filter((entry) => entry.text !== "");
    // Inside one syllable (a line that isn't split, say), words still get gaps.
    const joined = kept
      .map((entry, i) => (i > 0 && entry.newWord && !kept[i - 1].opens ? ` ${entry.text}` : entry.text))
      .join("")
      .trim();
    if (joined === "") return { text: "", gapAfter: false };
    // A word ends here when the next syllable that says anything starts one.
    let next = index + 1;
    while (next < syllables.length && !startsWord[next] && romaji[next].every((e) => !e.text)) next++;
    const gapAfter =
      next < syllables.length && startsWord[next] && !kept[kept.length - 1]?.opens;
    return { text: joined, gapAfter };
  });
};

/**
 * Kana only, for when the dictionary isn't available: kana are spelled out
 * and kanji are left as written, since reading them needs the dictionary.
 */
export const RomanizeKanaOnly = (text: string): string =>
  romanize(widenKatakana(toKatakana(text))).replace(/[『』]/g, '"').replace(/〜/g, "~");
