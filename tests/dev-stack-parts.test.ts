// The stand-ins behind `pnpm dev:stack` (scripts/dev): what the clients depend on that the share
// flow (dev-stack.test.ts) doesn't reach, and its data directory.
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";

import { serve } from "@hono/node-server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { R2Bucket } from "../apps/writer/src/bucket.ts";
import { claimDevData, DEV_STACK } from "../scripts/dev/data.ts";
import { FileBucket } from "../scripts/dev/file-bucket.ts";
import { s3Handler } from "../scripts/dev/s3-server.ts";
import { cursorHandler } from "../scripts/dev/turso-cursor.ts";

let scratch: string;
let servers: ReturnType<typeof serve>[];
beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "waypoint-dev-stack-parts-"));
  servers = [];
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers) server.close();
  await rm(scratch, { recursive: true, force: true });
});

async function listen(fetch: (request: Request) => Promise<Response> | Response): Promise<string> {
  const server = serve({ fetch, hostname: "127.0.0.1", port: 0 });
  servers.push(server);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  return `http://127.0.0.1:${address.port}`;
}
const bytes = (value: string) => new TextEncoder().encode(value);

describe("the bucket stand-in", () => {
  it("answers the writer's client like a real bucket", async () => {
    const endpoint = await listen(s3Handler(new FileBucket(scratch), "local"));
    const bucket = new R2Bucket({
      environment: "dev",
      dataDir: scratch,
      baseUrl: endpoint,
      port: 1,
      queueGiveUpHours: 1,
      maxBlobBytes: 1,
      sync: true,
      s3Endpoint: endpoint,
      r2AccessKeyId: "x",
      r2SecretAccessKey: "x",
      r2Bucket: "local",
    });
    const options = { contentType: "text/plain", contentLength: 1 };
    await bucket.putIfAbsent("blobs/a & <b>", bytes("1"), options);
    await bucket.putIfAbsent("blobs/a & <b>", bytes("2"), options);
    await bucket.put("other/c", bytes("3"));
    await bucket.put("other/c", bytes("4"));
    expect(await text(await bucket.get("blobs/a & <b>"))).toBe("1");
    expect(await text(await bucket.get("other/c"))).toBe("4");
    expect(await bucket.list("")).toEqual(["blobs/a & <b>", "other/c"]);
    expect(await bucket.list("other/")).toEqual(["other/c"]);
    await bucket.delete("other/c");
    expect(await bucket.head("other/c")).toBe(false);
    await expect(bucket.get("other/c")).rejects.toMatchObject({ status: 404, code: "NoSuchKey" });
    expect(console.error).not.toHaveBeenCalled();
  });

  it("refuses what it doesn't support, out loud", async () => {
    const answer = s3Handler(new FileBucket(scratch), "local");
    const status = async (path: string, init?: RequestInit) =>
      (await answer(new Request(`http://127.0.0.1${path}`, init))).status;
    expect(await status("/other/key")).toBe(404);
    expect(await status("/local?list-type=2&delimiter=/")).toBe(501);
    expect(await status("/local/key?uploads", { method: "POST" })).toBe(501);
    expect(
      await status("/local/key", { method: "PUT", body: "x", headers: { "if-none-match": "x" } }),
    ).toBe(501);
    expect(console.error).toHaveBeenCalledTimes(3);
  });
});

const cursor = (server: string) =>
  cursorHandler(server)(
    new Request("http://127.0.0.1/v3/cursor", {
      method: "POST",
      body: JSON.stringify({ baton: null, batch: { steps: [] } }),
    }),
  );
const lines = async (response: Response) =>
  (await response.text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);

describe("the database translator", () => {
  it("turns a batch's rows and errors into cursor entries", async () => {
    const cols = [{ name: "a", decltype: null }];
    const row = [{ type: "integer", value: "1" }];
    const error = { message: "no such table: t", code: "X" };
    let asked: unknown;
    const server = await listen(async (request) => {
      asked = [new URL(request.url).pathname, await request.json()];
      const step = { cols, rows: [row, row], affected_row_count: 0, last_insert_rowid: null };
      const result = { step_results: [step, null, null], step_errors: [null, error, null] };
      return Response.json({ results: [{ type: "ok", response: { type: "batch", result } }] });
    });
    expect(await lines(await cursor(server))).toEqual([
      { baton: null, base_url: null },
      { type: "step_begin", step: 0, cols },
      { type: "row", row },
      { type: "row", row },
      { type: "step_end", affected_row_count: 0, last_insert_rowid: null },
      { type: "step_error", step: 1, error },
    ]);
    expect(asked).toEqual([
      "/v2/pipeline",
      { requests: [{ type: "batch", batch: { steps: [] } }] },
    ]);
  });

  it("passes on a failed request, and refuses the rest out loud", async () => {
    const error = { message: "broken" };
    const failing = await listen(() => Response.json({ results: [{ type: "error", error }] }));
    expect(await lines(await cursor(failing))).toEqual([
      { baton: null, base_url: null },
      { type: "error", error },
    ]);
    const down = await listen(() => new Response("oh no", { status: 500 }));
    expect((await cursor(down)).status).toBe(502);
    for (const [path, body] of [
      ["/v3/pipeline", { baton: null, requests: [] }],
      ["/v3/cursor", { baton: "", batch: { steps: [] } }],
      ["/v3/cursor", { baton: null, batch: { steps: [] }, unexpected: true }],
    ] as const) {
      const request = new Request(`http://127.0.0.1${path}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      expect((await cursorHandler(down)(request)).status).toBe(501);
    }
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("oh no"));
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("/v3/pipeline"));
  });
});

describe("the data directory", () => {
  it("isn't shared with pnpm dev, and --reset empties all of it", async () => {
    await (
      await claimDevData(scratch)
    )();
    await expect(claimDevData(scratch, { owner: DEV_STACK })).rejects.toThrow("left alone");
    const root = join(scratch, "stack");
    await (
      await claimDevData(root, { owner: DEV_STACK })
    )();
    await expect(claimDevData(root, { reset: true })).rejects.toThrow("left alone");
    for (const name of DEV_STACK.directories) await mkdir(join(root, name), { recursive: true });
    await (
      await claimDevData(root, { owner: DEV_STACK, reset: true })
    )();
    expect((await readdir(root)).filter((name) => DEV_STACK.directories.includes(name))).toEqual(
      [],
    );
  });
});
