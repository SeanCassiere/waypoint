import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";

import { z } from "zod";

import { migrations, reconcile, cloudflare, smoke } from "./deploy.ts";
import type { Secrets } from "./deploy.ts";
import { Failure, start } from "./retry.ts";
const success = (result: unknown) => Response.json({ success: true, result });
function fixture(t: TestContext) {
  const config = { name: "reader", dataset: "test" };
  const secrets: Secrets = {
    TURSO_DATABASE_URL: "turso://db.example.test",
    TURSO_READONLY_TOKEN: "read-only",
  };
  const build = { version: "1.0.0", sha: "abcdef0" };
  const state: {
    live: string | null;
    versions: Map<string, string>;
    rows: string[];
    writes: string[];
    healthy: boolean;
    tursoError?: boolean;
    uploadError?: boolean;
    probeError?: string;
    checks: number;
    waits: number[];
    rollbackError?: boolean;
    calls: number;
    apiError?: boolean;
    kill?: boolean;
    message?: string | null;
    triggers?: boolean;
  } = {
    live: "old",
    versions: new Map([["old", "legacy"]]),
    rows: [],
    writes: [],
    healthy: true,
    checks: 0,
    waits: [],
    calls: 0,
  };
  t.mock.method(
    globalThis,
    "fetch",
    (
      input: URL | string,
      options: { headers: Record<string, string>; body: string; method: string; redirect: string },
    ) => Promise.resolve(route(input, options)),
  );
  function route(
    input: URL | string,
    options: { headers: Record<string, string>; body: string; method: string; redirect: string },
  ) {
    const url = new URL(input);
    assert.equal(options.redirect, "error");
    if (url.host === "db.example.test") {
      assert.equal(url.protocol, "https:");
      assert.equal(url.pathname, "/v2/pipeline");
      if (state.tursoError) return new Response("sample-secret", { status: 403 });
      assert.equal(options.headers.authorization, "Bearer read-only");
      assert.match(options.body, /SELECT id FROM schema_migrations/);
      return Response.json({
        results: [
          { response: { result: { rows: state.rows.map((value) => [{ value }]) } } },
          { type: "ok", response: { type: "close" } },
        ],
      });
    }
    if (url.host === "reader.example.test") {
      assert.equal(options.headers, undefined);
      state.checks++;
      if (
        url.pathname === state.probeError ||
        (state.probeError === "unknown share" && url.pathname.startsWith("/s/"))
      )
        return new Response("sample-secret", { status: 502 });
      if (url.pathname.startsWith("/s/"))
        return new Response("", {
          status: 404,
          headers: { "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" },
        });
      return new Response(url.pathname === "/robots.txt" ? "Disallow: /" : "ok", {
        status: state.healthy ? 200 : 503,
        headers: { "x-waypoint-version": build.version, "x-waypoint-sha": build.sha },
      });
    }
    assert.equal(url.host, "api.cloudflare.com");
    assert.equal(options.headers.authorization, "Bearer deploy");
    state.calls++;
    if (state.apiError || (state.rollbackError && url.search))
      return Response.json(
        { success: false, errors: [{ code: 10000, message: "sample-secret" }] },
        { status: 500 },
      );

    if (options.method === "POST") {
      const body = z
        .object({
          versions: z.tuple([z.object({ version_id: z.string() })]),
          annotations: z.object({ "workers/message": z.string() }),
        })
        .parse(JSON.parse(options.body));
      assert.equal(
        url.search,
        body.annotations["workers/message"].startsWith("rollback ") ? "?force=true" : "",
      );
      state.live = body.versions[0].version_id;
      state.writes.push(state.live);
      state.message = body.annotations["workers/message"];
      return success({});
    }
    if (url.pathname.endsWith("/deployments")) {
      if (!state.live)
        return Response.json({ success: false, errors: [{ code: 10007 }] }, { status: 404 });
      return success({
        deployments: [
          {
            versions: [{ version_id: state.live, percentage: 100 }],
            annotations: state.message ? { "workers/message": state.message } : {},
            created_on: new Date().toISOString(),
          },
        ],
      });
    }
    return success({ annotations: { "workers/message": state.versions.get(state.live ?? "") } });
  }
  const run = (fresh = true) =>
    reconcile({
      fresh,
      config,
      secrets,
      build,
      cf: cloudflare("account", "deploy", "reader"),
      wait: (ms) => {
        state.waits.push(ms);
        return Promise.resolve();
      },
      probe: () => smoke("reader.example.test", build),
      triggers: () => {
        state.triggers = true;
        return Promise.resolve();
      },
      upload: (message) => {
        if (state.uploadError) throw Error("sample-secret");
        state.live = "version-" + String(state.versions.size);
        state.message = null;
        state.versions.set(state.live, message);
        if (state.kill) state.apiError = true;
        return Promise.resolve();
      },
    });
  return { state, run, secrets, config, build };
}

