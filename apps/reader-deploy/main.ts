import { execFile, execFileSync } from "node:child_process";
import { writeFileSync, readFileSync, rmSync, mkdtempSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

import { z } from "zod";

import { cloudflare, reconcile, smoke } from "./deploy.ts";

process.umask(0o077);
const build = z
  .object({ version: z.string(), sha: z.string() })
  .parse(JSON.parse(readFileSync("/app/build.json", "utf8")));
const check = process.argv[2] === "check";
const env = process.env;
const health = "/tmp/ready";
rmSync(health, { force: true });

async function attempt() {
  const required = (name: string) => {
    if (!env[name]) throw Error();
    return env[name];
  };
  const account = required("CLOUDFLARE_ACCOUNT_ID");
  const token = required("CLOUDFLARE_API_TOKEN");
  if (!/^[a-f0-9]{32}$/.test(account)) throw Error();
  const domain = required("READER_DOMAIN");
  const name = required("READER_WORKER");
  const config = z
    .record(z.string(), z.unknown())
    .parse(
      JSON.parse(
        execFileSync(
          process.execPath,
          [
            "/app/reader-config.mjs",
            "--main",
            "/app/index.js",
            "--template",
            "/app/wrangler.jsonc",
            "--name",
            name,
            "--domain",
            domain,
            "--dataset",
            required("READER_DATASET"),
            "--ratelimit-namespace",
            required("READER_RATELIMIT_NAMESPACE"),
            "--workers-dev",
            env.READER_WORKERS_DEV || "false",
          ],
          { env: {}, stdio: "pipe", encoding: "utf8" },
        ),
      ),
    );
  config.vars = { WAYPOINT_BUILD_SHA: build.sha };
  // Explicit defaults replace inherited secrets when moving between S3 and R2.
  const r2 = env.R2_ACCOUNT_ID || (env.WAYPOINT_S3_ENDPOINT ? account : required("R2_ACCOUNT_ID"));
  if (!/^[A-Za-z0-9-]{1,63}$/.test(r2)) throw Error();
  const secrets = {
    TURSO_DATABASE_URL: required("TURSO_DATABASE_URL"),
    TURSO_READONLY_TOKEN: required("TURSO_READONLY_TOKEN"),
    ...Object.fromEntries(
      ["R2_READER_ACCESS_KEY_ID", "R2_READER_SECRET_ACCESS_KEY", "R2_BUCKET", "RAW_CAP_KEY"].map(
        (key) => [key, required(key)],
      ),
    ),
    WAYPOINT_S3_ENDPOINT: env.WAYPOINT_S3_ENDPOINT || "https://" + r2 + ".r2.cloudflarestorage.com",
    WAYPOINT_S3_REGION: env.WAYPOINT_S3_REGION || "auto",
    R2_ACCOUNT_ID: r2,
  };
  const dir = mkdtempSync("/tmp/reader-");
  try {
    writeFileSync(dir + "/wrangler.json", JSON.stringify(config));
    const wrangler = (...args: string[]) =>
      promisify(execFile)(
        // Run the pinned CLI directly so a timeout kills the process doing the upload.
        process.execPath,
        ["/app/node_modules/wrangler/wrangler-dist/cli.js", ...args, "--config", "wrangler.json"],
        {
          cwd: dir,
          timeout: 120000,
          killSignal: "SIGKILL",
          env: {
            PATH: env.PATH,
            HOME: dir,
            CI: "true",
            WRANGLER_SEND_METRICS: "false",
            CLOUDFLARE_ACCOUNT_ID: account,
            CLOUDFLARE_API_TOKEN: token,
          },
        },
      );
    const upload = async (message: string) => {
      writeFileSync(dir + "/secrets.json", JSON.stringify(secrets), { mode: 0o600 });
      try {
        await wrangler(
          "deploy",
          "--secrets-file",
          "secrets.json",
          "--message",
          message,
          ...(check ? ["--dry-run"] : []),
        );
      } finally {
        rmSync(dir + "/secrets.json", { force: true });
      }
    };
    if (check) return await upload("offline check");
    return await reconcile({
      config,
      secrets,
      build,
      cf: cloudflare(account, token, name),
      upload,
      triggers: () => wrangler("triggers", "deploy"),
      probe: () => smoke(domain, build),
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

let delay = 30000;
async function start(): Promise<void> {
  const reason = await attempt().catch(() => "check settings, permissions and network");
  if (!reason) return;
  console.error("Reader deployment:", reason);
  if (check) process.exit(1);
  await sleep(delay);
  delay = Math.min(delay * 2, reason === "waiting for Turso migrations" ? 60000 : 900000);
  return start();
}
await start();
if (!check) {
  writeFileSync(health, "ok");
  console.log("Reader ready", build.version);
  setInterval(() => {}, 86400000);
}
