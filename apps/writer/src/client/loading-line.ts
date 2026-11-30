import { $ } from "./dom.ts";

/** A11Y-08: the document loading line in the collection shell. */
export interface LoadingLine {
  /** A navigation of the frame started: busy now, "Opening <path>…" after 300 ms, busy dropped
   *  after 8 s. The line and the hidden frame last only until the new document arrives. */
  start(path: string): void;
  /** The frame fired load (or was already loaded): hide and empty the line, not busy. */
  done(): void;
}

const SHOW_AFTER_MS = 300;
const BUSY_FOR_MS = 8000;
/** How often a pending navigation checks whether its document has arrived. */
const ARRIVAL_POLL_MS = 50;
const text = (path: string) => `Opening ${path}…`;

/** The frame's current document, or null when it can't be read (cross-origin). */
function documentOf(frame: HTMLIFrameElement | null): Document | null {
  try {
    return frame?.contentDocument ?? null;
  } catch {
    return null;
  }
}

/** null when the page has no [data-docwrap] (image stage, download card, other pages). */
export function loadingLine(): LoadingLine | null {
  const wrap = $("[data-docwrap]");
  const line = wrap && $("[data-loading]", wrap);
  if (!wrap || !line) return null;
  const frame = $("[data-frame]", HTMLIFrameElement);
  const main = $("#main");
  let show: ReturnType<typeof setTimeout> | undefined;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  /** Whether a load has started before: until then the frame holds no stale document. */
  let started = false;
  const settle = () => {
    clearTimeout(show);
    clearInterval(poll);
    wrap.setAttribute("data-loaded", "");
    wrap.removeAttribute("data-opening");
    line.textContent = "";
  };
  /** The new document has arrived: it paints as it streams in (a large CSV or text file can take
   *  seconds to finish), so the line goes and the frame shows now; only busy waits for load. */
  const arrived = (from: Document | null) => {
    const doc = documentOf(frame);
    if (!doc || doc === from) return false;
    try {
      // The frame's initial empty document is not the one being opened.
      return frame?.contentWindow?.location.href !== "about:blank";
    } catch {
      return false;
    }
  };
  return {
    start(path) {
      clearTimeout(show);
      clearTimeout(fallback);
      clearInterval(poll);
      wrap.removeAttribute("data-loaded");
      main?.setAttribute("aria-busy", "true");
      fallback = setTimeout(() => main?.removeAttribute("aria-busy"), BUSY_FOR_MS);
      // The document the frame shows now is the stale one; any other is the one being opened.
      // On the first load the frame may already hold it, still streaming: that counts as arrived.
      const from = started ? documentOf(frame) : null;
      started = true;
      if (arrived(from)) {
        settle();
        return;
      }
      poll = setInterval(() => {
        if (arrived(from)) settle();
      }, ARRIVAL_POLL_MS);
      // A second switch while a slow load already shows its line: the frame stays hidden (the
      // stale document never comes back) and the line names the new file at once.
      if (wrap.hasAttribute("data-opening")) {
        line.textContent = text(path);
        return;
      }
      line.textContent = "";
      // One step, no motion: the line appears and the frame (still showing the previous
      // document until the new one commits) is hidden in the same task.
      show = setTimeout(() => {
        line.textContent = text(path);
        wrap.setAttribute("data-opening", "");
      }, SHOW_AFTER_MS);
    },
    done() {
      clearTimeout(fallback);
      settle();
      started = true;
      main?.removeAttribute("aria-busy");
    },
  };
}
