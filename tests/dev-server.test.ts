// `pnpm dev` as a process (scripts/dev/main.ts, without the package script's viewer build, which
// turbo runs before these tests): the whole share flow, restarts, --reset and inherited settings.
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { checkShareFlow } from "./share-flow.ts";

const main = fileURLToPath(new URL("../scripts/dev/main.ts", import.meta.url));
const Titles = z.object({ collections: z.array(z.object({ title: z.string() })) });

let scratch: string;
let dataDir: string;
let ports: { writer: number; reader: number };
let running: Set<ChildProcess>;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}
beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "waypoint-dev-"));
  dataDir = join(scratch, "local");
  ports = { writer: await freePort(), reader: await freePort() };
  running = new Set();
});
afterEach(async () => {
  await Promise.all([...running].map(stop));
  await rm(scratch, { recursive: true, force: true });
});

function run(args: string[] = [], env: NodeJS.ProcessEnv = {}, at = ports) {
  const child = spawn(
    process.execPath,
    [
      "--conditions=@waypoint/source",
      main,
      `--data-dir=${dataDir}`,
      `--port=${at.writer}`,
      `--reader-port=${at.reader}`,
      ...args,
    ],
    { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
  );
  running.add(child);
  let output = "";
  const exited = once(child, "exit").then(([code]: unknown[]) => {
    running.delete(child);
    return code;
  });
  /** The share URL it prints once it's ready. */
  const ready = new Promise<string>((resolve, reject) => {
    const read = (chunk: Buffer): void => {
      output += chunk.toString();
      const url = /Share link\s+(http\S+)/.exec(output)?.[1];
      if (url) resolve(url);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    void exited.then((code) => reject(new Error(`exited with ${String(code)}:\n${output}`)));
  });
  // Runs that are meant to fail never look at it.
  ready.catch(() => undefined);
  return { child, ready, exited, output: () => output };
}
async function stop(child: ChildProcess): Promise<unknown> {
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  return (await exited)[0];
}
const origins = () => ({
  writer: `http://127.0.0.1:${ports.writer}`,
  reader: `http://127.0.0.1:${ports.reader}`,
});
async function titles(): Promise<string[]> {
  const response = await fetch(`${origins().writer}/api/collections`);
  return Titles.parse(await response.json()).collections.map((collection) => collection.title);
}
const keys = async () => JSON.parse(await readFile(join(dataDir, "dev.json"), "utf8")) as unknown;

describe("pnpm dev", () => {
  it("shares and revokes, whatever settings the shell exported", async () => {
    const elsewhere = join(scratch, "elsewhere");
    const { ready, output } = run([], {
      WAYPOINT_ENV: "prod",
      WAYPOINT_SYNC: "on",
      WAYPOINT_HOST: "0.0.0.0",
      WAYPOINT_PORT: "1",
      WAYPOINT_DATA_DIR: elsewhere,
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
    });
    const sample = await ready;
    expect(new URL(sample).origin).toBe(origins().reader);
    expect((await fetch(sample)).status).toBe(200);
    expect(output()).not.toContain("example.test");
    expect(existsSync(elsewhere)).toBe(false);
    const status = await fetch(`${origins().writer}/api/status`);
    expect(await status.json()).toMatchObject({ environment: "dev", warnings: [] });
    await checkShareFlow(origins());
  }, 60_000);

  it("keeps content, keys and share URLs across restarts, until --reset", async () => {
    const first = run();
    const sample = await first.ready;
    const seeded = await titles();
    expect(seeded).toHaveLength(3);
    const before = await keys();
    expect((await stat(join(dataDir, "dev.json"))).mode & 0o777).toBe(0o600);

    // Another one can't take the data from under it.
    const second = run(["--reset"], {}, { writer: await freePort(), reader: await freePort() });
    expect(await second.exited).toBe(1);
    expect(second.output()).toContain("already owned by process");
    expect((await fetch(sample)).status).toBe(200);
    expect(await stop(first.child)).toBe(0);

    const again = run();
    expect(await again.ready).toBe(sample);
    expect(await titles()).toEqual(seeded);
    expect(await keys()).toEqual(before);
    expect(await stop(again.child)).toBe(0);

    const neighbour = join(scratch, "neighbour");
    await writeFile(neighbour, "kept");
    const reset = run(["--reset"]);
    expect(await reset.ready).not.toBe(sample);
    expect((await fetch(sample)).status).toBe(404);
    expect(await keys()).not.toEqual(before);
    expect(await readFile(neighbour, "utf8")).toBe("kept");
  }, 60_000);

  it("refuses a data directory whose writes would restart the server", async () => {
    const sources = fileURLToPath(new URL("../scripts/dev", import.meta.url));
    const alias = join(scratch, "alias");
    await symlink(sources, alias, "junction");
    for (const parent of [sources, alias]) {
      const { exited, output } = run([`--data-dir=${join(parent, ".data")}`]);
      expect(await exited).toBe(1);
      expect(output()).toContain("which is watched");
    }
    expect(existsSync(join(sources, ".data"))).toBe(false);
  }, 30_000);

  it("exits with a clear message when a port is taken", async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(ports.reader, "127.0.0.1", resolve));
    try {
      const { exited, output } = run();
      expect(await exited).toBe(1);
      expect(output()).toContain(`Port ${ports.reader} is taken, so the reader can't start`);
    } finally {
      await new Promise<void>((resolve) => taken.close(() => resolve()));
    }
  }, 30_000);
});
