// The opt-in local stack that's closest to production: the built writer with Turso Sync on, and
// the reader's Worker under Wrangler. `pnpm dev` (main.ts) is the everyday command; this one is for
// changes to sync, storage or the Worker.
// Usage: pnpm dev:stack [--port <n>] [--reader-port <n>] [--turso-port <n>] [--reset] [--data-dir <dir>]
// Local programs stand in for the cloud (docs/trust-model.md): `tursodb` for Turso, with a
// translator for the one endpoint it lacks (turso-cursor.ts), and a directory for the bucket
// (s3-server.ts). Every address is 127.0.0.1, and no setting of the shell reaches a child process.
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

import { serve } from "@hono/node-server";

import { bucketDirectory, claimDevData, DEV_STACK, readState, writerDirectory } from "./data.ts";
import { FileBucket } from "./file-bucket.ts";
import { listenError, parsePort } from "./ports.ts";
import { s3Handler } from "./s3-server.ts";
import { openSample } from "./seed.ts";
import { cursorHandler } from "./turso-cursor.ts";

const repo = fileURLToPath(new URL("../../", import.meta.url));
// Fixed, because share URLs contain the reader's address. Clear of a real writer (7410, 7411), the
// demos (7421, 7422) and `pnpm dev` (7430, 7431).
const DEFAULT_PORT = "7440";
const DEFAULT_READER_PORT = "7441";
const DEFAULT_TURSO_PORT = "7442";
const USAGE = `Usage: pnpm dev:stack [options]
  --port <n>         the writer's port (default ${DEFAULT_PORT})
  --reader-port <n>  the public reader's port (default ${DEFAULT_READER_PORT})
  --turso-port <n>   the local Turso sync server's port (default ${DEFAULT_TURSO_PORT})
  --reset            delete the local data and start afresh
  --data-dir <dir>   where the data lives (default .dev/stack in the checkout)`;
const BUCKET = "waypoint-dev-stack";
/** How long a program may take to start, or to stop before it's killed. */
const START_LIMIT_MS = 30_000;
const STOP_LIMIT_MS = 10_000;
/** The reader blocks an address for a minute after 30 denials, which a link not yet open counts as. */
const SAMPLE_POLL_MS = 1000;

const loopback = (port: number): string => `http://127.0.0.1:${port}`;

