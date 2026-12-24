// Selection mode's words and batches (D94), without a DOM: tests/browser/viewer/BULK-01.ts drives
// the page itself.
import { describe, expect, it } from "vitest";

import {
  bulkDoneText,
  bulkFailedDetail,
  bulkFailedText,
  bulkOk,
  bulkTitle,
  decodeFailures,
  encodeFailures,
  purgePhrase,
  purgePhraseMatches,
  runBatch,
  type BulkDone,
} from "../src/client/bulk-rules.ts";

const done = (over: Partial<BulkDone>): BulkDone => ({
  kind: "trash",
  count: 3,
  links: 0,
  revoked: false,
  erased: false,
  ...over,
});

describe("bulk words", () => {
  it("counts what each dialog acts on", () => {
    expect(bulkTitle("trash", 1)).toBe("Move 1 collection to Trash?");
    expect(bulkTitle("restore", 2)).toBe("Restore 2 collections?");
    expect(bulkTitle("purge", 12)).toBe("Permanently purge 12 collections?");
    expect(bulkTitle("revoke", 2)).toBe("Revoke 2 public links?");
    expect(bulkOk("trash", 3)).toBe("Move 3 to Trash");
    expect(bulkOk("purge", 12)).toBe("Purge 12 permanently");
  });
  it("asks a purge to type its count, forgiving case and spaces only", () => {
    expect(purgePhrase(1)).toBe("purge 1 collection");
    expect(purgePhraseMatches("  Purge 12   collections ", 12)).toBe(true);
    expect(purgePhraseMatches("purge 11 collections", 12)).toBe(false);
    expect(purgePhraseMatches("purge", 12)).toBe(false);
    expect(purgePhraseMatches("", 12)).toBe(false);
  });
  it("says what happened to the links", () => {
    expect(bulkDoneText(done({}))).toEqual({ text: "Moved 3 collections to Trash" });
    expect(bulkDoneText(done({ links: 1 })).detail).toBe(
      "1 public link is paused, not revoked. Restore asks whether to turn it back on.",
    );
    expect(bulkDoneText(done({ kind: "restore", links: 2, revoked: true })).detail).toBe(
      "2 public links were revoked.",
    );
    expect(bulkDoneText(done({ kind: "restore", links: 2 })).detail).toBe(
      "2 public links work again.",
    );
    expect(bulkDoneText(done({ kind: "purge" })).text).toBe("Purging 3 collections");
    expect(bulkDoneText(done({ kind: "purge", erased: true })).text).toBe("Purged 3 collections");
    expect(bulkDoneText(done({ kind: "revoke", count: 1 })).text).toBe("Revoked 1 public link");
  });
  it("says how many failed, and only promises a selection that's there", () => {
    expect(bulkFailedText(done({ count: 2 }), 1)).toBe("Moved 2 collections to Trash. 1 failed.");
    const failures = { text: "x", failed: [{ id: "a", message: "It's gone." }] };
    expect(bulkFailedDetail(failures, 1)).toBe("It's still selected, so you can try again.");
    expect(bulkFailedDetail(failures, 2)).toBe("They're still selected, so you can try again.");
    expect(bulkFailedDetail(failures, 0)).toBe("It's gone.");
  });
});

describe("failures left for the next load", () => {
  const failures = { text: "x", failed: [{ id: "a", message: "m" }] };
  it("round-trips on the same page only", () => {
    const raw = encodeFailures("/trash", failures);
    expect(decodeFailures(raw, "/trash")).toEqual(failures);
    expect(decodeFailures(raw, "/")).toBeNull();
  });
  it("drops anything that isn't one", () => {
    for (const raw of [null, "", "{", "[]", "null", '{"page":"/","text":"x","failed":[1]}'])
      expect(decodeFailures(raw, "/")).toBeNull();
  });
});

describe("runBatch", () => {
  const boom = new Error("boom");
  it("carries on past a failure, in order", async () => {
    const tried: number[] = [];
    const settled: number[] = [];
    const result = await runBatch(
      [1, 2, 3],
      (n) => {
        tried.push(n);
        return n === 2 ? Promise.reject(boom) : Promise.resolve();
      },
      { fatal: () => false, progress: (n) => settled.push(n) },
    );
    expect(tried).toEqual([1, 2, 3]);
    expect(settled).toEqual([1, 2, 3]);
    expect(result).toEqual({ done: [1, 3], failed: [{ item: 2, cause: boom }] });
  });
  it("stops at a fatal failure and counts the rest as failed", async () => {
    const tried: number[] = [];
    const result = await runBatch(
      [1, 2, 3, 4],
      (n) => {
        tried.push(n);
        return n === 2 ? Promise.reject(boom) : Promise.resolve();
      },
      { fatal: (cause) => cause === boom },
    );
    expect(tried).toEqual([1, 2]);
    expect(result.done).toEqual([1]);
    expect(result.failed.map(({ item }) => item)).toEqual([2, 3, 4]);
  });
});
