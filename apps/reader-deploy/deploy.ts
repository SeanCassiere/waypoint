import { createHash, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { z } from "zod";

import migrations from "./migrations.json" with { type: "json" };
export { migrations };

export type Build = { version: string; sha: string };
export type Secrets = {
  TURSO_DATABASE_URL: string;
  TURSO_READONLY_TOKEN: string;
  [key: string]: string;
};
const idSchema = z.string().regex(/^[a-zA-Z0-9-]{1,64}$/);
const annotations = z.record(z.string(), z.string()).nullish();
const deploymentsSchema = z.object({
  deployments: z.array(z.unknown()),
});
const singleDeployment = z.object({
  versions: z.tuple([z.object({ version_id: idSchema, percentage: z.literal(100) })]),
  annotations,
  created_on: z.string(),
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

export async function ready(secrets: Secrets) {
  const url = new URL(secrets.TURSO_DATABASE_URL.replace(/^libsql:/, "https:"));
  if (url.protocol !== "https:" || url.username || url.password) throw Error();
  const response = await request(new URL("/v3/pipeline", url), {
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
  if (!response.ok) throw Error();
  const rows = execution.parse(pipeline.parse(await response.json()).results[0]).response?.result
    .rows;
  return migrations.every((id) => rows?.some(([cell]) => cell.value === id));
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
    const data = apiResponse.parse(await response.json());
    if (
      !body &&
      path === "/deployments" &&
      response.status === 404 &&
      [10007, 10090].includes(data.errors?.[0]?.code ?? 0)
    )
      return { deployments: [] };
    if (!response.ok || !data.success) throw Error();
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
  const get = (path: string) => request("https://" + domain + path);
  const health = async (path: string) => {
    const result = await get(path);
    if (
      result.status !== 200 ||
      result.headers.get("x-waypoint-version") !== build.version ||
      (build.sha && result.headers.get("x-waypoint-sha") !== build.sha) ||
      (await result.text()) !== "ok"
    )
      throw Error();
  };
  await health("/healthz");
  await health("/healthz/deep");
  const miss = await get("/s/wps_" + randomBytes(32).toString("base64url") + "/c/000000000000/");
  if (
    miss.status !== 404 ||
    miss.headers.get("x-robots-tag") !== "noindex, nofollow" ||
    miss.headers.get("referrer-policy") !== "no-referrer"
  )
    throw Error();
  const robots = await get("/robots.txt");
  if (
    robots.status !== 200 ||
    !(await robots.text()).includes("Disallow: /") ||
    (await get("/")).status !== 200
  )
    throw Error();
}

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
  wait = sleep,
}: {
  config: object;
  secrets: Secrets;
  build: Build;
  cf: ReturnType<typeof cloudflare>;
  upload: (message: string) => Promise<void>;
  triggers: () => Promise<unknown>;
  probe: () => Promise<void>;
  wait?: (ms: number) => Promise<void>;
}) {
  if (!(await ready(secrets))) return "waiting for Turso migrations";
  const key = createHash("sha256")
    .update(JSON.stringify([build, config, secrets]))
    .digest("base64url");
  const prefix = "waypoint " + key + " ";
  const failed = "rollback " + key;
  const verified = "verified " + key;
  let live = await cf.current();
  if (
    live.state === failed &&
    live.created !== undefined &&
    Date.now() - live.created < 6 * 3600000
  )
    return "rollback cooldown";
  // A deployment made by Wrangler carries the version message. A successful
  // verification or rollback replaces the deployment message only. Preserve the
  // last good predecessor across interrupted upgrades, even to a different build.
  const marker = /^waypoint ([a-zA-Z0-9_-]{43}) ([a-zA-Z0-9-]{1,64})$/.exec(live.message ?? "");
  const settled =
    marker && (live.state === "verified " + marker[1] || live.state?.startsWith("rollback "));
  const resume = marker?.[1] === key;
  if (resume && live.state === verified) return undefined;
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
    live = await cf.current();
    if (!live.id || live.message !== message) throw Error();
  }
  if (!live.id) throw Error();
  // Never restore a version over a different deployment made while probing.
  const unchanged = async () => {
    if ((await cf.current()).id !== live.id) throw Error();
  };
  try {
    if (resume) await triggers();
    else if (uploadFailed) throw Error();
    async function verify(i: number): Promise<void> {
      try {
        await probe();
      } catch {
        if (i === 5) throw Error();
        await wait(10000);
        await verify(i + 1);
      }
    }
    await verify(0);
  } catch {
    if (resume && settled) return "waiting for restored reader";
    if (!previous || previous === "-") return "waiting for first deployment";
    await unchanged();
    await cf.activate(previous, failed, true);
    return "rolled back";
  }
  await unchanged();
  await cf.activate(live.id, verified);
  return undefined;
}
