import { icon } from "@waypoint/ui";

import { plural } from "../viewer/format.ts";
import { lockRevoked, parseLinks, registerAction } from "./actions.ts";
import { ApiError, api, field } from "./api.ts";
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
  type BatchResult,
  type BulkDone,
  type BulkFailures,
  type BulkKind,
} from "./bulk-rules.ts";
import { confirmDialog, type ConfirmOptions } from "./dialogs.ts";
import { $, $$, el } from "./dom.ts";
import { offCommand, onCommand } from "./keys.ts";
import { flash, toast } from "./toast.ts";
import { restoreRequests, type RestoreChoice } from "./trash-rules.ts";

// Selection mode on Recent, search, Trash and Public links (D94). The server renders the controls,
// the bar and data-select="<id>" on every row that can be acted on; this adds the checkboxes while
// selecting, and runs each action as one request per row, so rows fail one by one.

const FAILURES_KEY = "wp:bulk";
const selected = new Set<string>();
let selecting = false;
/** The row a Shift+click selects from. */
let anchor: string | null = null;

const page = () => location.pathname + location.search;
/** A row revoked on its own (client/share.ts) stays listed, dead. */
const rows = (): HTMLElement[] => $$("[data-select]:not(.dead)");
const idOf = (row: HTMLElement): string => row.dataset.select ?? "";
const nameOf = (row: HTMLElement): string =>
  $(".tt, [data-link-label]", row)?.textContent?.trim() ?? "";
const chosen = (): HTMLElement[] => rows().filter((row) => selected.has(idOf(row)));

// Checkboxes ---------------------------------------------------------------------------------------

function pick(label: string, attrs: Record<string, string> = {}): HTMLElement {
  return el(
    "span",
    { class: "pick", attrs },
    el("input", { attrs: { type: "checkbox", "aria-label": label } }),
  );
}
const boxOf = (host: HTMLElement): HTMLInputElement | null =>
  $(":scope > .pick input", HTMLInputElement, host);

/** The day (Recent, search) or the collection (Public links) whose header selects its rows. */
interface Group {
  host: HTMLElement;
  name: string;
  rows: HTMLElement[];
}
function groups(): Group[] {
  return $$("[data-groups] > section, .lgrp").flatMap((section) => {
    const own = rows().filter((row) => section.contains(row));
    const host = section.matches(".lgrp") ? $(".lgh", section) : section;
    const name = $(".dlab, h2", section)?.textContent?.trim() ?? "";
    return host && own.length ? [{ host, name, rows: own }] : [];
  });
}

/** Rows' links stop being links while selecting: a click anywhere on a row selects it. */
function setLinks(row: HTMLElement, on: boolean): void {
  for (const link of $$("a", HTMLAnchorElement, row)) {
    const href = link.getAttribute(on ? "data-href" : "href");
    if (href === null) continue;
    link.setAttribute(on ? "href" : "data-href", href);
    link.removeAttribute(on ? "data-href" : "href");
  }
}

function clearErrors(): void {
  for (const line of $$(".rowerr")) line.remove();
  for (const row of rows()) boxOf(row)?.removeAttribute("aria-describedby");
}

// State --------------------------------------------------------------------------------------------

