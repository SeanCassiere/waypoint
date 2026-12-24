// What the bulk actions say and how a batch runs (D94). DOM-free, so the tests import it.
import { plural } from "../viewer/format.ts";
import type { FlashInput } from "./feedback.ts";
import { normTyped } from "./trash-rules.ts";

export type BulkKind = "trash" | "restore" | "purge" | "revoke";

const noun = (kind: BulkKind): string => (kind === "revoke" ? "public link" : "collection");

const TITLES: Readonly<Record<BulkKind, (what: string) => string>> = {
  trash: (what) => `Move ${what} to Trash?`,
  restore: (what) => `Restore ${what}?`,
  purge: (what) => `Permanently purge ${what}?`,
  revoke: (what) => `Revoke ${what}?`,
};
/** The confirm dialog's title. */
export function bulkTitle(kind: BulkKind, count: number): string {
  return TITLES[kind](plural(count, noun(kind)));
}
const OKS: Readonly<Record<BulkKind, (count: number) => string>> = {
  trash: (count) => `Move ${count} to Trash`,
  restore: (count) => `Restore ${count}`,
  purge: (count) => `Purge ${count} permanently`,
  revoke: (count) => `Revoke ${count}`,
};
/** The confirm dialog's OK button. */
export function bulkOk(kind: BulkKind, count: number): string {
  return OKS[kind](count);
}

/** What a bulk purge asks to be typed: "purge 12 collections". */
export function purgePhrase(count: number): string {
  return `purge ${plural(count, "collection")}`;
}
/** Compared as a single purge's title is: case and extra spaces don't matter. */
export function purgePhraseMatches(value: string, count: number): boolean {
  return normTyped(value) === purgePhrase(count);
}

export interface BulkDone {
  kind: BulkKind;
  /** How many succeeded. */
  count: number;
  /** Public links those had: live before Move to Trash, paused before Restore. */
  links: number;
  /** Restore: whether those links were revoked first. */
  revoked: boolean;
  /** Purge: every one was erased at once (nothing had reached the cloud). */
  erased: boolean;
}
/** What a batch did, for its flash. */
export function bulkDoneText(done: BulkDone): FlashInput {
  const { kind, count, links } = done;
  const what = plural(count, noun(kind));
  const one = links === 1;
  const linked = plural(links, "public link");
  if (kind === "revoke") return { text: `Revoked ${what}` };
  if (kind === "purge")
    return done.erased
      ? { text: `Purged ${what}`, detail: "Nothing had reached the cloud." }
      : { text: `Purging ${what}`, detail: "Progress is listed under Being purged." };
  if (kind === "trash") {
    const text = `Moved ${what} to Trash`;
    if (!links) return { text };
    const detail = one
      ? `${linked} is paused, not revoked. Restore asks whether to turn it back on.`
      : `${linked} are paused, not revoked. Restore asks whether to turn them back on.`;
    return { text, detail };
  }
  const text = `Restored ${what}`;
  if (!links) return { text };
  if (done.revoked) return { text, detail: `${linked} ${one ? "was" : "were"} revoked.` };
  return { text, detail: `${linked} ${one ? "works" : "work"} again.` };
}

/** A finished batch with failures: what the page says and which rows stay selected. */
export interface BulkFailures {
  /** "Moved 2 collections to Trash. 1 failed." */
  text: string;
  failed: { id: string; message: string }[];
}
export function bulkFailedText(done: BulkDone, failed: number): string {
  return `${bulkDoneText(done).text}. ${failed} failed.`;
}
/** The error toast's second line: `shown` of the failed items are still listed (and selected). */
export function bulkFailedDetail(failures: BulkFailures, shown: number): string {
  if (!shown) return failures.failed[0]?.message ?? "";
  return shown === 1
    ? "It's still selected, so you can try again."
    : "They're still selected, so you can try again.";
}

/** Left for the page's next load, which is only trusted on the page it was written for. */
export function encodeFailures(page: string, failures: BulkFailures): string {
  return JSON.stringify({ page, ...failures });
}
export function decodeFailures(raw: string | null, page: string): BulkFailures | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const text: unknown = Reflect.get(value, "text");
  const list: unknown = Reflect.get(value, "failed");
  if (Reflect.get(value, "page") !== page || typeof text !== "string" || !Array.isArray(list))
    return null;
  const failed = list.flatMap((item: unknown) => {
    if (!item || typeof item !== "object") return [];
    const id: unknown = Reflect.get(item, "id");
    const message: unknown = Reflect.get(item, "message");
    return typeof id === "string" && typeof message === "string" ? [{ id, message }] : [];
  });
  return failed.length ? { text, failed } : null;
}

export interface BatchResult<T> {
  done: T[];
  failed: { item: T; cause: unknown }[];
}
/**
 * Runs `work` on each item in order. One item's failure doesn't stop the rest, unless `fatal` says
 * the rest would fail the same way (the writer stopped answering): then they aren't tried, and
 * count as failed with that cause.
 */
export async function runBatch<T>(
  items: readonly T[],
  work: (item: T) => Promise<void>,
  options: { fatal: (cause: unknown) => boolean; progress?: (settled: number) => void },
): Promise<BatchResult<T>> {
  const result: BatchResult<T> = { done: [], failed: [] };
  for (const [index, item] of items.entries()) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time: the writer serialises these writes anyway, and a dead writer stops the batch.
      await work(item);
      result.done.push(item);
    } catch (cause) {
      result.failed.push({ item, cause });
      if (options.fatal(cause)) {
        for (const rest of items.slice(index + 1)) result.failed.push({ item: rest, cause });
        break;
      }
    }
    options.progress?.(index + 1);
  }
  return result;
}
