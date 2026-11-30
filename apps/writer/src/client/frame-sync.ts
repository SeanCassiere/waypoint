import { frameLocationHref } from "@waypoint/ui";

import { pathFromRaw, rawPath, shellPath } from "../viewer-paths.ts";
import { $, $$, el, shellRoot } from "./dom.ts";
import { loadingLine } from "./loading-line.ts";
import { refreshStatusLine } from "./status-line.ts";
import { revealRow } from "./tree.ts";

/** Shell-only parameters (panel tab, full history) survive the frame's own query string. */
const SHELL_PARAMS = ["panel", "history"];
export function withShellParams(search: string): string {
  const current = new URLSearchParams(location.search);
  const own = new URLSearchParams(search);
  // The frame's query string is kept verbatim (for example "?source"); only shell keys are added.
  const extra = SHELL_PARAMS.flatMap((key) => {
    const value = current.get(key);
    return value && !own.has(key) ? [`${key}=${encodeURIComponent(value)}`] : [];
  });
  if (!extra.length) return search;
  return `${search ? `${search}&` : "?"}${extra.join("&")}`;
}

/** Shows (or replaces) the "document left Waypoint" segment in the status line. */
function frameNotice(message: string | null, back?: { href: string; label: string }): void {
  const line = $("[data-status]");
  if (!line) return;
  const had = $("[data-frame-notice]", line);
  had?.remove();
  if (!message) {
    if (had) refreshStatusLine();
    return;
  }
  const segment = el("span", { class: "seg1", attrs: { "data-frame-notice": "" } }, message);
  if (back) segment.append(" ", el("a", { text: back.label, attrs: { href: back.href } }));
  line.prepend(segment);
  refreshStatusLine();
}

/** Refills a data file's caption bar (FileCaption) for the file now shown, from its tree row, or
 *  hides it for a document or a file that isn't in this revision. */
function syncCaption(path: string, row: HTMLAnchorElement | undefined): void {
  const cap = $("[data-filecap]");
  if (!cap) return;
  const size = row?.dataset.size;
  cap.hidden = !size;
  if (!size) return;
  const set = (selector: string, value: string) => {
    const node = $(selector, cap);
    if (node) node.textContent = value;
  };
  set("[data-cap-name]", path.split("/").at(-1) ?? path);
  set("[data-cap-size]", size);
  set("[data-cap-kind]", row.dataset.kind ?? "");
  $("[data-download-raw]", cap)?.setAttribute("title", path);
  const chip = $("[data-cap-chg]", cap);
  if (!chip) return;
  const mark = row.querySelector(".k")?.classList;
  const glyph = mark?.contains("a") ? "+" : mark?.contains("m") ? "~" : null;
  const changes = cap.dataset.changes;
  chip.hidden = !glyph || changes === undefined;
  if (chip.hidden) return;
  chip.className = `ichg ${glyph === "+" ? "a" : "m"}`;
  const n = cap.dataset.n ?? "?";
  set("[data-cap-chg-text]", glyph === "+" ? `+ Added in #${n}` : `~ Changed in #${n}`);
  $("a", chip)?.setAttribute("href", `${changes}${encodeURIComponent(path)}`);
}

/** A section fragment (`#open-questions`) the bar may keep (RX-09): anything else becomes "". */
const SECTION_HASH = /^#[\w.~%-]{1,256}$/;
const sectionHash = (hash: string): string => (SECTION_HASH.test(hash) ? hash : "");
/** Points the frame at a section of the document it has loaded, as a same-document navigation
 *  (no load, no request) that adds no history entry. */
function openSection(frame: HTMLIFrameElement, target: string): void {
  try {
    if (!frame.contentWindow) throw new Error("no window");
    frame.contentWindow.location.replace(target);
  } catch {
    frame.src = target;
  }
}

/** An absolute URL without its fragment. */
function withoutHash(href: string): string {
  const url = new URL(href, location.href);
  url.hash = "";
  return url.href;
}
/** Whether pointing the frame at `next` loads a new document: a change only in the fragment
 *  fires no `load`, so it must not start the loading line (A11Y-08; RX-09 relies on this).
 *  Only a target with a fragment can be fragment-only; any other assignment loads, even back
 *  to the document the frame still shows while a slow switch is pending (A -> B -> A). */
function loadsDocument(frame: HTMLIFrameElement, next: string): boolean {
  if (!new URL(next, location.href).hash) return true;
  let current: string;
  try {
    current = frame.contentWindow?.location.href ?? frame.src;
  } catch {
    return true;
  }
  return withoutHash(current) !== withoutHash(next);
}

