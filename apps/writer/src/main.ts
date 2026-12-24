import { BlobStore } from "./blob-store.ts";
import { openBucket } from "./bucket.ts";
import { loadConfig } from "./config.ts";
import type { Renderer } from "./ingest.ts";
import { writerRenderers } from "./renderer.ts";
import {
  formatRerenderSummary,
  parseRerenderArgs,
  RERENDER_USAGE,
  rerender,
  rerenderRendererName,
  type RerenderOptions,
} from "./rerender.ts";
import { restore } from "./restore.ts";
import { startWriter } from "./serve.ts";
import { openStore } from "./store.ts";
import { SyncLoop } from "./sync-loop.ts";

const command = process.argv[2] ?? "serve";
const restoreMode = process.argv[3];
if (command === "--help" || command === "help") {
  console.log(
    `Usage: waypoint-writer serve | restore --from-bucket | restore --merge | rerender …\nA fresh writer normally bootstraps from the cloud DB; restore rebuilds missing cloud data from the bucket.\n${RERENDER_USAGE}\nrerender queues current-version renditions for existing files of one renderer's types (markdown by default; text and csv too); run it with the server stopped.`,
  );
  process.exit(0);
}
let rerenderOptions: RerenderOptions | undefined;
let rerenderRenderer: Renderer | undefined;
if (command === "rerender") {
  try {
    const args = process.argv.slice(3);
    const names = writerRenderers.all.map((renderer) => renderer.rendererName);
    const name = rerenderRendererName(args, names);
    rerenderRenderer = writerRenderers.all.find((renderer) => renderer.rendererName === name);
    if (!rerenderRenderer) throw new Error(`Unknown renderer ${name}`);
    rerenderOptions = parseRerenderArgs(args, rerenderRenderer);
  } catch (error) {
    console.error(
      `${error instanceof Error ? error.message : "Invalid arguments"}\n${RERENDER_USAGE}`,
    );
    process.exit(2);
  }
} else if (
  command !== "serve" &&
  !(command === "restore" && (restoreMode === "--from-bucket" || restoreMode === "--merge"))
) {
  console.error(
    "Usage: waypoint-writer serve | restore --from-bucket | restore --merge | rerender …",
  );
  process.exit(2);
}
let release: (() => Promise<void>) | undefined;
try {
  const config = loadConfig();
  // Refused before the data directory is touched.
  if (command === "restore" && !config.sync)
    throw new Error(
      "restore needs cloud sync: with WAYPOINT_SYNC=off there is no cloud DB or bucket to restore from or into",
    );
  if (command === "serve") {
    const writer = await startWriter(config);
    let shuttingDown = false;
    const shutdown = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      const timeout = setTimeout(() => process.exit(1), 10_000);
      writer.stop().then(
        () => {
          clearTimeout(timeout);
          process.exit(0);
        },
        (error: unknown) => {
          console.error(error instanceof Error ? error.stack : "Shutdown failed");
          process.exit(1);
        },
      );
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    // A writer that can't listen is of no use: end now, without waiting for its loops.
    writer.listening.catch((error: unknown) => {
      // Stopped before it listened: the shutdown decides the exit code.
      if (shuttingDown) return;
      console.error(error instanceof Error ? error.stack : "Could not listen");
      process.exit(1);
    });
  } else {
    const store = await openStore(config);
    release = store.release;
    const { waypoint, queue, syncClient } = store;
    if (rerenderOptions && rerenderRenderer) {
      const blobs = new BlobStore(config.dataDir, config.maxBlobBytes);
      await blobs.sweepTemps();
      const bucket = config.sync ? openBucket(config) : undefined;
      console.log(
        formatRerenderSummary(
          await rerender(waypoint, queue, blobs, rerenderRenderer, rerenderOptions, bucket),
        ),
      );
    } else {
      const summary = await restore(
        waypoint,
        openBucket(config),
        new SyncLoop(queue, syncClient, Date.now, waypoint, { pushMs: 300_000 }),
        restoreMode === "--merge" ? "merge" : "from-bucket",
      );
      console.log(JSON.stringify(summary));
    }
    await waypoint.close();
    await queue.close();
    await release();
    process.exit(0);
  }
} catch (error) {
  await release?.();
  console.error(error instanceof Error ? error.message : "Startup failed");
  process.exitCode = 1;
}
