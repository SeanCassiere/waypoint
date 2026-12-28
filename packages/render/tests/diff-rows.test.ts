import { describe, expect, it } from "vitest";

import { MAX_ROWS_HTML } from "../src/diff-rows.ts";
import {
  highlightRows,
  renderText,
  sourceLanguage,
  TEXT_LIMITS,
  type HighlightJob,
  type SourceRow,
} from "../src/index.ts";

const text = (html: string): string =>
  html
    .replace(/<[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
const highlight = (job: Partial<HighlightJob>) =>
  highlightRows({
    base: [],
    head: [],
    rows: [],
    language: "typescript",
    deadline: Date.now() + 60_000,
    ...job,
  });
const unchanged = (lines: readonly string[]): SourceRow[] =>
  lines.map((line, at) => ({ op: "equal", base: at + 1, head: at + 1, text: line }));
/** The rows' HTML when every line of a file is an unchanged row. */
const whole = (lines: readonly string[], language: HighlightJob["language"] = "typescript") =>
  highlight({ head: lines, rows: unchanged(lines), language });
const COMMENT = "--shiki-light:#5c646d";

describe("syntax colours for line diffs", () => {
  it("takes removed lines from the base and the others from the head", async () => {
    const out = await highlight({
      base: ["/*", "old", "*/"],
      head: ["const a = 1;", "// new"],
      rows: [
        { op: "hunk", text: "9 unchanged lines" },
        { op: "delete", base: 2, text: "old" },
        { op: "insert", head: 2, text: "// new" },
        { op: "equal", base: 1, head: 1, text: "const a = 1;" },
      ],
    });
    expect(out?.[0]).toBeNull();
    // Inside a comment that starts on a line the diff doesn't show.
    expect(out?.[1]).toBe(`<span style="${COMMENT};--shiki-dark:#a1a7ad">old</span>`);
    expect(out?.[2]).toContain(COMMENT);
    expect(out?.[3]).toContain("--shiki-light:#b5313d");
    // The theme's own ink is left to the page.
    expect(out?.join("")).not.toMatch(/#24292e/i);
  });

  it("carries strings and comments across lines and chunks", async () => {
    const lines = [
      "const a = `start",
      ...Array.from({ length: 350 }, (_, index) => `text ${index}`),
      "end`; // done",
    ];
    const out = await whole(lines);
    expect(out).toHaveLength(lines.length);
    for (const html of out!.slice(1, -1))
      expect(html).toMatch(/^<span style="[^"]+">text \d+<\/span>$/);
    expect(new Set(out!.slice(1, -1).map((html) => html?.slice(0, 40))).size).toBe(1);
    expect(out!.at(-1)).toContain(COMMENT);
    // The same colours as the text view, which tokenizes in one go.
    const view = await renderText(lines.join("\n"), { mime: "text/typescript", byteLength: 1 });
    expect(view).toContain(out![200]!);
  });

  it("shows word marks plain where they cross tokens, and colours the rest", async () => {
    const line = 'const name = "a < b";';
    const [html] = (await highlight({
      head: [line],
      rows: [
        {
          op: "insert",
          head: 1,
          text: line,
          words: [
            { op: "equal", text: "const na" },
            { op: "insert", text: 'me = "a <' },
            { op: "equal", text: ' b";' },
          ],
        },
      ],
    }))!;
    expect(html).toContain("<ins>me = &quot;a &lt;</ins>");
    expect(html).toMatch(/<\/ins><span style="[^"]+"> b&quot;<\/span>;$/);
    expect(text(html!)).toBe(line);
  });

  it("escapes everything and keeps each row's exact text", async () => {
    const lines = [
      "const a = '</span><script>alert(1)</script>&amp;';",
      'x("\u202e\u0000😀" + `😀`) // 😀 "><img onerror=x>',
      "",
      "\t  ",
      "carriage\rreturn",
      "windows();\r",
      "twice\r\r",
    ];
    for (const language of ["typescript", "html", "markdown", "bash"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One language at a time.
      const out = (await whole(lines, language))!;
      expect(out.map((html, index) => (html === null ? lines[index] : text(html)))).toEqual(lines);
      // Nothing to colour: the row stays as it was.
      expect(out[2]).toBeNull();
      for (const html of out)
        expect((html ?? "").replace(/<span style="[\w#:;-]+">|<\/span>/g, "")).not.toMatch(/[<>"]/);
    }
  });

  it("never splits a surrogate pair", async () => {
    const [html, broken] = (await highlight({
      head: ['"😀"', '"😀"'],
      rows: [
        {
          op: "insert",
          head: 1,
          text: '"😀"',
          words: [
            { op: "equal", text: '"' },
            { op: "insert", text: "😀" },
            { op: "equal", text: '"' },
          ],
        },
        {
          op: "insert",
          head: 2,
          text: '"😀"',
          words: [
            { op: "equal", text: '"\ud83d' },
            { op: "insert", text: '\ude00"' },
          ],
        },
      ],
    }))!;
    expect(html).toContain("<ins>😀</ins>");
    expect(broken).toBeNull();
  });

  it("leaves a row plain when the file or its words don't match its text", async () => {
    const out = await highlight({
      head: ["const a = 1;", "const b = 2;", "const c = 3;"],
      rows: [
        { op: "insert", head: 1, text: "const z = 1;" },
        { op: "insert", head: 2, text: "const b = 2;", words: [{ op: "equal", text: "const" }] },
        { op: "insert", head: 3, text: "const c = 3;" },
        { op: "insert", head: 9, text: "const d = 4;" },
      ],
    });
    expect(out?.map((html) => html !== null)).toEqual([false, false, true, false]);
  });

  it("is plain for good over its limits, and undefined when late", async () => {
    const long = Array.from({ length: TEXT_LIMITS.highlightLines + 1 }, () => "a");
    expect(await highlight({ head: long, rows: unchanged(["a"]) })).toEqual([]);
    const dense = Array.from({ length: 60 }, () => '{"a":1},'.repeat(600));
    expect(dense.join("").length * 7).toBeGreaterThan(MAX_ROWS_HTML / 2);
    expect(await whole(dense, "json")).toEqual([]);
    expect(
      await highlight({ head: ["a"], rows: unchanged(["a"]), deadline: Date.now() - 1 }),
    ).toBeUndefined();
  });

  it("knows the language of every highlighted type shown as source", () => {
    expect(sourceLanguage("text/markdown")).toBe("markdown");
    expect(sourceLanguage("text/html; charset=utf-8")).toBe("html");
    expect(sourceLanguage("text/typescript")).toBe("typescript");
    for (const mime of ["text/plain", "text/csv", "application/xml"])
      expect(sourceLanguage(mime)).toBeNull();
  });
});