await test("no Cloudflare call until Turso sync, restart, settings and release changes", async (t) => {
  const { run, state, secrets, config, build } = fixture(t);
  state.rows = migrations.slice(0, -1);
  await assert.rejects(run(), /missing migrations 0004_collection_syncing/);
  assert.equal(state.calls, 0);
  state.rows = migrations;
  assert.equal(await run(), undefined);
  assert.equal(await run(), undefined);
  assert.equal(state.versions.size, 2);
  secrets.RAW_CAP_KEY = "changed";
  await run();
  config.dataset = "changed";
  await run();
  build.version = "1.1.0";
  await run();
  assert.equal(state.versions.size, 5);
});
await test("refuse unknown API state, restore previous version and allow an explicit restart", async (t) => {
  const { state, run } = fixture(t);
  state.rows = migrations;
  state.apiError = true;
  await assert.rejects(run());
  assert.equal(state.live, "old");
  state.apiError = false;
  state.healthy = false;
  await assert.rejects(run(), /Restored Worker version old/);
  assert.equal(state.live, "old");
  await assert.rejects(run(false), /rollback cooldown/);
  assert.equal(
    state.waits.reduce((a, b) => a + b, 0),
    120000,
  );
  assert.deepEqual(state.writes, ["old"]);
  state.healthy = true;
  await run();
  assert.equal(state.versions.size, 3);
});
await test("kill after upload still has the original rollback target", async (t) => {
  const { state, run } = fixture(t);
  state.rows = migrations;
  state.kill = true;
  await assert.rejects(run());
  state.apiError = false;
  state.healthy = false;
  await assert.rejects(run(), /Restored Worker version old/);
  assert.equal(state.live, "old");
  assert.ok(state.triggers);
});
await test("first deployment waits for DNS without uploading again", async (t) => {
  const { state, run } = fixture(t);
  state.rows = migrations;
  state.live = null;
  state.healthy = false;
  await assert.rejects(run(), /Waiting for first deployment/);
  state.healthy = true;
  assert.equal(await run(), undefined);
  assert.equal(state.versions.size, 2);
});

await test("a replacement image skips an interrupted predecessor and a restored version stays put", async (t) => {
  const { state, run, build } = fixture(t);
  state.rows = migrations;
  await run();
  const verified = state.live;
  build.version = "2.0.0";
  state.kill = true;
  await assert.rejects(run());
  state.kill = false;
  state.apiError = false;
  build.version = "3.0.0";
  state.healthy = false;
  await assert.rejects(run(), /Restored Worker version version-1/);
  assert.equal(state.live, verified);
  build.version = "1.0.0";
  await assert.rejects(run(), /Waiting for restored reader/);
  assert.equal(state.live, verified);
  assert.ok(state.triggers);
  state.healthy = true;
  assert.equal(await run(), undefined);
  assert.equal(state.live, verified);
  assert.ok(state.triggers);
});

await test("Turso provisioning and reader URL schemes stay on the configured HTTPS origin", async (t) => {
  const { state, secrets, run } = fixture(t);
  state.rows = migrations;
  for (const scheme of ["turso", "libsql", "https"]) {
    secrets.TURSO_DATABASE_URL = scheme + "://db.example.test";
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each case has its own settings.
    await run();
  }
  assert.equal(state.versions.size, 4);
});

await test("operator logs include the failing stage and retry time without raw failures or credentials", async (t) => {
  const { state, secrets, run } = fixture(t);
  const lines: string[] = [];
  async function logged(pattern: RegExp) {
    const stop = Error("stop");
    await assert.rejects(
      start(run, {
        now: () => 0,
        log: (line) => lines.push(line),
        wait: () => Promise.reject(stop),
      }),
      stop,
    );
    const line = lines.at(-1) ?? "";
    assert.match(line, pattern);
    assert.doesNotMatch(line, /sample-secret|read-only|db.example.test|Bearer|https?:/);
  }
  secrets.TURSO_DATABASE_URL = "https://sample-secret@db.example.test";
  await logged(/Settings: invalid TURSO_DATABASE_URL/);
  secrets.TURSO_DATABASE_URL = "turso://db.example.test";
  state.tursoError = true;
  await logged(/Turso: HTTP 403/);
  state.tursoError = false;
  await logged(/missing migrations 0001_init, .*Run writer 1.0.0 for this database/);
  state.rows = migrations;
  state.apiError = true;
  await logged(/Cloudflare API: HTTP 500, code 10000/);
  state.apiError = false;
  state.uploadError = true;
  await logged(/Upload:/);
  state.uploadError = false;
  for (const path of ["/healthz", "/healthz/deep", "unknown share", "/robots.txt", "/"]) {
    state.probeError = path;
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each failed rollout restores the same Worker.
    await logged(/Restored Worker version old.*1970-01-01T06:00:00.000Z/);
    assert.ok(lines.at(-1)?.includes("Live check " + path + ": HTTP 502"));
  }
  state.rollbackError = true;
  await logged(/Rollback not confirmed: Cloudflare API/);
});

await test("a running process sleeps six hours after rollback, then retries", async () => {
  const starts: boolean[] = [];
  const delays: number[] = [];
  assert.ok(
    await start(
      (fresh) => {
        starts.push(fresh);
        if (fresh) throw new Failure("rolled back", 21600000);
        return Promise.resolve();
      },
      {
        wait: (ms) => {
          delays.push(ms);
          return Promise.resolve();
        },
        log: () => {},
      },
    ),
  );
  assert.deepEqual(starts, [true, false]);
  assert.deepEqual(delays, [21600000]);
});
