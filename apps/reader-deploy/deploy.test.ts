import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";

import { z } from "zod";

import { migrations, reconcile, cloudflare, smoke } from "./deploy.ts";
import type { Secrets } from "./deploy.ts";
const success = (result: unknown) => Response.json({ success: true, result });
function fixture(t: TestContext) {
  const config = { name: "reader", dataset: "test" };
  const secrets: Secrets = {
    TURSO_DATABASE_URL: "libsql://db.example.test",
    TURSO_READONLY_TOKEN: "read-only",
  };
  const build = { version: "1.0.0", sha: "abcdef0" };
  const state: {
    live: string | null;
    versions: Map<string, string>;
    rows: string[];
    writes: string[];
    healthy: boolean;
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
      assert.equal(url.pathname, "/v3/pipeline");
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
    if (state.apiError) return new Response("", { status: 500 });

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
  const run = () =>
    reconcile({
      config,
      secrets,
      build,
      cf: cloudflare("account", "deploy", "reader"),
      wait: async () => {},
      probe: () => smoke("reader.example.test", build),
      triggers: () => {
        state.triggers = true;
        return Promise.resolve();
      },
      upload: (message) => {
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
  assert.ok(await run());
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
await test("refuse unknown API state, restore previous version and respect cooldown on restart", async (t) => {
  const { state, run } = fixture(t);
  state.rows = migrations;
  state.apiError = true;
  await assert.rejects(run());
  assert.equal(state.live, "old");
  state.apiError = false;
  state.healthy = false;
  assert.equal(await run(), "rolled back");
  assert.equal(state.live, "old");
  assert.equal(await run(), "rollback cooldown");
  assert.deepEqual(state.writes, ["old"]);
});
await test("kill after upload still has the original rollback target", async (t) => {
  const { state, run } = fixture(t);
  state.rows = migrations;
  state.kill = true;
  await assert.rejects(run());
  state.apiError = false;
  state.healthy = false;
  assert.equal(await run(), "rolled back");
  assert.equal(state.live, "old");
  assert.ok(state.triggers);
});
await test("first deployment waits for DNS without uploading again", async (t) => {
  const { state, run } = fixture(t);
  state.rows = migrations;
  state.live = null;
  state.healthy = false;
  assert.equal(await run(), "waiting for first deployment");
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
  assert.equal(await run(), "rolled back");
  assert.equal(state.live, verified);
  build.version = "1.0.0";
  assert.equal(await run(), "waiting for restored reader");
  assert.equal(state.live, verified);
  assert.ok(state.triggers);
  state.healthy = true;
  assert.equal(await run(), undefined);
  assert.equal(state.live, verified);
  assert.ok(state.triggers);
});
