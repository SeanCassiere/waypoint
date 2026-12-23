import { createHash, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { z } from "zod";

import migrations from "./migrations.json" with { type: "json" };
import { Failure, stage, safeFailure } from "./retry.ts";
export { migrations };

export type Build = { version: string; sha: string };
export type Secrets = {
  TURSO_DATABASE_URL: string;
  TURSO_READONLY_TOKEN: string;
  [key: string]: string;
};
const idSchema = z.string().regex(/^[a-zA-Z0-9-]{1,64}$/);
const annotations = z.object({ "workers/message": z.string().nullish() }).nullish();
const deploymentsSchema = z.object({
  deployments: z.array(z.unknown()),
});
const singleDeployment = z.object({
  versions: z.tuple([z.object({ version_id: idSchema, percentage: z.literal(100) })]),
  annotations,
  created_on: z.iso.datetime({ offset: true }),
});
const apiResponse = z.object({
  success: z.boolean(),
  errors: z.array(z.object({ code: z.number() })).optional(),
  result: z.unknown().optional(),
});
// The second response acknowledges close and has no rows.
const pipeline = z.object({ results: z.array(z.unknown()) });
const execution = z.object({
  response: z
    .object({ result: z.object({ rows: z.array(z.tuple([z.object({ value: z.string() })])) }) })
    .optional(),
});
async function request(url: string | URL, options: RequestInit = {}) {
  return fetch(url, { redirect: "error", signal: AbortSignal.timeout(15000), ...options });
}

// The reader's serverless client currently has no redirect policy option.
// Keep the token on the configured HTTPS origin using the provisioning probe's
// /v2/pipeline endpoint and the same three URL schemes as the reader.
export async function missingMigrations(secrets: Secrets) {
  const url = URL.parse(secrets.TURSO_DATABASE_URL.replace(/^(libsql|turso):\/\//, "https://"));
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw new Failure("Settings: invalid TURSO_DATABASE_URL");
  const response = await request(new URL("/v2/pipeline", url), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + secrets.TURSO_READONLY_TOKEN,
    },
    body: JSON.stringify({
      requests: [
        {
          type: "execute",
          stmt: {
            sql: "SELECT id FROM schema_migrations",
            want_rows: true,
            args: [],
            named_args: [],
          },
        },
        { type: "close" },
      ],
    }),
  });
  if (!response.ok) throw new Failure("Turso: HTTP " + String(response.status));
  const result = pipeline.parse(await response.json()).results[0];
  const rows = execution.parse(result).response?.result.rows;
  if (!rows) {
    // Before the writer's first sync even the tracking table can be absent.
    if (
      z
        .object({
          error: z.object({
            message: z.string().regex(/no such table: (?:main\.)?schema_migrations/i),
          }),
        })
        .safeParse(result).success
    )
      return migrations;
    throw new Failure("Turso: migration query failed");
  }
  return migrations.filter((id) => !rows.some(([cell]) => cell.value === id));
}

export function cloudflare(account: string, token: string, name: string) {
  async function api(path: string, body?: unknown) {
    const response = await request(
      "https://api.cloudflare.com/client/v4/accounts/" +
        account +
        "/workers/scripts/" +
        name +
        path,
      {
        method: body ? "POST" : "GET",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    const data = apiResponse.parse(
      await response.json().catch(() => {
        throw new Failure("Cloudflare API: HTTP " + String(response.status) + ", invalid response");
      }),
    );
    if (
      !body &&
      path === "/deployments" &&
      response.status === 404 &&
      [10007, 10090].includes(data.errors?.[0]?.code ?? 0)
    )
      return { deployments: [] };
    if (!response.ok || !data.success) {
      const code = data.errors?.[0]?.code;
      throw new Failure(
        "Cloudflare API: HTTP " +
          String(response.status) +
          (code === undefined ? "" : ", code " + String(code)),
      );
    }
    return data.result;
  }
  return {
    async current() {
      const { deployments } = deploymentsSchema.parse(await api("/deployments"));
      if (!deployments.length) return { id: null };
      const current = singleDeployment.parse(deployments[0]);
      const id = current.versions[0].version_id;
      const version = z.object({ annotations }).parse(await api("/versions/" + id));
      return {
        id,
        message: version.annotations?.["workers/message"],
        state: current.annotations?.["workers/message"],
        created: Date.parse(current.created_on),
      };
    },
    async activate(id: string, message: string, rollback = false) {
      // Cloudflare refuses a rollback across changed secrets without force (10220).
      // Only the recorded predecessor is eligible, after rechecking the live ID.
      await api(rollback ? "/deployments?force=true" : "/deployments", {
        strategy: "percentage",
        versions: [{ version_id: id, percentage: 100 }],
        annotations: { "workers/message": message },
      });
    },
  };
}

export async function smoke(domain: string, build: Build) {
  const check = (
    label: string,
    path: string,
    expected: number,
    validate?: (response: Response) => Promise<boolean> | boolean,
  ) =>
    stage("Live check " + label, async () => {
      const response = await request("https://" + domain + path);
      try {
        if (response.status !== expected)
          throw new Failure("Live check " + label + ": HTTP " + String(response.status));
        if (validate && !(await validate(response)))
          throw new Failure("Live check " + label + ": unexpected response");
      } finally {
        if (!response.bodyUsed) await response.body?.cancel();
      }
    });
  const health = (path: string) =>
    check(
      path,
      path,
      200,
      async (response) =>
        response.headers.get("x-waypoint-version") === build.version &&
        (!build.sha || response.headers.get("x-waypoint-sha") === build.sha) &&
        (await response.text()) === "ok",
    );
  await health("/healthz");
  await health("/healthz/deep");
  await check(
    "unknown share",
    "/s/wps_" + randomBytes(32).toString("base64url") + "/c/000000000000/",
    404,
    (response) =>
      response.headers.get("x-robots-tag") === "noindex, nofollow" &&
      response.headers.get("referrer-policy") === "no-referrer",
  );
  await check("/robots.txt", "/robots.txt", 200, async (response) =>
    (await response.text()).includes("Disallow: /"),
  );
  await check("/", "/", 200);
}

const cooldown = 6 * 3600000;

// The version message survives a kill between the atomic upload and the live checks.
// A deployment annotation marks a verified version or a rollback, even across restarts.
export async function reconcile({
  config,
  secrets,
  build,
  cf,
  upload,
  triggers,
  probe,
  fresh,
  wait = sleep,
}: {
  fresh: boolean;
  config: object;
  secrets: Secrets;
  build: Build;
  cf: ReturnType<typeof cloudflare>;
  upload: (message: string) => Promise<void>;
  triggers: () => Promise<unknown>;
  probe: () => Promise<void>;
  wait?: (ms: number) => Promise<void>;
}) {
  const missing = await stage("Turso", () => missingMigrations(secrets));
  if (missing.length)
    throw new Failure(
      "Turso: missing migrations " +
        missing.join(", ") +
        ". Run writer " +
        build.version +
        " for this database and let it sync",
      60000,
    );
  const key = createHash("sha256")
    .update(JSON.stringify([build, config, secrets]))
    .digest("base64url");
  const prefix = "waypoint " + key + " ";
  const failed = "rollback " + key;
  const verified = "verified " + key;
  const current = () => stage("Cloudflare API: read deployment", () => cf.current());
  let live = await current();
  if (!fresh && live.state === failed && live.created !== undefined) {
    // A lost response to the rollback request must not bypass the cooldown.
    const remaining = live.created + cooldown - Date.now();
    if (remaining > 0)
      throw new Failure("Cloudflare API: rollback cooldown", Math.min(remaining, cooldown));
  }
  // A deployment made by Wrangler carries the version message. A successful
  // verification or rollback replaces the deployment message only. Preserve the
  // last good predecessor across interrupted upgrades, even to a different build.
  const marker = /^waypoint ([a-zA-Z0-9_-]{43}) ([a-zA-Z0-9-]{1,64})$/.exec(live.message ?? "");
  const settled =
    marker && (live.state === "verified " + marker[1] || live.state?.startsWith("rollback "));
  const resume = marker?.[1] === key;
  if (resume && live.state === verified) return;
  // Rolling back code cannot restore custom domains. When the operator goes
  // back to that build, repair triggers and probe it without rolling back again.
  const previous = marker && !settled ? marker[2] : resume ? null : live.id;
  const message = prefix + (previous || "-");
  let uploadFailed = false;
  if (!resume) {
    try {
      await upload(message);
    } catch {
      uploadFailed = true;
    }
    live = await current();
    if (!live.id || live.message !== message)
      throw new Failure("Upload: requested Worker version is not live");
  }
  if (!live.id) throw new Failure("Cloudflare API: no live Worker version");
  // Never restore a version over a different deployment made while probing.
  const unchanged = async () => {
    if ((await current()).id !== live.id)
      throw new Failure("Cloudflare API: live Worker changed during checks");
  };
  try {
    if (resume) await stage("Upload: update triggers", triggers);
    else if (uploadFailed) throw new Failure("Upload: Wrangler failed after activation");
    async function verify(i: number): Promise<void> {
      try {
        await probe();
      } catch (error) {
        if (i === 12) throw safeFailure(error, "Live checks");
        await wait(10000);
        await verify(i + 1);
      }
    }
    await verify(0);
  } catch (error) {
    const cause = safeFailure(error, "Live checks").message;
    if (resume && settled) throw new Failure(cause + ". Waiting for restored reader");
    if (!previous || previous === "-") throw new Failure(cause + ". Waiting for first deployment");
    try {
      await unchanged();
      await stage("Cloudflare API: rollback", () => cf.activate(previous, failed, true));
    } catch (rollbackError) {
      throw new Failure(
        cause + ". Rollback not confirmed: " + safeFailure(rollbackError, "Cloudflare API").message,
      );
    }
    throw new Failure(cause + ". Restored Worker version " + previous, cooldown);
  }
  await unchanged();
  const id = live.id;
  await stage("Cloudflare API: mark verified", () => cf.activate(id, verified));
}