/** Brings the checkboxes, Select all and the bar in step with `selected`. */
function sync(): void {
  const all = rows();
  for (const row of all) {
    const on = selected.has(idOf(row));
    row.classList.toggle("sel", selecting && on);
    const box = boxOf(row);
    if (box) box.checked = on;
  }
  if (selecting)
    for (const group of groups()) {
      const box = boxOf(group.host);
      if (!box) continue;
      const count = group.rows.filter((row) => selected.has(idOf(row))).length;
      box.checked = count === group.rows.length;
      box.indeterminate = count > 0 && count < group.rows.length;
    }
  const everything = $('[data-action="select-all"]', HTMLButtonElement);
  if (everything) {
    everything.hidden = !selecting;
    everything.disabled = selected.size === all.length;
    everything.setAttribute("aria-label", `Select all ${all.length} on this page`);
    for (const count of $$("[data-select-count]", everything))
      count.textContent = String(all.length);
  }
  const bar = $("[data-selbar]");
  if (bar) {
    bar.hidden = !selecting;
    bar.inert = selected.size === 0;
    const count = $("[data-selbar-count]", bar);
    if (count && selected.size) count.textContent = `${selected.size} selected`;
  }
  const status = $("[data-select-status]");
  const words = selecting ? (selected.size ? `${selected.size} selected` : "None selected") : "";
  if (status && status.textContent !== words) status.textContent = words;
}

function enter(): void {
  if (selecting) return;
  selecting = true;
  document.body.classList.add("selecting");
  for (const row of rows()) {
    row.prepend(pick(`Select ${nameOf(row) || "this row"}`));
    setLinks(row, false);
  }
  // Beside a day's heading, not in it: the checkbox's name mustn't become part of the heading's.
  for (const group of groups())
    group.host.prepend(pick(`Select all in ${group.name}`, { "data-pick-group": "" }));
  const toggle = $('[data-action="select-mode"]');
  if (toggle) toggle.textContent = "Done";
  // Only while selecting: otherwise Esc keeps whatever the browser does with it.
  onCommand("escape", () => leave(true));
  sync();
}
function leave(focus = false): void {
  if (!selecting) return;
  selecting = false;
  selected.clear();
  anchor = null;
  offCommand("escape");
  clearErrors();
  for (const node of $$(".pick")) node.remove();
  for (const row of rows()) setLinks(row, true);
  document.body.classList.remove("selecting");
  const toggle = $('[data-action="select-mode"]');
  if (toggle) toggle.textContent = "Select";
  sync();
  if (focus) toggle?.focus({ preventScroll: true });
}

function toggleRow(row: HTMLElement, range: boolean): void {
  const ids = rows().map(idOf);
  const id = idOf(row);
  const from = anchor === null ? -1 : ids.indexOf(anchor);
  const to = ids.indexOf(id);
  if (range && from >= 0)
    for (const each of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) selected.add(each);
  else if (!selected.delete(id)) selected.add(id);
  anchor = id;
  sync();
}
function toggleGroup(host: HTMLElement): void {
  const ids = (groups().find((group) => group.host === host)?.rows ?? []).map(idOf);
  const all = ids.every((id) => selected.has(id));
  for (const id of ids)
    if (all) selected.delete(id);
    else selected.add(id);
  sync();
}
function onClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!selecting || !target) return;
  // The checkbox's own click has already flipped it; sync() sets the same state.
  const group = target.closest<HTMLElement>("[data-pick-group]")?.parentElement;
  if (group) {
    toggleGroup(group);
    return;
  }
  const row = target.closest<HTMLElement>("[data-select]:not(.dead)");
  if (row) toggleRow(row, event.shiftKey);
}

// Actions ------------------------------------------------------------------------------------------

/** The names of what an action applies to, each with a note, in a box that scrolls when long. */
function names(items: readonly { name: string; note: string }[]): HTMLElement {
  return el(
    "ul",
    // tabindex: a scrolling region must be reachable from the keyboard.
    { class: "names", attrs: { role: "list", tabindex: "0", "aria-label": "Selected" } },
    ...items.map((item) =>
      el(
        "li",
        {},
        el("b", { text: item.name }),
        ...(item.note ? [" ", el("span", { text: item.note })] : []),
      ),
    ),
  );
}
const paragraph = (text: string): HTMLElement => el("p", { text });
const body = (...children: Node[]): DocumentFragment => {
  const node = document.createDocumentFragment();
  node.append(...children);
  return node;
};

