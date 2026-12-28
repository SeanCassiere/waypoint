// startWriter: the writer's wiring as one call, as main.ts runs it and with a stand-in cloud.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { MemoryBucket } from "../src/bucket.ts";
import type { Config } from "../src/config.ts";
import { OWNER_FILE, ownDataDirectory } from "../src/data-dir.ts";
import { LocalSyncClient, type SyncClient } from "../src/db.ts";
import { startWriter, type RunningWriter, type WriterDeps } from "../src/serve.ts";

const Created = z.object({ collection_id: z.string(), revision_id: z.string() });
const Links = z.object({ share_links: z.array(z.object({ state: z.string() })) });
const Status = z.object({
  sync_enabled: z.boolean(),
  warnings: z.array(z.object({ code: z.string() })),
  queue: z.object({ pending_revisions: z.number() }),
  last_push_at: z.number().nullable(),
});

let dir: string;
let running: RunningWriter[];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "waypoint-serve-"));
  running = [];
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await Promise.all(running.map((writer) => writer.stop()));
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

function config(port = 0): Config {
  return {
    environment: "dev",
    dataDir: dir,
    baseUrl: "http://127.0.0.1:7410",
    publicBaseUrl: "https://reader.example.test",
    shareTokenKey: new Uint8Array(32).fill(42),
    port,
    queueGiveUpHours: 72,
    maxBlobBytes: 1024 * 1024,
    sync: false,
  };
}
function cloud(): { bucket: MemoryBucket; syncClient: SyncClient; pushes: () => number } {
  let pushes = 0;
  return {
    bucket: new MemoryBucket(),
    syncClient: {
      lastPullAt: null,
      verified: true,
      pull: () => Promise.resolve(false),
      push: () => {
        pushes++;
        return Promise.resolve();
      },
      checkpoint: () => Promise.resolve(),
    },
    pushes: () => pushes,
  };
}
async function start(deps?: WriterDeps): Promise<{ writer: RunningWriter; origin: string }> {
  const writer = await startWriter(config(), deps);
  running.push(writer);
  const { port } = await writer.listening;
  return { writer, origin: `http://127.0.0.1:${port}` };
}
async function create(origin: string): Promise<z.infer<typeof Created>> {
  const form = new FormData();
  form.set("meta", JSON.stringify({ title: "Plan" }));
  form.set("file:plan.md", new Blob(["# Plan"], { type: "text/markdown" }), "plan.md");
  const response = await fetch(`${origin}/api/collections`, { method: "POST", body: form });
  expect(response.status).toBe(200);
  return Created.parse(await response.json());
}
async function share(origin: string, collectionId: string): Promise<void> {
  const response = await fetch(`${origin}/api/collections/${collectionId}/share-links`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  expect(response.ok).toBe(true);
}
const linkStates = async (origin: string, collectionId: string): Promise<string[]> =>
  Links.parse(
    await (await fetch(`${origin}/api/collections/${collectionId}/share-links`)).json(),
  ).share_links.map((link) => link.state);
const status = async (origin: string): Promise<z.infer<typeof Status>> =>
  Status.parse(await (await fetch(`${origin}/api/status`)).json());

describe("startWriter", () => {
  it("commits revisions and activates links through a stand-in cloud", async () => {
    const standIn = cloud();
    const { writer, origin } = await start({ cloud: standIn });
    const created = await create(origin);
    await share(origin, created.collection_id);
    // Read as an in-process reader would: from the handle's open DB.
    await vi.waitFor(async () => {
      expect(
        await writer.waypoint.get("SELECT id FROM revisions WHERE id=?", [created.revision_id]),
      ).toEqual({ id: created.revision_id });
      expect(await linkStates(origin, created.collection_id)).toEqual(["active"]);
    }, 5000);
    expect(standIn.bucket.objects.size).toBeGreaterThan(0);
    expect(standIn.pushes()).toBeGreaterThan(0);
    expect(await status(origin)).toMatchObject({
      sync_enabled: true,
      warnings: [],
      queue: { pending_revisions: 0 },
    });
  });

  it("keeps revisions queued and links activating with sync off and nothing injected", async () => {
    const { writer, origin } = await start();
    const created = await create(origin);
    await share(origin, created.collection_id);
    expect(await writer.waypoint.get("SELECT COUNT(*) AS n FROM revisions")).toEqual({ n: 0 });
    expect(await linkStates(origin, created.collection_id)).toEqual(["activating"]);
    expect(await status(origin)).toMatchObject({
      sync_enabled: false,
      warnings: [{ code: "local_only" }],
      queue: { pending_revisions: 1 },
      last_push_at: null,
    });
  });

  it("stops once, however often it's asked, and frees the data directory", async () => {
    const { writer, origin } = await start({ cloud: cloud() });
    const stopping = writer.stop();
    expect(writer.stop()).toBe(stopping);
    await stopping;
    await expect(fetch(`${origin}/healthz`)).rejects.toThrow("fetch failed");
    expect(await readdir(dir)).not.toContain(OWNER_FILE);
    await (
      await ownDataDirectory(dir)
    )();
  });

  it("reports a taken port through `listening`, and can still be stopped", async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    try {
      const address = taken.address();
      if (!address || typeof address === "string") throw new Error("No port");
      const writer = await startWriter(config(address.port));
      await expect(writer.listening).rejects.toMatchObject({ code: "EADDRINUSE" });
      await writer.stop();
      expect(await readdir(dir)).not.toContain(OWNER_FILE);
    } finally {
      await new Promise<void>((resolve) => taken.close(() => resolve()));
    }
  });

  it("settles `listening` when it's stopped before the server listens", async () => {
    const writer = await startWriter(config());
    const stopping = writer.stop();
    await expect(writer.listening).rejects.toMatchObject({ name: "AbortError" });
    await stopping;
    expect(await readdir(dir)).not.toContain(OWNER_FILE);
  });

  it("frees the data directory when startup fails", async () => {
    await (await startWriter(config())).stop();
    await expect(startWriter({ ...config(), environment: "prod" })).rejects.toThrow(
      "Environment mismatch",
    );
    await start();
  });

  it("refuses a stand-in cloud that would contradict the sync mode", async () => {
    await expect(startWriter({ ...config(), sync: true }, { cloud: cloud() })).rejects.toThrow(
      "only when the config has sync off",
    );
    await expect(
      startWriter(config(), {
        cloud: { bucket: new MemoryBucket(), syncClient: new LocalSyncClient() },
      }),
    ).rejects.toThrow("means sync off");
    expect(await readdir(dir)).toEqual([]);
  });
});
