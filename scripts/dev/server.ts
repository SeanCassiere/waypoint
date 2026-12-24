// The process `pnpm dev` keeps running (main.ts): a writer whose cloud is a directory, and the
// public reader over it. Everything is configured here, never from the environment.
// Usage: server.ts <data-dir> <port> <reader-port>
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

import { BlobStore } from "../../apps/writer/src/blob-store.ts";
import type { SyncClient } from "../../apps/writer/src/db.ts";
import { startWriter, type RunningWriter } from "../../apps/writer/src/serve.ts";
import { parseShareTokenKey } from "../../packages/core/src/index.ts";
import { bucketDirectory, readState, writerDirectory, writeState } from "./data.ts";
import { FileBucket } from "./file-bucket.ts";
import { startReader, type RunningReader } from "./reader.ts";
import { sampleLink, seed } from "./seed.ts";

const stopping = new AbortController();
const stop = (): void => stopping.abort();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop);
// Also when main.ts is killed outright, so no server is left behind holding the ports.
process.on("disconnect", stop);

const [root = "", portText = "", readerPortText = ""] = process.argv.slice(2);
const port = Number(portText);
const readerPort = Number(readerPortText);
const origin = `http://127.0.0.1:${port}`;
const readerOrigin = `http://127.0.0.1:${readerPort}`;
const MAX_BLOB_BYTES = 50 * 1024 * 1024;

/** The reader reads the writer's own DB, so a push has nowhere to go and is done at once. */
const syncClient: SyncClient = {
  lastPullAt: Date.now(),
  verified: true,
  pull() {
    this.lastPullAt = Date.now();
    return Promise.resolve(false);
  },
  push: () => Promise.resolve(),
  checkpoint: () => Promise.resolve(),
};

async function listens(what: string, flag: string, at: number, listening: Promise<unknown>) {
  try {
    await listening;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EADDRINUSE")
      throw new Error(
        `Port ${at} is taken, so the ${what} can't start. Stop what's using it (another pnpm dev?) or choose another with ${flag} <n>.`,
        { cause: error },
      );
    throw error;
  }
}

/** Adds the sample content to a new directory; returns a share URL that opens, if there is one. */
async function sample(seeded: boolean): Promise<string | undefined> {
  if (!seeded) {
    await seed(origin);
    await writeState(root, { ...(await readState(root)), seeded: true });
  }
  const url = await sampleLink(origin);
  if (!url) return undefined;
  // A new link opens once its collection has committed.
  for (let tries = 0; tries < 100 && !stopping.signal.aborted; tries++) {
    if ((await fetch(url)).ok) return url;
    await delay(100);
  }
  if (stopping.signal.aborted) return undefined;
  throw new Error(`${url} doesn't open in the reader`);
}

let writer: RunningWriter | undefined;
let reader: RunningReader | undefined;
let code = 0;
try {
  const state = await readState(root);
  writer = await startWriter(
    {
      environment: "dev",
      dataDir: writerDirectory(root),
      baseUrl: origin,
      publicBaseUrl: readerOrigin,
      shareTokenKey: parseShareTokenKey(state.shareTokenKey),
      host: "127.0.0.1",
      port,
      queueGiveUpHours: 72,
      maxBlobBytes: MAX_BLOB_BYTES,
      sync: false,
    },
    { cloud: { bucket: new FileBucket(bucketDirectory(root)), syncClient } },
  );
  await listens("writer", "--port", port, writer.listening);
  reader = startReader({
    waypoint: writer.waypoint,
    blobs: new BlobStore(writerDirectory(root), MAX_BLOB_BYTES),
    rawCapKey: state.rawCapKey,
    port: readerPort,
  });
  await listens("reader", "--reader-port", readerPort, reader.listening);
  const url = await sample(state.seeded).catch((error: unknown) => {
    // The servers are still worth having: this may be the bug being worked on.
    console.error("The sample content failed:", error);
    return "unavailable, see the error above";
  });
  if (!stopping.signal.aborted) {
    console.log(
      `\n  Writer      ${origin}\n  Reader      ${readerOrigin}\n  Share link  ${url ?? "none: share a collection from the writer"}\n`,
    );
    process.send?.("ready");
    await once(stopping.signal, "abort");
  }
} catch (error) {
  if (!stopping.signal.aborted) {
    console.error(error instanceof Error ? error.message : String(error));
    code = 1;
  }
}
try {
  await reader?.stop();
  await writer?.stop();
} catch (error) {
  console.error(error);
  code = 1;
}
process.exit(code);