/** A selected row, read once: the page can change under a dialog. */
interface Item {
  id: string;
  row: HTMLElement;
  name: string;
  /** Live links (Recent, search) or paused ones (Trash). */
  links: number;
}
/** Trash's Purge… button carries the row's counts and paused links (viewer/pages/trash.tsx). */
const trashData = (row: HTMLElement) => $('[data-action="purge"]', row);
function itemOf(row: HTMLElement): Item {
  const data = trashData(row);
  return {
    id: idOf(row),
    row,
    name: nameOf(row),
    links: data ? parseLinks(data).length : Number(row.dataset.liveLinks ?? "0"),
  };
}

interface Plan {
  /** The dialog, without its title, OK label and run. */
  dialog: Pick<ConfirmOptions, "body" | "choice" | "typed"> & { band?: string };
  work: (item: Item, choice: RestoreChoice | null) => Promise<void>;
}

function trashPlan(items: readonly Item[], links: number): Plan {
  const one = items.length === 1;
  const paused = links
    ? ` ${plural(links, "public link")} ${links === 1 ? "stops" : "stop"} working until then.`
    : "";
  return {
    dialog: {
      body: body(
        paragraph(
          `${one ? "It's" : "They're"} hidden everywhere until you restore ${one ? "it" : "them"} from Trash.${paused}`,
        ),
        names(
          items.map((item) => ({
            name: item.name,
            note: item.links ? plural(item.links, "public link") : "",
          })),
        ),
      ),
    },
    async work({ id }) {
      await api(`/api/collections/${encodeURIComponent(id)}`, "DELETE");
    },
  };
}

/** One choice covers every paused link in the selection (D44 asks; nothing is chosen for you). */
function restorePlan(items: readonly Item[], links: number, revoked: Set<string>): Plan {
  const one = links === 1;
  const intro = paragraph(
    links
      ? `${one ? "1 public link is" : `${links} public links are`} paused while in Trash. ${items.length > 1 ? "Your choice applies to the whole selection." : ""}`.trim()
      : "None of them has a paused public link.",
  );
  if (!links && items.length === 1) intro.textContent = "It has no paused public links.";
  return {
    dialog: {
      body: body(
        intro,
        names(
          items.map((item) => ({
            name: item.name,
            note: item.links ? plural(item.links, "paused link") : "",
          })),
        ),
      ),
      choice: links
        ? {
            label: one ? "What happens to the link" : "What happens to the links",
            prompt: one ? "Choose what happens to the link" : "Choose what happens to the links",
            options: [
              {
                value: "revoke",
                title: one ? "Revoke the link" : "Revoke the links",
                detail: "Final. You can create new links later.",
              },
              {
                value: "keep",
                title: one ? "Turn the link back on" : "Turn the links back on",
                detail: body(
                  document.createTextNode(one ? "It works again " : "They work again "),
                  el("span", { class: "pub", text: "on the open internet within seconds" }),
                  document.createTextNode("."),
                ),
              },
            ],
          }
        : undefined,
    },
    async work(item, choice) {
      const left = revoked.has(item.id) ? 0 : item.links;
      const requests = restoreRequests(item.id, left, left ? choice : null);
      if (!requests) throw new Error("Choose what happens to the links");
      // In order: revoke-all, then undelete. A failed undelete leaves the links revoked.
      for (const request of requests) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each request waits for the last.
        await api(request.url, request.method);
        if (request.url.endsWith("/share-links/revoke-all")) {
          revoked.add(item.id);
          // From here "Turn back on" would no longer be true of the whole selection.
          lockRevoked(intro);
        }
      }
    },
  };
}

