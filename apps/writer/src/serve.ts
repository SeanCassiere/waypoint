import { once } from "node:events";
import type { AddressInfo } from "node:net";

import { serve } from "@hono/node-server";
import { createRenderers, CSV_LIMITS, TEXT_LIMITS } from "@waypoint/render";

import { RerenderBackfill } from "./backfill.ts";
import { BlobStore } from "./blob-store.ts";
import { openBucket, type Bucket } from "./bucket.ts";
import { WriterCommitter } from "./committer.ts";
import type { Config } from "./config.ts";
import { LocalSyncClient, type Db, type SyncClient } from "./db.ts";
import { createApp } from "./http.ts";
import { IngestService } from "./ingest.ts";
import { ReadModel } from "./read-model.ts";
import { adaptRenderer, writerRenderers } from "./renderer.ts";
import { openStore, type WriterStore } from "./store.ts";
import { SyncLoop } from "./sync-loop.ts";

export interface WriterDeps {
  /**
   * Stands in for the cloud on a data directory opened with sync off: the committer and the sync
   * loop run against this pair exactly as they do against the real bucket and cloud DB, so
   * revisions commit, links become active and /status reports sync as on. The two come together
   * because neither works alone: commits need the bucket, and links need the client's pushes.
   * A `LocalSyncClient` is refused: it's how the viewer recognizes sync off.
   * Nothing checks the client's environment, so it sets `verified` itself (/status shows it).
   */
  cloud?: { bucket: Bucket; syncClient: SyncClient };
}

export interface RunningWriter {
  /**
   * The open waypoint DB, for reading in the same process. `stop()` closes it, so whatever reads
   * from it has to finish first.
   */
  readonly waypoint: Db;
  /**
   * Resolves with the bound address once the server accepts connections; rejects if it can't
   * listen (a taken port) or is stopped first. The writer's loops already run by then, so `stop()`
   * it either way.
   */
  readonly listening: Promise<AddressInfo>;
  /**
   * Graceful stop: refuses new work, closes every connection, waits for work in flight, closes
   * the databases and gives up the data directory. Repeated calls share one stop. It has no time
   * limit; a caller that needs one sets its own. If it rejects, work may still be running, so the
   * data directory stays held until the process exits.
   */
  readonly stop: () => Promise<void>;
}

/**
 * Runs the writer in this process: databases, committer, sync loop, background rerender and HTTP
 * server. Signals, exit codes and the shutdown time limit are the caller's, since only the caller
 * knows what else the process runs (main.ts for the real writer). If it throws, nothing is left
 * running and the data directory is free again.
 */
export async function startWriter(config: Config, deps: WriterDeps = {}): Promise<RunningWriter> {
  if (config.sync && deps.cloud)
    throw new Error("startWriter takes a stand-in cloud only when the config has sync off");
  if (deps.cloud?.syncClient instanceof LocalSyncClient)
    throw new Error("A LocalSyncClient means sync off, so it can't stand in for the cloud");
  const store = await openStore(config);
  try {
    return await run(config, deps, store);
  } catch (error) {
    await Promise.allSettled([store.waypoint.close(), store.queue.close()]);
    await store.release();
    throw error;
  }
}