export function bindFrameSync(): void {
  const root = shellRoot();
  const frame = $("[data-frame]", HTMLIFrameElement);
  if (!root || root.dataset.mode !== "document") return;
  const loading = loadingLine();
  if (frame) {
    // A frame that loaded before this ran fires no further load. A cross-origin one counts as
    // loaded: reading its location throws (read first, as its contentDocument is just null).
    let loaded: boolean;
    try {
      const href = frame.contentWindow?.location.href;
      loaded = frame.contentDocument?.readyState === "complete" && href !== "about:blank";
    } catch {
      loaded = true;
    }
    if (loaded) loading?.done();
    else loading?.start(root.dataset.path ?? frame.title);
  }
  const links = $$("#tp-files a[data-file]", HTMLAnchorElement);
  const collection = root.dataset.collection ?? "";
  const revision = root.dataset.revision ?? "";
  const pinned = root.dataset.pinned === "true";
  const head = root.dataset.head ?? "";
  let keyboardOpen = false;
  // RX-09: the section the page was opened at, handed to the frame on its first load.
  let initialHash = sectionHash(location.hash);
  function update(path: string, search: string, hash: string, fromFrame: boolean): void {
    root!.dataset.path = path;
    const matched = links.find((link) => link.dataset.file === path);
    for (const link of links)
      if (link === matched) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    // A link inside the document can open a file in a collapsed folder.
    revealRow(matched ?? null);
    frameNotice(matched ? null : "This file isn't in this revision.");
    syncCaption(path, matched);
    const raw = rawPath(revision, path) + search + hash;
    for (const link of $$("[data-open-raw],[data-download]", HTMLAnchorElement)) link.href = raw;
    // "Download runbook.md" saves the original bytes (RX-06), never the file's HTML rendition.
    for (const link of $$("[data-download-raw]", HTMLAnchorElement))
      link.href = rawPath(revision, path) + "?download";
    // The raw items name the current file (NAV-09): its basename, with the full path as title.
    for (const name of $$("[data-file-name]")) {
      name.textContent = path.split("/").at(-1) ?? path;
      name.closest("[data-open-raw],[data-download-raw]")?.setAttribute("title", path);
    }
    const latest = $("[data-copy-preview=latest]");
    if (latest) latest.textContent = `…${shellPath(collection, revision, path, false, head)}`;
    const pinnedPreview = $("[data-copy-preview=pinned]");
    if (pinnedPreview)
      pinnedPreview.textContent = `…${shellPath(collection, revision, path, true)}`;
    if (frame) {
      frame.title = path;
      if (!fromFrame && frame.contentWindow?.location.href !== new URL(raw, location.href).href) {
        if (loadsDocument(frame, raw)) loading?.start(path);
        frame.src = raw;
      }
    }
    history.replaceState(
      null,
      "",
      shellPath(collection, revision, path, pinned, head, withShellParams(search), hash),
    );
  }
  function fromUrl(href: string, fallbackHash = ""): boolean {
    const url = new URL(href, location.href);
    if (url.origin !== location.origin) return false;
    const path = pathFromRaw(url.pathname, revision);
    if (!path) return false;
    const matched = links.find((link) => link.dataset.file === path);
    if (matched?.dataset.embed === "false") {
      location.assign(matched.href);
      return true;
    }
    update(path, url.search, sectionHash(url.hash) || fallbackHash, true);
    return true;
  }
  frame?.addEventListener("load", () => {
    loading?.done();
    const hash = initialHash;
    initialHash = "";
    try {
      const href = frame.contentWindow?.location.href ?? frame.src;
      // The first load keeps the bar's section and scrolls the frame to it.
      const opening = hash && !new URL(href).hash ? hash : "";
      if (!fromUrl(href, opening)) throw new Error("left");
      if (opening) openSection(frame, href + opening);
      // Same-origin documents: Esc inside the document returns focus to the shell.
      frame.contentDocument?.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        const current = $("#tp-files a[aria-current]");
        revealRow(current);
        current?.focus();
      });
      if (keyboardOpen) frame.focus();
      keyboardOpen = false;
    } catch {
      const current = links.find((link) => link.getAttribute("aria-current") === "page");
      frameNotice("The document navigated away from Waypoint.", {
        href: current?.href ?? location.href,
        label: `Back to ${current?.dataset.file ?? "the document"}`,
      });
    }
  });
  // A frame that loaded before this ran fires no load (see above), so the bar is synced now: it
  // keeps a valid opening section (and the frame scrolls to it) and drops an invalid one.
  if (frame && frame.contentDocument?.readyState === "complete") {
    const href = frame.contentWindow?.location.href ?? "";
    const opening = initialHash && !new URL(href, location.href).hash ? initialHash : "";
    if (fromUrl(href, opening)) {
      if (opening) openSection(frame, href + opening);
      initialHash = "";
    }
  }
  // Renditions also report their location by postMessage (needed for the public reader's
  // sandboxed frames; redundant but harmless here). Only the frame's own window is trusted,
  // and only while it shows a same-origin document: a page the frame navigated to elsewhere
  // could post any path (D23).
  window.addEventListener("message", (event) => {
    if (!frame || event.source !== frame.contentWindow) return;
    if (!frameLocationHref(event.data)) return;
    // On the writer the frame is same-origin, so its live location (with the query string) is
    // authoritative. If it can't be read, the frame has left the origin; ignore the report.
    let live: string | undefined;
    try {
      live = frame.contentWindow?.location.href;
    } catch {
      return;
    }
    if (live && new URL(live).origin === location.origin) fromUrl(live);
  });
  window.addEventListener("popstate", () => {
    const prefix = shellPath(collection, revision, "", pinned);
    if (!location.pathname.startsWith(prefix)) return;
    try {
      const encoded = location.pathname.slice(prefix.length);
      const path = encoded ? encoded.split("/").map(decodeURIComponent).join("/") : head;
      initialHash = "";
      update(path, location.search, sectionHash(location.hash), false);
    } catch {
      frameNotice("Invalid file URL.");
    }
  });
  for (const link of links)
    link.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
      event.preventDefault();
      if (!frame || link.dataset.embed === "false") {
        location.assign(link.href);
        return;
      }
      keyboardOpen = event.detail === 0;
      // A switch before the first load supersedes the opening section (RX-09).
      initialHash = "";
      const path = link.dataset.file ?? "";
      const raw = rawPath(revision, path);
      if (loadsDocument(frame, raw)) loading?.start(path);
      frame.src = raw;
    });
}