function purgePlan(items: readonly Item[], links: number, erased: Set<string>): Plan {
  const count = items.length;
  return {
    dialog: {
      band: "This erases every revision and file from this writer, the cloud database, and the bucket. It can't be undone.",
      body: body(
        names(
          items.map((item) => {
            const data = trashData(item.row)?.dataset;
            const revisions = plural(Number(data?.revisions ?? 0), "revision");
            return {
              name: item.name,
              note: item.links ? `${revisions}, ${plural(item.links, "public link")}` : revisions,
            };
          }),
        ),
        ...(links
          ? [
              paragraph(
                `${plural(links, "public link")} ${links === 1 ? "is" : "are"} revoked the moment you confirm.`,
              ),
            ]
          : []),
      ),
      typed: {
        expect: (value) => (purgePhraseMatches(value, count) ? "phrase" : null),
        label: `To confirm, type “${purgePhrase(count)}”`,
        hint: "Case and extra spaces don't matter.",
        mismatch: "Doesn't match yet.",
        matched: () => "Matches",
      },
    },
    async work({ id }) {
      const result = await api(`/api/collections/${encodeURIComponent(id)}/purge`, "POST", {
        confirm: id,
      });
      if (field(result, "purged") === true) erased.add(id);
    },
  };
}

function revokePlan(items: readonly Item[]): Plan {
  return {
    dialog: {
      body: body(
        paragraph(
          `Everyone using ${items.length === 1 ? "it" : "them"} loses access within seconds. You can't undo this.`,
        ),
        names(
          items.map((item) => ({
            name: item.name,
            note: $("h2", item.row.closest(".lgrp") ?? undefined)?.textContent?.trim() ?? "",
          })),
        ),
      ),
    },
    async work({ id }) {
      await api(`/api/share-links/${encodeURIComponent(id)}/revoke`, "POST");
    },
  };
}

const noAnswer = (cause: unknown): boolean => cause instanceof ApiError && cause.code === "network";

async function act(kind: BulkKind): Promise<void> {
  const items = chosen().map(itemOf);
  if (!items.length) return;
  const links = items.reduce((sum, item) => sum + item.links, 0);
  const revoked = new Set<string>();
  const erased = new Set<string>();
  const plan =
    kind === "trash"
      ? trashPlan(items, links)
      : kind === "restore"
        ? restorePlan(items, links, revoked)
        : kind === "purge"
          ? purgePlan(items, links, erased)
          : revokePlan(items);
  const { band, ...dialog } = plan.dialog;
  const title = bulkTitle(kind, items.length);
  const outcome: { result: BatchResult<Item> | null } = { result: null };
  await confirmDialog({
    ...dialog,
    title: band ? "" : title,
    ...(band ? { band: { title, body: band } } : {}),
    ok: bulkOk(kind, items.length),
    okClass: kind === "restore" ? "primary" : "danger-solid",
    run: async (value) => {
      const choice = value === "revoke" || value === "keep" ? value : null;
      const note = $("#confirm [data-confirm-note]");
      const result = await runBatch(items, (item) => plan.work(item, choice), {
        fatal: noAnswer,
        progress: (settled) => {
          if (note && items.length > 1) note.textContent = `${settled} of ${items.length}`;
        },
      });
      // Nothing worked: say why in the dialog, which stays open to try again.
      if (!result.done.length) {
        if (note) note.textContent = "";
        throw result.failed[0]?.cause;
      }
      outcome.result = result;
    },
  });
  if (!outcome.result) {
    // A link was revoked but nothing was restored: show the rows as they are now.
    if (revoked.size) location.reload();
    return;
  }
  finish(kind, outcome.result, revoked, erased);
}

