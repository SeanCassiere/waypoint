// The process `pnpm dev` keeps running (main.ts): a writer whose cloud is a directory, and the
// public reader over it. Everything is configured here, never from the environment.
// Usage: server.ts <data-dir> <port> <reader-port>
import { once } from "node:events";

import { BlobStore } from "../../apps/writer/src/blob-store.ts";
import type { SyncClient } from "../../apps/writer/src/db.ts";
import { startWriter, type RunningWriter } from "../../apps/writer/src/serve.ts";
import { parseShareTokenKey } from "../../packages/core/src/index.ts";
import { bucketDirectory, readState, writerDirectory } from "./data.ts";
import { FileBucket } from "./file-bucket.ts";
import { portTaken } from "./ports.ts";
import { startReader, type RunningReader } from "./reader.ts";
import { openSample } from "./seed.ts";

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
      throw portTaken(what, flag, at, error);
    throw error;
  }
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
  await listens("writer", "port", port, writer.listening);
  reader = startReader({
    waypoint: writer.waypoint,
    blobs: new BlobStore(writerDirectory(root), MAX_BLOB_BYTES),
    rawCapKey: state.rawCapKey,
    port: readerPort,
  });
  await listens("reader", "reader-port", readerPort, reader.listening);
  const url = await openSample(root, origin, { signal: stopping.signal }).catch(
    (error: unknown) => {
      // The servers are still worth having: this may be the bug being worked on.
      console.error("The sample content failed:", error);
      return "unavailable, see the error above";
    },
  );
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
