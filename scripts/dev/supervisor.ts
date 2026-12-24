// Keeps a server process running and restarts it when its source changes.
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { watch } from "node:fs";
import { basename } from "node:path";

const SOURCE_FILE = /^[^.].*\.(?:tsx?|css|json)$/;
/** Editors save in several steps, and a branch switch changes many files. */
const SETTLE_MS = 100;
/** How long a server may take to stop before it's killed. Its databases survive that. */
const STOP_LIMIT_MS = 10_000;

/** Calls `changed` once per burst of source changes under these directories. */
export function watchSources(directories: string[], changed: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watchers = directories.map((directory) =>
    watch(directory, { recursive: true }, (_event, name) => {
      if (name !== null && !SOURCE_FILE.test(basename(name))) return;
      clearTimeout(timer);
      timer = setTimeout(changed, SETTLE_MS);
    }).on("error", (error) =>
      console.error(`Can't watch ${directory}, so restart pnpm dev by hand: ${String(error)}`),
    ),
  );
  return () => {
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  };
}

/**
 * Runs the server `start` spawns until `signal` aborts, one process at a time: a restart waits for
 * the old one to exit, which frees its ports and data directory. The server sends an IPC message
 * once it's ready. If the first one exits before that, so does this, with its exit code, since
 * waiting wouldn't free a taken port. Later, a server that exits (say a syntax error halfway
 * through an edit) is started again at the next change.
 */
export async function supervise(
  start: () => ChildProcess,
  sources: string[],
  signal: AbortSignal,
): Promise<number> {
  let changed: (() => void) | undefined;
  const unwatch = watchSources(sources, () => changed?.());
  const aborted = signal.aborted ? Promise.resolve() : once(signal, "abort");
  let wasReady = false;
  let code = 0;
  try {
    while (!signal.aborted) {
      const change = new Promise<void>((resolve) => {
        changed = resolve;
      });
      const child = start();
      let running = true;
      const exited = new Promise<void>((resolve) => {
        const ended = (exitCode: number | null): void => {
          running = false;
          code = exitCode ?? 1;
          resolve();
        };
        child.once("exit", ended);
        child.once("error", (error) => {
          console.error(String(error));
          ended(1);
        });
      });
      child.once("message", () => {
        wasReady = true;
      });
      await Promise.race([exited, change, aborted]);
      if (running) {
        if (!signal.aborted) console.log("Source changed. Restarting…");
        const limit = setTimeout(() => child.kill("SIGKILL"), STOP_LIMIT_MS);
        child.kill("SIGTERM");
        await exited;
        clearTimeout(limit);
      } else if (!signal.aborted) {
        if (!wasReady) return code || 1;
        console.error("The server stopped. It starts again at the next source change.");
        await Promise.race([change, aborted]);
      }
    }
    return code;
  } finally {
    unwatch();
  }
}