function options() {
  const { values } = parseArgs({
    options: {
      port: { type: "string", default: DEFAULT_PORT },
      "reader-port": { type: "string", default: DEFAULT_READER_PORT },
      "turso-port": { type: "string", default: DEFAULT_TURSO_PORT },
      "data-dir": { type: "string", default: resolve(repo, ".dev/stack") },
      reset: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const ports = {
    writer: parsePort("port", values.port),
    reader: parsePort("reader-port", values["reader-port"]),
    turso: parsePort("turso-port", values["turso-port"]),
  };
  if (new Set(Object.values(ports)).size < 3)
    throw new Error("The writer, the reader and the sync server need different ports");
  return { ports, root: resolve(values["data-dir"]), reset: values.reset, help: values.help };
}

/** The platforms scripts/fetch-tursodb.sh knows. */
const TURSODB_TARGETS: Partial<Record<string, string>> = {
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "darwin-arm64": "aarch64-apple-darwin",
};

/** The tursodb binary: TURSODB_BIN, or where scripts/fetch-tursodb.sh puts it. */
function findTursodb(): string {
  const chosen = process.env.TURSODB_BIN;
  if (chosen) {
    if (existsSync(chosen)) return resolve(chosen);
    throw new Error(`TURSODB_BIN is ${chosen}, which doesn't exist. Correct it or unset it.`);
  }
  const target = TURSODB_TARGETS[`${process.platform}-${process.arch}`];
  if (!target)
    throw new Error(
      "pnpm dev:stack runs on Linux x64 and arm64 and on macOS arm64 only. Use pnpm dev.",
    );
  const binary = resolve(repo, `.tools/turso_cli-${target}/tursodb`);
  if (existsSync(binary)) return binary;
  throw new Error(
    "pnpm dev:stack needs tursodb, the local Turso sync server. Download it once with:\n\n  bash scripts/fetch-tursodb.sh\n",
  );
}

async function checkFree(what: string, flag: string, port: number): Promise<void> {
  const server = createServer().listen(port, "127.0.0.1");
  try {
    await once(server, "listening");
  } catch (error) {
    throw listenError(what, flag, port, error);
  }
  server.close();
  await once(server, "close");
}

/** Aborted to stop everything: by a signal, or with an error by a program that stopped by itself. */
const ending = new AbortController();
const STOPPED = "stopped by a signal";

/**
 * Wrangler outlives the programs it starts. When workerd crashes it says this and starts another
 * one, which may never answer. Of the rest it says nothing (`breaksDown` notices).
 */
const RUNTIME_CRASHED = "The Workers runtime crashed";
const stopped = (name: string): Error => new Error(`${name} stopped, so everything else does too`);

interface Program {
  /** The process group of the program and everything it started. */
  group: number;
  /** Signals the program and everything it started. */
  signal(name: "SIGTERM" | "SIGKILL"): void;
  exited: Promise<unknown>;
  /** Once nothing it started has its output open any more either. */
  closed: Promise<unknown>;
}
const programs: Record<string, Program> = {};

/**
 * What any child process gets of the shell's environment. An allowlist: the programs are the real
 * cloud clients, so a setting forgotten in a list of what to remove could point them at a real
 * account.
 */
const inherited: Record<string, string> = {};
for (const key of ["PATH", "TMPDIR", "LANG", "TERM", "NO_COLOR", "FORCE_COLOR"]) {
  const value = process.env[key];
  if (value !== undefined) inherited[key] = value;
}

/** Starts a program with this environment, besides the inherited one above. */
function start(name: string, command: string, args: string[], env: Record<string, string>): void {
  ending.signal.throwIfAborted();
  const child = spawn(
    process.execPath,
    [resolve(repo, "scripts/dev/tether.ts"), command, ...args],
    // A process group of its own, so Wrangler's children can be stopped with it.
    {
      cwd: repo,
      env: { ...inherited, ...env },
      detached: true,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  const died = (): void => ending.abort(stopped(name));
  for (const output of [child.stdout, child.stderr])
    if (output)
      createInterface(output).on("line", (line) => {
        console.log(`[${name}] ${line}`);
        if (line.includes(RUNTIME_CRASHED)) died();
      });
  child.once("exit", died);
  const group = child.pid!;
  programs[name] = {
    group,
    signal: (signal) => {
      try {
        process.kill(-group, signal);
      } catch (error) {
        // The whole group is gone already.
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
    },
    exited: once(child, "exit"),
    closed: once(child, "close"),
  };
}

async function stop(name: string): Promise<void> {
  const program = programs[name];
  if (!program) return;
  program.signal("SIGTERM");
  const limit = new AbortController();
  await Promise.race([
    program.exited,
    delay(STOP_LIMIT_MS, undefined, { signal: limit.signal }).catch(() => undefined),
  ]);
  limit.abort();
  program.signal("SIGKILL");
  await program.closed;
}

/** Waits until a program answers at all, or answers 200 where it has a health check. */
async function answers(what: string, url: string, healthy: boolean): Promise<void> {
  const deadline = Date.now() + START_LIMIT_MS;
  while (Date.now() < deadline) {
    ending.signal.throwIfAborted();
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      await response.body?.cancel();
      if (response.ok || !healthy) return;
    } catch {
      // Not listening yet.
    }
    await delay(50);
  }
  throw new Error(`The ${what} didn't start within ${START_LIMIT_MS / 1000} s`);
}

const listens = (port: number): Promise<boolean> =>
  new Promise((settle) => {
    const socket = connect(port, "127.0.0.1", () => settle(true)).once("error", () =>
      settle(false),
    );
    socket.once("connect", () => socket.destroy());
  });
/** The process IDs of Wrangler's esbuilds, which bundle the Worker when its source changes. */
async function esbuilds(group: number): Promise<string[]> {
  const { stdout } = await promisify(execFile)("ps", ["-A", "-o", "pgid=,pid=,comm="], {
    env: inherited,
  });
  return stdout.split("\n").flatMap((line) => {
    const [pgid, pid, command = ""] = line.trim().split(/\s+/);
    return pid && pgid === String(group) && command.endsWith("esbuild") ? [pid] : [];
  });
}
/**
 * Settles once Wrangler has lost the reader's port, or an esbuild: it would go on serving old code
 * without a word. This relies on Wrangler (4.176) keeping both for as long as it runs. When it
 * reloads the Worker, it replaces only the Worker's own workerd. If an upgrade changes that, an
 * ordinary edit would end the stack here.
 */
async function breaksDown(group: number, port: number): Promise<void> {
  const seen = new Set<string>();
  let listened = false;
  // Often while Wrangler starts, to see each of them soon after it appears.
  for (let checks = 0; ; checks++) {
    const now = await esbuilds(group);
    for (const pid of now) seen.add(pid);
    const listening = await listens(port);
    if (now.length < seen.size || (listened && !listening)) return;
    listened = listening;
    await delay(checks < 100 ? 100 : 1000);
  }
}

/** Serves a stand-in from this process, on any free port. */
async function standIn(fetch: (request: Request) => Promise<Response>) {
  const server = serve({ fetch, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("A stand-in has no port");
  const close = async (): Promise<void> => {
    const closed = once(server, "close");
    server.close();
    if ("closeAllConnections" in server) server.closeAllConnections();
    await closed;
  };
  return { url: loopback(address.port), close };
}

async function run(
  root: string,
  ports: { writer: number; reader: number; turso: number },
  tursodb: string,
  s3: string,
  cursor: string,
): Promise<void> {
  const turso = loopback(ports.turso);
  const writer = loopback(ports.writer);
  const reader = loopback(ports.reader);
  const state = await readState(root, DEV_STACK);
  const readerDirectory = join(root, "reader");
  await mkdir(readerDirectory, { recursive: true });
  await mkdir(join(root, "turso"), { recursive: true });

  start(
    "tursodb",
    tursodb,
    [join(root, "turso/server.db"), "--sync-server", `127.0.0.1:${ports.turso}`],
    {},
  );
  await answers("tursodb", turso, false);

  start("writer", process.execPath, [resolve(repo, "apps/writer/dist/main.js"), "serve"], {
    WAYPOINT_ENV: "dev",
    WAYPOINT_SYNC: "on",
    WAYPOINT_DATA_DIR: writerDirectory(root),
    WAYPOINT_HOST: "127.0.0.1",
    WAYPOINT_PORT: String(ports.writer),
    WAYPOINT_BASE_URL: writer,
    WAYPOINT_PUBLIC_BASE_URL: reader,
    WAYPOINT_SHARE_TOKEN_KEY: state.shareTokenKey,
    WAYPOINT_S3_ENDPOINT: s3,
    TURSO_DATABASE_URL: turso,
    TURSO_AUTH_TOKEN: "unchecked",
    R2_ACCESS_KEY_ID: "unchecked",
    R2_SECRET_ACCESS_KEY: "unchecked",
    R2_BUCKET: BUCKET,
  });

  // The Worker's variables. Naming a file also keeps Wrangler from loading a contributor's own
  // `.dev.vars` or `.env` in apps/reader.
  const variables = join(readerDirectory, "worker.env");
  await rm(variables, { force: true });
  await writeFile(
    variables,
    Object.entries({
      TURSO_DATABASE_URL: cursor,
      TURSO_READONLY_TOKEN: "unchecked",
      R2_READER_ACCESS_KEY_ID: "unchecked",
      R2_READER_SECRET_ACCESS_KEY: "unchecked",
      R2_BUCKET: BUCKET,
      RAW_CAP_KEY: state.rawCapKey,
      WAYPOINT_S3_ENDPOINT: s3,
    })
      .map(([name, value]) => `${name}=${value}\n`)
      .join(""),
    { flag: "wx", mode: 0o600 },
  );
  start(
    "reader",
    process.execPath,
    [
      resolve(repo, "apps/reader/node_modules/wrangler/bin/wrangler.js"),
      "dev",
      "--local",
      `--config=${resolve(repo, "apps/reader/wrangler.jsonc")}`,
      "--ip=127.0.0.1",
      `--port=${ports.reader}`,
      "--inspector-port=0",
      `--env-file=${variables}`,
      `--persist-to=${join(readerDirectory, "state")}`,
    ],
    {
      // Wrangler keeps a contributor's Cloudflare login and its logs in the home directory.
      HOME: readerDirectory,
      // No questions, and no requests to the outside: a check for updates (part of the banner),
      // usage statistics and sample `request.cf` values.
      CI: "1",
      WRANGLER_HIDE_BANNER: "true",
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_SEND_ERROR_REPORTS: "false",
      CLOUDFLARE_CF_FETCH_ENABLED: "false",
    },
  );
  breaksDown(programs.reader!.group, ports.reader).then(
    () => ending.abort(stopped("reader")),
    (error: unknown) => ending.abort(error),
  );
  await Promise.all([
    answers("writer", `${writer}/api/status`, true),
    answers("reader", `${reader}/healthz`, true),
  ]);

  const url = await openSample(root, writer, {
    signal: ending.signal,
    owner: DEV_STACK,
    pollMs: SAMPLE_POLL_MS,
  }).catch((error: unknown) => {
    // The stack is still worth having: this may be the bug being worked on.
    if (!ending.signal.aborted) console.error("The sample content failed:", error);
    return "unavailable, see the error above";
  });
  ending.signal.throwIfAborted();
  console.log(
    `\n  Writer      ${writer}\n  Reader      ${reader}\n  Share link  ${url ?? "none: share a collection from the writer"}\n`,
  );
}

async function main(): Promise<number> {
  let parsed: ReturnType<typeof options>;
  try {
    parsed = options();
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }
  const { ports, root, reset, help } = parsed;
  if (help) {
    console.log(USAGE);
    return 0;
  }
  const tursodb = findTursodb();
  await checkFree("writer", "port", ports.writer);
  await checkFree("reader", "reader-port", ports.reader);
  await checkFree("sync server", "turso-port", ports.turso);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => ending.abort(STOPPED));
  const release = await claimDevData(root, { reset, owner: DEV_STACK });
  const s3 = await standIn(s3Handler(new FileBucket(bucketDirectory(root)), BUCKET));
  const cursor = await standIn(cursorHandler(loopback(ports.turso)));
  let failure: unknown;
  try {
    const ended = once(ending.signal, "abort");
    await Promise.race([ended, run(root, ports, tursodb, s3.url, cursor.url)]);
    await ended;
  } catch (error) {
    failure = error;
  }
  if (ending.signal.aborted) failure = ending.signal.reason;
  // From here on a program that exits was told to.
  ending.abort(STOPPED);
  if (failure !== STOPPED) console.error(failure instanceof Error ? failure.message : failure);
  // The writer's last push and uploads need the programs behind it.
  await Promise.all([stop("reader"), stop("writer")]);
  await stop("tursodb");
  await Promise.all([s3.close(), cursor.close()]);
  await release();
  return failure === STOPPED ? 0 : 1;
}

try {
  process.exit(await main());
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
