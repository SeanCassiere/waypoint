// Keeps a server process running and restarts it when its source changes.
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { statSync, watch } from "node:fs";
import { basename, dirname } from "node:path";

const SOURCE_FILE = /^[^.].*\.(?:tsx?|css|json)$/;
/** Editors save in several steps, and a branch switch changes many files. */
const SETTLE_MS = 100;
/** How long a server may take to stop before it's killed. Its databases survive that. */
const STOP_LIMIT_MS = 10_000;

/** Calls `changed` once per burst of source changes in these files and under these directories. */
export function watchSources(sources: string[], changed: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watchers = sources.map((source) => {
    // A file through its directory: saving often replaces the file, which would end its own watch.
    const file = statSync(source).isFile() ? basename(source) : undefined;
    return watch(file ? dirname(source) : source, { recursive: !file }, (_event, name) => {
      if (file ? name !== file : name !== null && !SOURCE_FILE.test(basename(name))) return;
      clearTimeout(timer);
      timer = setTimeout(changed, SETTLE_MS);
    }).on("error", (error) =>
      console.error(`Can't watch ${source}, so restart pnpm dev by hand: ${String(error)}`),
    );
  });
  return () => {
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  };
}

export interface Supervised {
  start: () => ChildProcess;
  /** Builds what the next server reads when it starts; returns whether that worked. */
  build: () => Promise<boolean>;
  sources: string[];
  signal: AbortSignal;
}

/**
 * Runs the server `start` spawns until `signal` aborts, one process at a time: a restart waits for
 * the old one to exit, which frees its ports and data directory. The server sends an IPC message
 * once it's ready. If the first one exits before that, so does this, with its exit code, since
 * waiting wouldn't free a taken port. Later, a server that exits (say a syntax error halfway
 * through an edit) is started again at the next change.
 *
 * A change runs `build` while the old server is still up. If that fails, the old one stays up, with
 * what it read when it started, until a later change builds.
 */
export async function supervise({ start, build, sources, signal }: Supervised): Promise<number> {
  let changed: (() => void) | undefined;
  const nextChange = (): Promise<void> =>
    new Promise((resolve) => {
      changed = resolve;
    });
  const unwatch = watchSources(sources, () => changed?.());
  const aborted = signal.aborted ? Promise.resolve() : once(signal, "abort");
  let wasReady = false;
  let code = 0;
  try {
    // Kept across restarts: a change while building or stopping may be too late for that build.
    let change = nextChange();
    while (!signal.aborted) {
      const child = start();
      let running = true;
      let stopping = false;
      const exited = new Promise<void>((resolve) => {
        const ended = (exitCode: number | null): void => {
          running = false;
          code = exitCode ?? 1;
          if (wasReady && !stopping && !signal.aborted)
            console.error("The server stopped. It starts again at the next source change.");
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
      if (!running && !wasReady && !signal.aborted) return code || 1;
      for (;;) {
        await Promise.race([change, aborted]);
        change = nextChange();
        if (signal.aborted || (await build())) break;
        if (!signal.aborted)
          console.error("The build failed, so the server isn't restarted until a change fixes it.");
      }
      if (running) {
        if (!signal.aborted) console.log("Source changed. Restarting…");
        stopping = true;
        const limit = setTimeout(() => child.kill("SIGKILL"), STOP_LIMIT_MS);
        child.kill("SIGTERM");
        await exited;
        clearTimeout(limit);
      }
    }
    return code;
  } finally {
    unwatch();
  }
}
