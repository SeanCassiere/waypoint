// `pnpm dev:stack` as a process (scripts/dev/stack.ts): the built writer, real Turso Sync and the
// reader's Worker under Wrangler. It's the only check that runs apps/reader/src/index.ts, which
// connects the Worker to its database and bucket.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  execFileSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,comm="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((line) => {
      const [pid, parent, group, ...command] = line.trim().split(/\s+/);
      return {
        pid: Number(pid),
        parent: Number(parent),
        group: Number(group),
        command: command.join(" "),
      };
    });

describe("pnpm dev:stack", () => {
  it.skipIf(!process.env.TURSODB_BIN)(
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

      // One of its programs dies: everything else goes with it, Wrangler's own children too.
      // Wrangler itself outlives those, and says nothing about some of them.
      const samples = new Set<string>();
      for (const [program, signal, when] of [
        ["tursodb", "SIGKILL", "once it's ready"],
        ["workerd", "SIGKILL", "once it's ready"],
        ["workerd", "SIGTERM", "once it's ready"],
        ["esbuild", "SIGKILL", "once it's ready"],
        ["esbuild", "SIGKILL", "while it starts"],
      ] as const) {
        const again = run();
        if (when === "once it's ready") samples.add(await again.ready);
        const { groups, victim } = await vi.waitFor(
          () => {
            const before = processes();
            const leaders = before
              .filter(({ pid, parent, group }) => parent === again.child.pid && pid === group)
              .map(({ pid }) => pid);
            const found = before
              .filter(({ group, command }) => leaders.includes(group) && command.endsWith(program))
              .map(({ pid }) => pid)
              .toSorted((one, other) => one - other);
            expect(leaders).toHaveLength(3);
            // The older workerd has the reader's port, and the older esbuild watches its source.
            // The newer one appears just before the reader first answers.
            const chosen = when === "while it starts" ? found[1] : found[0];
            if (!chosen) throw new Error(`${program} isn't running`);
            return { groups: leaders, victim: chosen };
          },
          { timeout: 20_000, interval: 20 },
        );
        process.kill(victim, signal);
        expect(await again.exited).toBe(1);
        expect(again.output()).toContain("stopped, so everything else does too");
        expect(again.output().includes("Share link")).toBe(when === "once it's ready");
        expect(processes().filter(({ group }) => groups.includes(group))).toEqual([]);
        await portsAreFree();
      }
      // The data and the share URL survived all of it.
      expect([...samples]).toEqual([sample]);
    },
    120_000,
  );

  it("says when tursodb is missing or a port is taken, before it touches any data", async () => {
    const missing = startDev("stack.ts", [`--data-dir=${join(scratch, "stack")}`], {
      TURSODB_BIN: join(scratch, "tursodb"),
    });
    running.push(missing);
    expect(await missing.exited).toBe(1);
    expect(missing.output()).toContain("which doesn't exist");

    const taken = createServer();
    const port = await freePort();
    await new Promise<void>((resolve) => taken.listen(port, "127.0.0.1", resolve));
    try {
      const { exited, output } = startDev(
        "stack.ts",
        [`--data-dir=${join(scratch, "stack")}`, `--port=${port}`],
        // Any file will do: it stops before it runs it.
        { TURSODB_BIN: process.execPath },
      );
      expect(await exited).toBe(1);
      expect(output()).toContain(`Port ${port} is taken, so the writer can't start`);
    } finally {
      await new Promise<void>((resolve) => taken.close(() => resolve()));
    }
    expect(existsSync(join(scratch, "stack"))).toBe(false);
  }, 30_000);
});
