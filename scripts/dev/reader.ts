import { once } from "node:events";
import { readFile } from "node:fs/promises";

import { serve } from "@hono/node-server";

import { createReaderApp, type ReaderEnv } from "../../apps/reader/src/app.ts";
import type { BlobStore } from "../../apps/writer/src/blob-store.ts";
import type { Db } from "../../apps/writer/src/db.ts";

export interface RunningReader {
  /** Settles once it accepts connections, or can't (a taken port). */
  readonly listening: Promise<unknown>;
  /** Finishes the requests in flight, which read the writer's open DB. */
  readonly stop: () => Promise<void>;
}

/**
 * The public reader over a writer running in this process: the app the Worker serves, with the
 * writer's open DB and local files where the Worker has Turso and the bucket. The writer keeps a
 * local copy of every file a revision still uses.
 */
export function startReader(options: {
  waypoint: Db;
  blobs: BlobStore;
  rawCapKey: string;
  port: number;
}): RunningReader {
  const { waypoint, blobs, rawCapKey, port } = options;
  const app = createReaderApp({
    db: () => ({ all: (sql, args) => waypoint.all(sql, args) }),
    blob: () => ({
      probe: () => Promise.resolve(new Response("ok")),
      fetch: async (hash) =>
        (await blobs.has(hash))
          ? new Response(await readFile(blobs.path(hash)))
          : new Response(null, { status: 404 }),
    }),
  });
  // Only RAW_CAP_KEY is read: the DB and the bucket above need no credentials.
  const env: ReaderEnv = {
    TURSO_DATABASE_URL: "",
    TURSO_READONLY_TOKEN: "",
    R2_READER_ACCESS_KEY_ID: "",
    R2_READER_SECRET_ACCESS_KEY: "",
    R2_BUCKET: "",
    RAW_CAP_KEY: rawCapKey,
  };
  const active = new Set<Promise<Response>>();
  const server = serve({
    fetch: async (request) => {
      const response = Promise.resolve(app.fetch(request, env));
      active.add(response);
      try {
        return await response;
      } finally {
        active.delete(response);
      }
    },
    hostname: "127.0.0.1",
    port,
  });
  return {
    listening: once(server, "listening"),
    stop: async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      await Promise.allSettled(active);
      if ("closeAllConnections" in server) server.closeAllConnections();
      await closed;
    },
  };
}
