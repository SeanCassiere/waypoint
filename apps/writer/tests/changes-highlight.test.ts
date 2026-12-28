import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BlobStore } from "../src/blob-store.ts";
import type { Config } from "../src/config.ts";
import { openDatabases, type Db } from "../src/db.ts";
import { createApp } from "../src/http.ts";
import { IngestService } from "../src/ingest.ts";
import {
  guardEnvironment,
  migrate,
  queueMigrations,
  waypointMigrations,
} from "../src/migrations.ts";
import { ReadModel } from "../src/read-model.ts";

// Syntax colours on the Changes page's line diffs (D97). The colouring itself is tested in
// packages/render/tests/diff-rows.test.ts, its time limits in compare-limits.test.ts.

let dir: string;
let waypoint: Db;
let queue: Db;
let app: ReturnType<typeof createApp>;
let blobs: BlobStore;
const json = (value: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(value),
});
async function upload(path: string, content: string) {
  const bytes = new TextEncoder().encode(content);
  const hash = `sha256:${Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex")}`;
  await app.request(`/api/blobs/${hash}`, { method: "PUT", body: bytes });
  return { path, hash };
}
async function write(path: string, body: unknown): Promise<Record<string, string>> {
  const value: unknown = await (await app.request(path, json(body))).json();
  if (!value || typeof value !== "object") throw new Error("bad write");
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, String(item)]));
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "waypoint-highlight-"));
  const config: Config = {
    environment: "dev",
    dataDir: dir,
    baseUrl: "http://localhost:7410",
    port: 7410,
    queueGiveUpHours: 72,
    maxBlobBytes: 1024 * 1024,
    sync: false,
  };
  const opened = await openDatabases(config);
  waypoint = opened.waypoint;
  queue = opened.queue;
  await migrate(waypoint, waypointMigrations);
  await migrate(queue, queueMigrations);
  await guardEnvironment(waypoint, opened.syncClient, "dev", false);
  blobs = new BlobStore(dir, config.maxBlobBytes);
  const reads = new ReadModel(waypoint, queue, config.baseUrl);
  app = createApp({
    waypoint,
    queue,
    blobs,
    reads,
    ingest: new IngestService(waypoint, queue, blobs, reads, opened.syncClient),
  });
});
afterEach(async () => {
  await waypoint.close();
  await queue.close();
  await rm(dir, { recursive: true, force: true });
});

/** Two revisions of one file: the second one's Changes page and compare API. */
async function revisions(path: string, base: string, head: string) {
  const first = await write("/api/collections", {
    title: "Colours",
    head_path: path,
    files: [await upload(path, base)],
  });
  const second = await write(`/api/collections/${first.collection_id}/revisions`, {
    files: [await upload(path, head)],
  });
  return {
    page: `${new URL(second.url ?? "").pathname}changes?view=source`,
    api: `/api/revisions/${second.revision_id}/compare/${path}?mode=lines`,
  };
}
/** A page once it's coloured: a first view on a busy machine may be late, and must not stick. */
const coloured = (url: string) =>
  vi.waitFor(
    async () => {
      const response = await app.request(url);
      const html = await response.text();
      expect(html).toContain('class="syn"');
      return { html, cache: response.headers.get("cache-control") };
    },
    { timeout: 20_000, interval: 100 },
  );