function finish(
  kind: BulkKind,
  { done, failed }: BatchResult<Item>,
  revoked: ReadonlySet<string>,
  erased: ReadonlySet<string>,
): void {
  const summary: BulkDone = {
    kind,
    count: done.length,
    links: done.reduce((sum, item) => sum + item.links, 0),
    revoked: done.some((item) => revoked.has(item.id)),
    erased: done.every((item) => erased.has(item.id)),
  };
  if (!failed.length) {
    flash(bulkDoneText(summary));
    location.reload();
    return;
  }
  const failures: BulkFailures = {
    text: bulkFailedText(summary, failed.length),
    failed: failed.map(({ item, cause }) => ({
      id: item.id,
      message: cause instanceof Error ? cause.message : "Request failed",
    })),
  };
  // The writer stopped answering, so reloading would lose the page: drop the finished rows here.
  if (failed.some(({ cause }) => noAnswer(cause))) {
    for (const { item } of failed)
      if (revoked.has(item.id))
        for (const button of $$("[data-links]", item.row)) button.dataset.links = "[]";
    for (const { row } of done) {
      const section = row.closest("section");
      row.remove();
      if (section && !section.querySelector("[data-select]")) section.remove();
    }
    showFailures(failures);
    return;
  }
  try {
    sessionStorage.setItem(FAILURES_KEY, encodeFailures(page(), failures));
  } catch {
    // Storage blocked: the reloaded page still shows what's left, without the messages.
  }
  location.reload();
}

/** Tells the page how tall the toasts are, so the list can scroll clear of them (55-select.css). */
function measureToasts(): void {
  const height = $("[data-toast]")?.offsetHeight ?? 0;
  document.body.style.setProperty("--toast-h", `${height}px`);
}
/** Scrolls the first failed row to where neither the toast nor the bar covers its reason. */
function reveal(): void {
  measureToasts();
  $(".rowerr")?.closest("[data-select]")?.scrollIntoView({ block: "nearest" });
}

/** The failed rows, selected again, each with its reason; and an error toast. */
function showFailures(failures: BulkFailures): void {
  enter();
  clearErrors();
  selected.clear();
  anchor = null;
  let shown = 0;
  for (const { id, message } of failures.failed) {
    const row = rows().find((each) => idOf(each) === id);
    if (!row) continue;
    shown++;
    selected.add(id);
    const line = el("p", { class: "rowerr", attrs: { id: `err-${id}` } }, message);
    line.insertAdjacentHTML("afterbegin", icon("alert", "sm"));
    row.append(line);
    boxOf(row)?.setAttribute("aria-describedby", line.id);
  }
  // Every failed row is gone from this page: there's nothing left to select.
  if (shown) sync();
  else leave();
  toast(failures.text, { kind: "error", detail: bulkFailedDetail(failures, shown) });
  reveal();
  // After a reload the browser puts the old scroll position back as the page finishes loading.
  if (document.readyState !== "complete")
    window.addEventListener("load", () => setTimeout(reveal, 0), { once: true });
}

export function bindBulk(): void {
  if (!$('[data-action="select-mode"]')) return;
  registerAction("select-mode", () => {
    if (selecting) leave();
    else enter();
  });
  registerAction("select-all", () => {
    for (const row of rows()) selected.add(idOf(row));
    sync();
    // Select all is disabled now, which would drop focus to <body>.
    $('[data-action="select-clear"]')?.focus({ preventScroll: true });
  });
  registerAction("select-clear", () => {
    selected.clear();
    anchor = null;
    sync();
    // The bar has just gone, with the focused button in it.
    $('[data-action="select-all"]')?.focus({ preventScroll: true });
  });
  registerAction(
    "bulk-trash",
    () => act("trash"),
    () => "move them to Trash",
  );
  registerAction(
    "bulk-restore",
    () => act("restore"),
    () => "restore them",
  );
  registerAction(
    "bulk-purge",
    () => act("purge"),
    () => "purge them",
  );
  registerAction(
    "bulk-revoke",
    () => act("revoke"),
    () => "revoke the links",
  );
  document.addEventListener("click", onClick);
  // Its height changes as toasts come and go, and as their text wraps.
  const toasts = $("[data-toast]");
  if (toasts) new ResizeObserver(measureToasts).observe(toasts);
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(FAILURES_KEY);
    sessionStorage.removeItem(FAILURES_KEY);
  } catch {
    return;
  }
  const failures = decodeFailures(raw, page());
  if (failures) showFailures(failures);
}