async function run(config: Config, deps: WriterDeps, store: WriterStore): Promise<RunningWriter> {
  const { waypoint, queue } = store;
  const syncClient = deps.cloud?.syncClient ?? store.syncClient;
  // No bucket is what sync off means from here on: no committer, and no sync loop for anyone else.
  const bucket = deps.cloud?.bucket ?? (config.sync ? openBucket(config) : undefined);
  const blobs = new BlobStore(config.dataDir, config.maxBlobBytes);
  await blobs.sweepTemps();
  const reads = new ReadModel(waypoint, queue, config.baseUrl);
  const ingest = new IngestService(
    waypoint,
    queue,
    blobs,
    reads,
    syncClient,
    undefined,
    writerRenderers,
    config.maxFiles,
    config.maxRevisionBytes,
  );
  const syncLoop = new SyncLoop(queue, syncClient, Date.now, waypoint);
  await syncLoop.load();
  // Constructed after the committer (it wakes it); the committer reports commits to it.
  let onCommitted: ((collectionId: string) => void) | undefined;
  const committer = bucket
    ? new WriterCommitter(
        waypoint,
        queue,
        blobs,
        bucket,
        syncLoop,
        ingest,
        Date.now,
        Math.random,
        config.queueGiveUpHours,
        undefined,
        (collectionId) => {
          reads.notifyRevision(collectionId);
          onCommitted?.(collectionId);
        },
      )
    : undefined;
  // Its own render worker (one), started on first use and closed whenever the work runs out. A
  // worker failure is no rendition (retried later), never a fallback over a good older rendition.
  const backfillRenderers = createRenderers({ slots: 1, workerFailure: "decline" });
  const backfill = new RerenderBackfill(
    {
      waypoint,
      queue,
      blobs,
      bucket,
      ingest,
      committer,
      ...(bucket ? { syncLoop } : {}),
      renderers: backfillRenderers.all.map(adaptRenderer),
      closeRenderers: () => backfillRenderers.close(),
    },
    {
      mode: config.rerender ?? "auto",
      delayMs: (config.rerenderDelayMinutes ?? 45) * 60_000,
      settledMs: (config.rerenderSettledDays ?? 30) * 86_400_000,
      sync: bucket !== undefined,
      maxSourceBytes: { text: TEXT_LIMITS.maxBytes, csv: CSV_LIMITS.maxBytes },
    },
  );
  onCommitted = (collectionId) => backfill.collectionChanged(collectionId);
  syncClient.onPullChanged = () => backfill.pullChanged();
  if (!bucket)
    console.error(
      "Local-only mode (WAYPOINT_SYNC=off): no cloud DB and no bucket backup. Everything lives only in WAYPOINT_DATA_DIR, and public share links can't be served.",
    );
  if (Boolean(config.publicBaseUrl) !== Boolean(config.shareTokenKey))
    console.error(
      config.publicBaseUrl
        ? "WAYPOINT_SHARE_TOKEN_KEY is not set: existing links can be listed and revoked, but new links can't be created and URLs can't be shown"
        : "Sharing is off: WAYPOINT_PUBLIC_BASE_URL is not set",
    );
  const shutdownController = new AbortController();
  if (config.host === "0.0.0.0" || config.host === "::")
    console.error(
      "Warning: the writer listens on all interfaces and has no login. Publish only on loopback or a trusted private network. Avoid Docker host networking.",
    );
  const server = serve({
    fetch: createApp({
      ...(config.publicBaseUrl ? { publicBaseUrl: config.publicBaseUrl } : {}),
      ...(config.shareTokenKey ? { shareTokenKey: config.shareTokenKey } : {}),
      waypoint,
      queue,
      blobs,
      reads,
      ingest,
      bucket,
      committer,
      backfill,
      // With sync off nothing reaches a cloud: no push times, so links stay "activating" or
      // "revoking" (not yet pushed) instead of pretending the local no-op push published them.
      ...(bucket ? { syncLoop } : {}),
      environment: config.environment,
      ...(config.build ? { build: config.build } : {}),
      port: config.port,
      shutdownSignal: shutdownController.signal,
      ...(config.mcpTarballPath ? { mcpTarballPath: config.mcpTarballPath } : {}),
      ...(config.mcpLauncherPath ? { mcpLauncherPath: config.mcpLauncherPath } : {}),
      ...(config.mcpServerPath ? { mcpServerPath: config.mcpServerPath } : {}),
      ...(config.mcpSkillPath ? { mcpSkillPath: config.mcpSkillPath } : {}),
    }).fetch,
    hostname: config.host ?? "127.0.0.1",
    port: config.port,
  });
  // `once` also rejects on "error", and stops listening for both when either comes: an error after
  // startup is still an uncaught one.
  // Closing a server that isn't listening yet emits neither, hence the signal.
  const listening = once(server, "listening", { signal: shutdownController.signal }).then(
    (): AddressInfo => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("The writer has no TCP address");
      return address;
    },
  );
  // Nothing above starts any work, so a failure up to here only has the store to close.
  if (committer) {
    ingest.committer = committer;
    syncLoop.start();
    committer.wake();
  }
  console.log(`Waypoint writer listening on ${config.host ?? "127.0.0.1"}:${config.port}`);
  // The delay runs from here; the survey starts now, in `off` mode too.
  backfill.start();

  const stop = async (): Promise<void> => {
    // Stopping may reject `listening`, which a caller that is stopping needn't be waiting for.
    listening.catch(() => undefined);
    shutdownController.abort();
    backfill.stop();
    committer?.stop();
    syncLoop.stop();
    if ("closeIdleConnections" in server) server.closeIdleConnections();
    // The callback's error only says the server never listened.
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    if ("closeAllConnections" in server) server.closeAllConnections();
    await closed;
    await backfill.drain();
    await blobs.waitForIdle();
    await committer?.drain();
    await syncLoop.drain();
    await blobs.sweepTemps();
    await Promise.all([waypoint.close(), queue.close()]);
    await store.release();
  };
  let stopped: Promise<void> | undefined;
  return { waypoint, listening, stop: () => (stopped ??= stop()) };
}