const rows = (html: string) =>
  [...html.matchAll(/<div class="ln[^"]*"[^>]*>.*?<\/div>/gs)].map(([row]) => row);
const count = 40;
const source = (changed: string) =>
  [
    "/* <b>one",
    ...Array.from({ length: count }, (_, index) => `two ${index} */ let v${index} = "</span>"; /*`),
    changed,
    "end */",
    "",
  ].join("\n");

// Longer than `coloured` may take.
describe("syntax colours on the Changes page", { timeout: 30_000 }, () => {
  it("colours added, removed and unchanged lines, and leaves word marks plain", async () => {
    const { page, api } = await revisions(
      "a.ts",
      source('*/ const size = 72 + "x"; /*'),
      source('*/ const size = 24 + "x"; /*'),
    );
    const { html } = await coloured(page);
    const [context, , , removed, added, after] = rows(html);
    expect(context).toContain("--shiki-light:");
    expect(context).toContain("&lt;/span&gt;");
    expect(removed).toMatch(
      /^<div class="ln del" data-change="line removed" tabindex="-1">.*<span class="vh">removed<\/span>.*<span class="syn"><span style="[^"]+">\*\/<\/span>/s,
    );
    expect(removed).toContain("<del>72</del>");
    expect(added).toContain("<ins>24</ins>");
    // The tail of a comment opened on the line before.
    expect(after).toMatch(
      /<span class="syn"><span style="--shiki-light:#5c646d[^"]*">end \*\/<\/span>/,
    );

    // The API's JSON has no colours.
    expect(await (await app.request(api)).text()).not.toContain("shiki");

    // An opened fold: coloured from the file's first line, and kept by the browser.
    const url = /data-fold="([^"]+)"/.exec(html)?.[1]?.replaceAll("&amp;", "&") ?? "";
    const fold = await coloured(url);
    expect(fold.cache).toBe("private, max-age=3600");
    expect(rows(fold.html)).toHaveLength(count - 2);
    expect(rows(fold.html)[0]).toMatch(
      /^<div class="ln"><span class="n">1<\/span><span class="n">1<\/span><span class="s"> <\/span><span class="syn"><span style="--shiki-light:#5c646d[^"]*">\/\* &lt;b&gt;one<\/span><\/span><\/div>$/,
    );
    expect(rows(fold.html)[1]).toMatch(/#5c646d[^"]*">two 0 \*\/<\/span>/);
  });

  it("colours Markdown shown as source", async () => {
    const { page } = await revisions("a.md", "# Plan\n\n**a**\n", "# Plan\n\n**b**\n");
    expect((await coloured(page)).html).toMatch(
      /<span class="syn"><span style="[^"]+"># Plan<\/span>/,
    );
  });

  it("shows the diff without colours when its files can't be read again", async () => {
    const { page, api } = await revisions("a.ts", source("let a = 1;"), source("let a = 2;"));
    // The diff is cached; only the colours need the files now.
    expect((await app.request(api)).status).toBe(200);
    const error = vi.spyOn(console, "error").mockReturnValue();
    const has = vi.spyOn(blobs, "has");
    const plain = async () => {
      const response = await app.request(page);
      const html = await response.text();
      expect(response.status).toBe(200);
      expect(html).toContain("<ins>2</ins>");
      expect(html).not.toContain('class="syn"');
    };
    has.mockRejectedValue(Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" }));
    await plain();
    expect(error).toHaveBeenCalledTimes(1);
    // A read that never ends is inside the time budget too.
    has.mockReturnValue(new Promise<boolean>(() => {}));
    await plain();
    has.mockRestore();
    error.mockRestore();
    // Neither sticks.
    await coloured(page);
  });

  it("colours an opened fold from the text it has already read", async () => {
    const { page } = await revisions("a.ts", source("let a = 1;"), source("let a = 2;"));
    const { html } = await coloured(page);
    const url = /data-fold="([^"]+)"/.exec(html)?.[1]?.replaceAll("&amp;", "&") ?? "";
    const real = blobs.has.bind(blobs);
    const has = vi.spyOn(blobs, "has");
    await vi.waitFor(
      async () => {
        has.mockReset();
        has.mockRejectedValue(new Error("EIO")).mockImplementationOnce(real);
        const response = await app.request(url);
        expect(response.status).toBe(200);
        expect(await response.text()).toContain('class="syn"');
      },
      { timeout: 20_000, interval: 100 },
    );
    has.mockRestore();
  });

  it("leaves other types, and files over the limit, as they were", async () => {
    const big = "let a = 1;\n".repeat(6000);
    for (const [path, base, head] of [
      ["a.txt", "const a = 1;\n", "const a = 2;\n"],
      ["a.xml", "<a>1</a>\n", "<a>2</a>\n"],
      ["big.ts", big, `${big}let b = 1;\n`],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One collection at a time.
      const { page } = await revisions(path, base, head);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One collection at a time.
      const html = await (await app.request(page)).text();
      expect(html).toContain('data-change="line added"');
      expect(html).not.toContain('class="syn"');
      expect(html).not.toContain("--shiki");
    }
  });
});
