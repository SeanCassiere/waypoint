// Runs `pnpm dev` or `pnpm dev:stack` as a process, without the package script's build, which turbo
// runs before these tests.
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

let ports = 0;
/**
 * A free port that tests running at the same time aren't given: processes started close together
 * have 16 each to themselves, from 11000 to 31999. The system's own choice (port 0) comes from the
 * range it also uses for outgoing connections, so something else can take it before, or between,
 * the starts that need it.
 */
export async function freePort(): Promise<number> {
  const port = 11_000 + ((process.pid * 16 + ports++) % 21_000);
  const server = createServer();
  const free = await new Promise<boolean>((resolve) => {
    server.once("error", () => resolve(false)).listen(port, "127.0.0.1", () => resolve(true));
  });
  if (!free) return freePort();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

export interface DevProcess {
  child: ChildProcess;
  /** The share URL it prints once it's ready. */
  ready: Promise<string>;
  /** Its exit code. */
  exited: Promise<unknown>;
  output: () => string;
}

export function startDev(
  script: "main.ts" | "stack.ts",
  args: string[],
  env: NodeJS.ProcessEnv = {},
): DevProcess {
  const child = spawn(
    process.execPath,
    [
      "--conditions=@waypoint/source",
      fileURLToPath(new URL(`../scripts/dev/${script}`, import.meta.url)),
      ...args,
    ],
    { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  const exited = once(child, "exit").then(([code]: unknown[]) => code);
  const ready = new Promise<string>((resolve, reject) => {
    const read = (chunk: Buffer): void => {
      output += chunk.toString();
      const url = /Share link\s+(http\S+)/.exec(output)?.[1];
      if (url) resolve(url);
      else if (/Share link\s+unavailable/.test(output))
        reject(new Error(`The sample link doesn't open:\n${output}`));
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    void exited.then((code) => reject(new Error(`exited with ${String(code)}:\n${output}`)));
  });
  // Runs that are meant to fail never look at it.
  ready.catch(() => undefined);
  return { child, ready, exited, output: () => output };
}

export async function stopDev({ child, exited }: DevProcess): Promise<unknown> {
  child.kill("SIGTERM");
  return exited;
}

/** Settings of a real instance, which neither command may use. */
export const FOREIGN_SETTINGS = {
  WAYPOINT_ENV: "prod",
  WAYPOINT_SYNC: "on",
  WAYPOINT_HOST: "0.0.0.0",
  WAYPOINT_PORT: "1",
  WAYPOINT_BASE_URL: "https://writer.example.test",
  WAYPOINT_PUBLIC_BASE_URL: "https://reader.example.test",
  WAYPOINT_SHARE_TOKEN_KEY: "not a key",
  WAYPOINT_S3_ENDPOINT: "https://bucket.example.test",
  TURSO_DATABASE_URL: "https://db.example.test",
  TURSO_AUTH_TOKEN: "x",
  R2_ACCOUNT_ID: "x",
  R2_ACCESS_KEY_ID: "x",
  R2_SECRET_ACCESS_KEY: "x",
  R2_BUCKET: "x",
  RAW_CAP_KEY: "not a key",
};
