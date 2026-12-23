import { serve } from "@hono/node-server";
import { createRenderers, CSV_LIMITS, TEXT_LIMITS } from "@waypoint/render";

import { RerenderBackfill } from "./backfill.ts";
import { BlobStore } from "./blob-store.ts";
import { openBucket } from "./bucket.ts";
import { WriterCommitter } from "./committer.ts";
import { loadConfig } from "./config.ts";
import { ownDataDirectory } from "./data-dir.ts";
import { openDatabases } from "./db.ts";
import { createApp } from "./http.ts";
import { IngestService, type Renderer } from "./ingest.ts";
import { migrate, waypointMigrations, queueMigrations, guardEnvironment } from "./migrations.ts";
import { ReadModel } from "./read-model.ts";
import { adaptRenderer, writerRenderers } from "./renderer.ts";
import {
  formatRerenderSummary,
  parseRerenderArgs,
  RERENDER_USAGE,
  rerender,
  rerenderRendererName,
  type RerenderOptions,
} from "./rerender.ts";
import { restore } from "./restore.ts";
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
let releaseDirectory: (() => Promise<void>) | undefined;
try {
  const config = loadConfig();
  // Refused before the data directory is touched.
  if (command === "restore" && !config.sync)
    throw new Error(
      "restore needs cloud sync: with WAYPOINT_SYNC=off there is no cloud DB or bucket to restore from or into",
    );
  releaseDirectory = await ownDataDirectory(config.dataDir);
  const { waypoint, queue, syncClient } = await openDatabases(config);
  await guardEnvironment(waypoint, syncClient, config.environment, config.sync);
  await migrate(waypoint, waypointMigrations);
  await migrate(queue, queueMigrations);
  if (command === "restore") {
    const bucket = openBucket(config);
    const summary = await restore(
      waypoint,
      bucket,
      new SyncLoop(queue, syncClient, Date.now, waypoint, { pushMs: 300_000 }),
      restoreMode === "--merge" ? "merge" : "from-bucket",
    );
    console.log(JSON.stringify(summary));
    await waypoint.close();
    await queue.close();
    await releaseDirectory();
    process.exit(0);
  }
  const blobs = new BlobStore(config.dataDir, config.maxBlobBytes);
  await blobs.sweepTemps();
  if (rerenderOptions && rerenderRenderer) {
    const bucket = config.sync ? openBucket(config) : undefined;
    console.log(
      formatRerenderSummary(
        await rerender(waypoint, queue, blobs, rerenderRenderer, rerenderOptions, bucket),
      ),
    );
    await waypoint.close();
    await queue.close();
    await releaseDirectory();
    process.exit(0);
  }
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
  const bucket = config.sync ? openBucket(config) : undefined;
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
      ...(config.sync ? { syncLoop } : {}),
      renderers: backfillRenderers.all.map(adaptRenderer),
      closeRenderers: () => backfillRenderers.close(),
    },
    {
      mode: config.rerender ?? "auto",
      delayMs: (config.rerenderDelayMinutes ?? 45) * 60_000,
      settledMs: (config.rerenderSettledDays ?? 30) * 86_400_000,
      sync: config.sync,
      maxSourceBytes: { text: TEXT_LIMITS.maxBytes, csv: CSV_LIMITS.maxBytes },
    },
  );
  onCommitted = (collectionId) => backfill.collectionChanged(collectionId);
  syncClient.onPullChanged = () => backfill.pullChanged();
  if (committer) {
    ingest.committer = committer;
    syncLoop.start();
    committer.wake();
  }
  if (!config.sync)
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
      ...(config.sync ? { syncLoop } : {}),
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
  console.log(`Waypoint writer listening on ${config.host ?? "127.0.0.1"}:${config.port}`);
  // The delay runs from here; the survey starts now, in `off` mode too.
  backfill.start();
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    shutdownController.abort();
    backfill.stop();
    committer?.stop();
    syncLoop.stop();
    const timeout = setTimeout(() => process.exit(1), 10_000);
    if ("closeIdleConnections" in server) server.closeIdleConnections();
    server.close(() => {
      void backfill
        .drain()
        .then(() => blobs.waitForIdle())
        .then(() => committer?.drain())
        .then(() => syncLoop.drain())
        .then(() => blobs.sweepTemps())
        .then(() => Promise.all([waypoint.close(), queue.close()]))
        .then(async () => releaseDirectory?.())
        .then(() => {
          clearTimeout(timeout);
          process.exit(0);
        })
        .catch((error: unknown) => {
          console.error(error instanceof Error ? error.stack : "Shutdown failed");
          process.exit(1);
        });
    });
    if ("closeAllConnections" in server) server.closeAllConnections();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
} catch (error) {
  await releaseDirectory?.();
  console.error(error instanceof Error ? error.message : "Startup failed");
  process.exitCode = 1;
}
