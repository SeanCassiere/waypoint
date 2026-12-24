// A local writer and public reader for contributors, with no cloud account and no Docker.
// Usage: pnpm dev [--port <n>] [--reader-port <n>] [--reset] [--data-dir <dir>]
// `pnpm dev` builds the viewer's browser assets (turbo skips it when nothing changed), then runs
// this file, which settles what a restart can't fix (arguments, the data directory), keeps
// scripts/dev/server.ts running, and rebuilds the assets and restarts it when source changes.
// Stand-ins replace the cloud (docs/trust-model.md): nothing here ships, and it never contacts
// Turso or a bucket or reads an inherited WAYPOINT_*, TURSO_* or R2_* setting.
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { buildAssets } from "./assets.ts";
import { claimDevData, isInside } from "./data.ts";
import { supervise } from "./supervisor.ts";

const repo = fileURLToPath(new URL("../../", import.meta.url));
// Fixed, because share URLs contain the reader's address. Clear of a real writer (7410, 7411) and
// the demos (7421, 7422).
const DEFAULT_PORT = "7430";
const DEFAULT_READER_PORT = "7431";
const USAGE = `Usage: pnpm dev [options]
  --port <n>         the writer's port (default ${DEFAULT_PORT})
  --reader-port <n>  the public reader's port (default ${DEFAULT_READER_PORT})
  --reset            delete the local data and start afresh
  --data-dir <dir>   where the data lives (default .dev/local in the checkout)`;

const SOURCES = [
  "apps/writer/src",
  "apps/writer/viewer.build.ts",
  "apps/reader/src",
  "packages/core/src",
  "packages/render/src",
  "packages/ui/src",
  "scripts/dev",
].map((path) => resolve(repo, path));

const VIEWER_ASSETS = {
  script: resolve(repo, "apps/writer/viewer.build.ts"),
  output: resolve(repo, "apps/writer/dist/viewer"),
  temporary: resolve(repo, ".dev"),
};

function options() {
  const { values } = parseArgs({
    options: {
      port: { type: "string", default: DEFAULT_PORT },
      "reader-port": { type: "string", default: DEFAULT_READER_PORT },
      "data-dir": { type: "string", default: resolve(repo, ".dev/local") },
      reset: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const port = (name: "port" | "reader-port"): string => {
    const text = values[name];
    if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > 65535)
      throw new Error(`--${name} must be a port from 1 to 65535`);
    return String(Number(text));
  };
  const parsed = {
    port: port("port"),
    readerPort: port("reader-port"),
    dataDir: resolve(values["data-dir"]),
    reset: values.reset,
    help: values.help,
  };
  if (parsed.port === parsed.readerPort)
    throw new Error("The writer and the reader need different ports");
  return parsed;
}

/** The environment without settings meant for a real writer, reader or their cloud tools. */
function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:WAYPOINT|TURSO|R2|AWS|CLOUDFLARE|READER)_|^RAW_CAP_KEY$/i.test(name),
    ),
  );
}

function startServer(dataDir: string, port: string, readerPort: string): ChildProcess {
  return spawn(
    process.execPath,
    // tsx because the viewer's pages are JSX. Its loader rather than its command, so signals and
    // exit codes pass straight between this process and the server.
    [
      "--import",
      import.meta.resolve("tsx"),
      "--conditions=@waypoint/source",
      // Its requests to itself mustn't go through a proxy the shell set up.
      "--no-use-env-proxy",
      resolve(repo, "scripts/dev/server.ts"),
      dataDir,
      port,
      readerPort,
    ],
    {
      cwd: repo,
      env: { ...cleanEnv(), TSX_TSCONFIG_PATH: resolve(repo, "apps/writer/tsconfig.json") },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    },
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
  const { port, readerPort, dataDir, reset, help } = parsed;
  if (help) {
    console.log(USAGE);
    return 0;
  }
  // Its own writes would restart the server for ever.
  for (const source of SOURCES)
    if (await isInside(dataDir, source))
      throw new Error(`--data-dir can't be inside ${source}, which is watched for changes`);
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => stop.abort());
  // Held until the end, restarts included, so another `pnpm dev --reset` can't slip in between.
  const release = await claimDevData(dataDir, { reset });
  try {
    return await supervise({
      start: () => startServer(dataDir, port, readerPort),
      build: () => buildAssets(VIEWER_ASSETS, stop.signal),
      sources: SOURCES,
      signal: stop.signal,
    });
  } finally {
    await release();
  }
}

try {
  process.exit(await main());
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
