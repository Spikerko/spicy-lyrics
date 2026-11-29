// Parsing for the legal documents in docs/. No imports, so it runs under `bun test`.

export type LegalDocId = "terms" | "privacy";

export type LegalDoc = { id: LegalDocId; ver: number; body: string };

export type LegalBlock =
  | { type: "title" | "heading" | "paragraph"; text: string }
  | { type: "bullets" | "numbers"; items: string[] };

export type LegalInline =
  | { type: "text" | "bold" | "italic"; text: string }
  | { type: "link"; text: string; href: string };

// First line of every document: <!-- spicy-legal ver=3 -->. Hidden when GitHub renders it.
const HEADER = /^<!--\s*spicy-legal\s+ver=(\d+)\s*-->/;

/** The document behind its header, or null when the header is missing or malformed. */
export function parseLegalDoc(id: LegalDocId, text: string): LegalDoc | null {
  const trimmed = text.trimStart();
  const match = HEADER.exec(trimmed);
  if (!match) return null;
  const ver = Number(match[1]);
  if (!Number.isSafeInteger(ver) || ver < 1) return null;
  return { id, ver, body: trimmed.slice(match[0].length).trim() };
}

const BULLET = /^- /;
const NUMBER = /^\d+\. /;

/** The markdown subset the documents use: # and ## headings, paragraphs, - and 1. lists. */
export function parseLegalBlocks(body: string): LegalBlock[] {
  const blocks: LegalBlock[] = [];
  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    const text = line.trim();
    if (!text) {
      blocks.push({ type: "paragraph", text: "" });
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (text.startsWith("## ")) blocks.push({ type: "heading", text: text.slice(3) });
    else if (text.startsWith("# ")) blocks.push({ type: "title", text: text.slice(2) });
    else if (BULLET.test(text) || NUMBER.test(text)) {
      const type = BULLET.test(text) ? "bullets" : "numbers";
      const item = text.replace(type === "bullets" ? BULLET : NUMBER, "");
      if (last?.type === type) last.items.push(item);
      else blocks.push({ type, items: [item] });
    } else if (last?.type === "paragraph" && last.text) last.text += ` ${text}`;
    else blocks.push({ type: "paragraph", text });
  }
  // Empty paragraphs only mark where one block ends.
  return blocks.filter((block) => block.type !== "paragraph" || block.text);
}

const INLINE = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*(.+?)\*\*|(?<![\w])_(.+?)_(?![\w])/g;

/** Links, **bold** and _italic_ inside one block. Not nested. */
export function parseLegalInline(text: string): LegalInline[] {
  const parts: LegalInline[] = [];
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > at) parts.push({ type: "text", text: text.slice(at, match.index) });
    if (match[1] !== undefined) parts.push({ type: "link", text: match[1], href: match[2] });
    else if (match[3] !== undefined) parts.push({ type: "bold", text: match[3] });
    else parts.push({ type: "italic", text: match[4] });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({ type: "text", text: text.slice(at) });
  return parts;
}

/** Which document a link points at, so it can open in the app instead of the browser. */
export function linkedLegalDoc(href: string): LegalDocId | null {
  if (href.endsWith("/docs/terms.md")) return "terms";
  if (href.endsWith("/docs/privacy.md")) return "privacy";
  return null;
}
