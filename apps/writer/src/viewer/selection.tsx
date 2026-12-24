/** @jsxImportSource hono/jsx */
import type { JSX } from "hono/jsx/jsx-runtime";

/** What a selection can do; client/bulk.ts registers "bulk-<action>" for each. */
export type BulkAction = "trash" | "restore" | "purge" | "revoke";

/**
 * Selection mode's controls, beside a list page's heading (D94): Select (Done while selecting) and,
 * only while selecting, Select all. "All" is the rows on this page, never a whole paged list, so
 * everything acted on has been on screen. client/bulk.ts adds the checkboxes.
 */
export function SelectControls(props: { count: number }): JSX.Element | null {
  const { count } = props;
  if (!count) return null;
  return (
    <div class="selacts">
      <button
        type="button"
        class="btn ghost"
        data-action="select-all"
        aria-label={`Select all ${count} on this page`}
        hidden
      >
        <span class="hide-sm">
          Select all <span data-select-count>{count}</span>
        </span>
        <span class="show-sm" aria-hidden="true">
          <span>
            All <span data-select-count>{count}</span>
          </span>
        </span>
      </button>
      <button type="button" class="btn" data-action="select-mode">
        Select
      </button>
      <span class="sr" role="status" data-select-status />
    </div>
  );
}

/** One action's button. Revoke… is quiet red text wherever it shows, never a button (VS-05c). */
function BulkButton(props: { action: BulkAction }): JSX.Element {
  switch (props.action) {
    case "trash":
      return (
        <button type="button" class="btn danger" data-action="bulk-trash">
          Move to Trash…
        </button>
      );
    case "restore":
      return (
        <button type="button" class="btn" data-action="bulk-restore">
          Restore…
        </button>
      );
    case "purge":
      return (
        <button type="button" class="btn danger" data-action="bulk-purge">
          Purge…
        </button>
      );
    case "revoke":
      return (
        <button type="button" class="txtbtn danger" data-action="bulk-revoke">
          Revoke…
        </button>
      );
  }
}

/**
 * The bar that floats over the list while something is selected: the count, Clear and the page's
 * actions. Last in <main>. Hidden outside selection mode; in it, inert (and invisible, but keeping
 * its place, so the page doesn't jump) until the first row is selected.
 */
export function SelectionBar(props: { count: number; actions: readonly BulkAction[] }) {
  if (!props.count) return null;
  return (
    <div class="selbar" role="region" aria-label="Selection" data-selbar hidden inert>
      <span class="cnt" data-selbar-count />
      <button type="button" class="txtbtn" data-action="select-clear">
        Clear
      </button>
      <span class="grow" />
      <span class="do">
        {props.actions.map((action) => (
          <BulkButton action={action} />
        ))}
      </span>
    </div>
  );
}
