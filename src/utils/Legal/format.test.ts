import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { linkedLegalDoc, parseLegalBlocks, parseLegalDoc, parseLegalInline } from "./format.ts";

describe("parseLegalDoc", () => {
  test("reads the version and drops the header", () => {
    expect(parseLegalDoc("terms", "<!-- spicy-legal ver=12 -->\n# Terms\n")).toEqual({
      id: "terms",
      ver: 12,
      body: "# Terms",
    });
  });

  test("rejects a missing or malformed header", () => {
    expect(parseLegalDoc("terms", "# Terms")).toBeNull();
    expect(parseLegalDoc("terms", "<!-- spicy-legal ver=0 -->")).toBeNull();
    expect(parseLegalDoc("terms", "---\nver: 1\n---")).toBeNull();
  });

  test("both shipped documents parse", () => {
    for (const id of ["terms", "privacy"] as const) {
      const doc = parseLegalDoc(id, readFileSync(new URL(`../../../docs/${id}.md`, import.meta.url), "utf8"));
      expect(doc?.ver).toBeGreaterThan(0);
      expect(parseLegalBlocks(doc!.body)[0].type).toBe("title");
    }
  });
});

test("parseLegalBlocks groups lists and joins paragraph lines", () => {
  expect(parseLegalBlocks("# T\n\n## H\n\nOne\ntwo\n\n- a\n- b\n\n1. x\n2. y")).toEqual([
    { type: "title", text: "T" },
    { type: "heading", text: "H" },
    { type: "paragraph", text: "One two" },
    { type: "bullets", items: ["a", "b"] },
    { type: "numbers", items: ["x", "y"] },
  ]);
});

test("parseLegalInline splits links, bold and italic", () => {
  expect(parseLegalInline("_Last updated_ see **this** at [mail](mailto:a@b.c). snake_case stays")).toEqual([
    { type: "italic", text: "Last updated" },
    { type: "text", text: " see " },
    { type: "bold", text: "this" },
    { type: "text", text: " at " },
    { type: "link", text: "mail", href: "mailto:a@b.c" },
    { type: "text", text: ". snake_case stays" },
  ]);
});

test("linkedLegalDoc recognises links between the documents", () => {
  expect(linkedLegalDoc("https://github.com/Spikerko/spicy-lyrics/blob/main/docs/privacy.md")).toBe("privacy");
  expect(linkedLegalDoc("https://example.com/terms")).toBeNull();
});
