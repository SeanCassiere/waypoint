// Syntax colours for the Changes page's line diffs. Like fragments, these are made per request and
// never stored, so they don't affect TEXT_RENDERER_VERSION.
import type { GrammarState, ThemedToken } from "@shikijs/core";

import { escapeHtml, getHighlighter, type ShikiLanguage } from "./render.ts";
import { codeTokens, TEXT_LIMITS, tokenStyle } from "./text.ts";

/** A line diff's row: `base` and `head` are 1-based line numbers. */
export interface SourceRow {
  readonly op: "equal" | "insert" | "delete" | "hunk";
  readonly base?: number;
  readonly head?: number;
  readonly text: string;
  readonly words?: readonly { op: "equal" | "insert" | "delete"; text: string }[];
}
export interface HighlightJob {
  /** Each side's whole file, split into lines as the diff splits it. */
  readonly base: readonly string[];
  readonly head: readonly string[];
  readonly rows: readonly SourceRow[];
  readonly language: ShikiLanguage;
  /** When the result stops being useful (`Date.now()` time). */
  readonly deadline: number;
}

/** The most lines and characters tokenized between two looks at the clock. */
const CHUNK_LINES = 100;
const CHUNK_CHARS = 4096;
/** The most HTML one call returns (UTF-16 units). A colour costs about 60 characters a token, so
 * minified code within the input limits could otherwise make megabytes. */
export const MAX_ROWS_HTML: number = 2 * 1024 * 1024;

/**
 * One row's HTML: its tokens in colour, its word marks plain. Null unless the tokens and the marks
 * each spell out exactly the row's text, without a boundary inside a surrogate pair, and when
 * nothing in it has a colour. Tokens in the theme's own ink (`ink`) take the page's instead.
 */
function rowHtml(row: SourceRow, tokens: readonly ThemedToken[], ink: string): string | null {
  const words = row.words ?? [{ op: "equal", text: row.text }];
  if (words.map((word) => word.text).join("") !== row.text) return null;
  if (tokens.map((token) => token.content).join("") !== row.text) return null;
  let html = "";
  let run = "";
  let runStyle: string | undefined;
  let coloured = false;
  const flush = () => {
    if (run && runStyle) {
      html += `<span style="${runStyle}">${escapeHtml(run)}</span>`;
      coloured = true;
    } else html += escapeHtml(run);
    run = "";
  };
  // The next token to show, and how much of it the words so far have covered.
  let index = 0;
  let used = 0;
  for (const word of words) {
    if (!word.text.isWellFormed()) return null;
    if (word.op !== "equal") {
      flush();
      const tag = word.op === "insert" ? "ins" : "del";
      html += `<${tag}>${escapeHtml(word.text)}</${tag}>`;
    }
    let left = word.text.length;
    while (left > 0) {
      const token = tokens[index];
      if (!token) return null;
      const piece = token.content.slice(used, used + left);
      if (word.op === "equal") {
        if (!piece.isWellFormed()) return null;
        const own = tokenStyle(token);
        const style = own?.toLowerCase() === ink ? undefined : own;
        if (style !== runStyle) flush();
        runStyle = style;
        run += piece;
      }
      left -= piece.length;
      used += piece.length;
      if (used === token.content.length) {
        index++;
        used = 0;
      }
    }
  }
  flush();
  return coloured ? html : null;
}

/**
 * Each row's highlighted HTML, null where a row stays plain. Files are tokenized from their first
 * line to the last one a row needs, so strings and comments that span lines are right. An empty
 * list is a final "all plain" (too many lines, or too much HTML); undefined means it was late or
 * failed, and may work next time.
 *
 * Tokenizing is synchronous: the clock is checked between chunks, and Shiki checks it within a
 * line, but one slow regex can't be interrupted. So this runs in the diff worker, which is stopped
 * if it overruns.
 */
export async function highlightRows(job: HighlightJob): Promise<(string | null)[] | undefined> {
  try {
    const { rows, deadline } = job;
    const instance = await getHighlighter();
    const out = rows.map((): string | null => null);
    let size = 0;
    for (const side of ["base", "head"] as const) {
      // Unchanged rows are the same on both sides; the head's colours show.
      const wanted = new Map<number, number>();
      rows.forEach((row, index) => {
        const line =
          row.op === "hunk" || (row.op === "delete") !== (side === "base") ? 0 : row[side];
        if (line) wanted.set(line, index);
      });
      if (!wanted.size) continue;
      if (job[side].length > TEXT_LIMITS.highlightLines) return [];
      const lines = job[side].slice(0, Math.max(...wanted.keys()));
      let grammarState: GrammarState | undefined;
      let at = 0;
      while (at < lines.length) {
        const left = deadline - Date.now();
        if (left <= 0) return undefined;
        const chunk: string[] = [];
        let chars = 0;
        do {
          // Shiki drops the CR of a CRLF; it goes back on below.
          const line = (lines[at + chunk.length] ?? "").replace(/\r$/u, "");
          chunk.push(line);
          chars += line.length;
        } while (
          at + chunk.length < lines.length &&
          chunk.length < CHUNK_LINES &&
          chars < CHUNK_CHARS
        );
        const result = codeTokens(instance, chunk, job.language, {
          tokenizeTimeLimit: left,
          ...(grammarState ? { grammarState } : {}),
        });
        // A line cut short by the time limit is wrong from there on, and so is every later one.
        if (Date.now() >= deadline) return undefined;
        if (result.tokens.length !== chunk.length) return [];
        for (const [offset, tokens] of result.tokens.entries()) {
          const index = wanted.get(at + offset + 1);
          const row = index === undefined ? undefined : rows[index];
          if (index === undefined || !row) continue;
          if (row.text !== lines[at + offset]) continue;
          const html = rowHtml(
            row,
            row.text.endsWith("\r") ? [...tokens, { content: "\r", offset: 0 }] : tokens,
            (result.fg ?? "").toLowerCase(),
          );
          out[index] = html;
          size += html?.length ?? 0;
          if (size > MAX_ROWS_HTML) return [];
        }
        grammarState = result.grammarState;
        at += chunk.length;
      }
    }
    return out;
  } catch {
    return undefined;
  }
}
