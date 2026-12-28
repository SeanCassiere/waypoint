// `pnpm dev:stack` as a process (scripts/dev/stack.ts): the built writer, real Turso Sync and the
// reader's Worker under Wrangler. It's the only check that runs apps/reader/src/index.ts, which
// connects the Worker to its database and bucket.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { hasTursodb, pinnedVersion } from "../scripts/tursodb.ts";
import { type DevProcess, FOREIGN_SETTINGS, freePort, startDev, stopDev } from "./dev-process.ts";
import { checkShareFlow } from "./share-flow.ts";

let scratch: string;
let running: DevProcess[];
beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "waypoint-dev-stack-"));
  running = [];
});
afterEach(async () => {
  await Promise.all(running.map(stopDev));
  await rm(scratch, { recursive: true, force: true });
});

const processes = () =>
  execFileSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,args="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((line) => {
      const [pid, parent, group, ...args] = line.trim().split(/\s+/);
      return {
        pid: Number(pid),
        parent: Number(parent),
        group: Number(group),
        args: args.join(" "),
      };
    });

describe("pnpm dev:stack", () => {
  it.skipIf(!hasTursodb())(
    "shares and revokes through the real Worker, keeps its data, and leaves nothing running",
    async () => {
      const ports = [await freePort(), await freePort(), await freePort()];
      const [writer, reader, turso] = ports;
      const run = (env: NodeJS.ProcessEnv = {}): DevProcess => {
        const started = startDev(
          "stack.ts",
          [
            `--data-dir=${join(scratch, "stack")}`,
            `--port=${writer}`,
            `--reader-port=${reader}`,
            `--turso-port=${turso}`,
          ],
          env,
        );
        running.push(started);
        return started;
      };
      const portsAreFree = async (): Promise<void> => {
        for (const port of ports) {
          const server = createServer();
          await new Promise<void>((resolve, reject) => {
            server.once("error", reject).listen(port, "127.0.0.1", resolve);
          });
          await new Promise<void>((resolve) => server.close(() => resolve()));
        }
      };

      const elsewhere = join(scratch, "elsewhere");
      const first = run({ ...FOREIGN_SETTINGS, WAYPOINT_DATA_DIR: elsewhere });
      const sample = await first.ready;
      expect((await fetch(sample)).status).toBe(200);
      // The Worker's own check of its database and bucket.
      expect((await fetch(`http://127.0.0.1:${reader}/healthz/deep`)).status).toBe(200);
      await checkShareFlow({
        writer: `http://127.0.0.1:${writer}`,
        reader: `http://127.0.0.1:${reader}`,
        opensWithinMs: 20_000,
        revokedWithinMs: 20_000,
        pollMs: 1000,
      });
      expect(first.output()).not.toContain("example.test");
      expect(existsSync(elsewhere)).toBe(false);
      expect(await stopDev(first)).toBe(0);
      await portsAreFree();

      // One of its programs dies: everything else goes with it, and so does what Wrangler started.
      for (const program of ["--sync-server", "/wrangler.js dev"]) {
        const again = run();
        // The data and the share URL survive.
        expect(await again.ready).toBe(sample);
        const before = processes();
        // Each program is the child of a tether.ts that leads its process group.
        const groups = before
          .filter(({ pid, parent, group }) => parent === again.child.pid && pid === group)
          .map(({ pid }) => pid);
        expect(groups).toHaveLength(3);
        const victims = before.filter(
          ({ parent, args }) => groups.includes(parent) && args.includes(program),
        );
        expect(victims).toHaveLength(1);
        process.kill(victims[0]!.pid, "SIGKILL");
        expect(await again.exited).toBe(1);
        expect(again.output()).toContain("stopped, so everything else does too");
        expect(processes().filter(({ group }) => groups.includes(group))).toEqual([]);
        await portsAreFree();
      }
    },
    120_000,
  );

  it.skipIf(process.platform === "win32")(
    "says when tursodb is the wrong version or a port is taken, before it touches any data",
    async () => {
      // It only ever gets as far as asking this one for its version.
      const tursodb = join(scratch, "tursodb");
      const answer = (version: string) =>
        writeFile(tursodb, `#!/bin/sh\necho "Turso ${version}"\n`, { mode: 0o755 });
      await answer("0.0.1");
      const outdated = startDev("stack.ts", [`--data-dir=${join(scratch, "stack")}`], {
        TURSODB_BIN: tursodb,
      });
      running.push(outdated);
      expect(await outdated.exited).toBe(1);
      expect(outdated.output()).toContain("tursodb is 0.0.1, but this checkout needs");
      await answer(pinnedVersion());

      const taken = createServer();
      const port = await freePort();
      await new Promise<void>((resolve) => taken.listen(port, "127.0.0.1", resolve));
      try {
        const { exited, output } = startDev(
          "stack.ts",
          [`--data-dir=${join(scratch, "stack")}`, `--port=${port}`],
          { TURSODB_BIN: tursodb },
        );
        expect(await exited).toBe(1);
        expect(output()).toContain(`Port ${port} is taken, so the writer can't start`);
      } finally {
        await new Promise<void>((resolve) => taken.close(() => resolve()));
      }
      expect(existsSync(join(scratch, "stack"))).toBe(false);
    },
    30_000,
  );
});
