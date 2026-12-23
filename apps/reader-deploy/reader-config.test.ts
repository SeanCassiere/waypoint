import assert from "node:assert/strict";
// apps/reader-deploy/reader-config.mjs: the Wrangler config each reader target deploys with.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

const root = resolve(import.meta.dirname, "../..");
const script = join(root, "apps/reader-deploy/reader-config.mjs");
const template = join(root, "apps/reader/wrangler.jsonc");
const target = [
  "--name",
  "example-reader",
  "--domain",
  "share.example.com",
  "--dataset",
  "example_access",
  "--ratelimit-namespace",
  "4242",
];

function render(args: string[]) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

void describe("reader config generator", () => {
  void it("renders a target's config from the committed template", () => {
    const main = join(root, "apps/reader/dist/index.js");
    const result = render(["--template", template, "--main", main, ...target]);
    assert.equal(result.stderr, "");
    assert.equal(result.status, 0);
    const config: unknown = JSON.parse(result.stdout);
    const committed = readFileSync(template, "utf8");
    const date = /"compatibility_date": "([^"]+)"/.exec(committed)?.[1];
    assert.deepEqual(config, {
      name: "example-reader",
      main,
      no_bundle: true,
      compatibility_date: date,
      observability: { enabled: false },
      workers_dev: false,
      preview_urls: false,
      routes: [{ pattern: "share.example.com", custom_domain: true }],
      analytics_engine_datasets: [{ binding: "ACCESS_LOG", dataset: "example_access" }],
      ratelimits: [
        {
          name: "TOKEN_MISS_LIMITER",
          namespace_id: "4242",
          simple: { limit: 30, period: 60 },
        },
      ],
    });
    const on = render(["--template", template, "--main", main, ...target, "--workers-dev", "true"]);
    const enabled: unknown = JSON.parse(on.stdout);
    assert.deepEqual(enabled, {
      ...(typeof config === "object" ? config : {}),
      workers_dev: true,
      preview_urls: false,
    });
  });

  void it("keeps the committed template generic", () => {
    const committed = readFileSync(template, "utf8");
    assert.doesNotMatch(committed, /"env"\s*:/);
    assert.doesNotMatch(committed, /"routes"\s*:/);
    assert.match(committed, /"workers_dev": false/);
    assert.match(committed, /"preview_urls": false/);
  });

  void it("refuses bad targets and templates it doesn't understand", () => {
    const main = "/srv/reader/index.js";
    for (const [flag, value] of [
      ["--domain", "Share.Example.com"],
      ["--domain", "share.example.com/x"],
      ["--name", "Bad_Name"],
      ["--dataset", "bad-dataset"],
      ["--ratelimit-namespace", "12a"],
      ["--workers-dev", "yes"],
    ]) {
      const args = ["--template", template, "--main", main, ...target, flag!, value!];
      const result = render(args);
      assert.equal(result.status, 1, `${flag} ${value}`);
      assert.equal(result.stdout, "");
    }
    assert.equal(render(["--template", template, "--main", "dist/index.js", ...target]).status, 1);
    const dir = mkdtempSync(join(tmpdir(), "reader-config-"));
    const extra = join(dir, "wrangler.jsonc");
    writeFileSync(
      extra,
      readFileSync(template, "utf8").replace('"main"', '"kv_namespaces": [],\n  "main"'),
    );
    const result = render(["--template", extra, "--main", main, ...target]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /kv_namespaces/);
  });
});
