// The parts of `pnpm dev` that are awkward to reach through its process (dev-server.test.ts).
import { spawn } from "node:child_process";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ownDataDirectory } from "../apps/writer/src/data-dir.ts";
import { buildAssets, VIEWER_ASSETS } from "../scripts/dev/assets.ts";
import { claimDevData } from "../scripts/dev/data.ts";
import { FileBucket } from "../scripts/dev/file-bucket.ts";
import { supervise } from "../scripts/dev/supervisor.ts";

let scratch: string;
beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "waypoint-dev-parts-"));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(scratch, { recursive: true, force: true });
});

describe("claimDevData", () => {
  it("leaves a directory it didn't make alone, --reset or not", async () => {
    await writeFile(join(scratch, "waypoint.db"), "real data");
    for (const reset of [false, true])
      await expect(claimDevData(scratch, { reset })).rejects.toThrow("left alone");
    expect(await readdir(scratch)).toEqual(["waypoint.db"]);
  });

  it.each([
    '{"debug":true}',
    "not JSON",
    '{"shareTokenKey":"","rawCapKey":"","seeded":true}',
    '{"createdBy":"waypoint pnpm dev","shareTokenKey":"","rawCapKey":"","seeded":true}',
  ])("isn't fooled by another dev.json: %s", async (state) => {
    await writeFile(join(scratch, "dev.json"), state);
    await mkdir(join(scratch, "writer"));
    for (const reset of [false, true])
      await expect(claimDevData(scratch, { reset })).rejects.toThrow("left alone");
    expect(await readFile(join(scratch, "dev.json"), "utf8")).toBe(state);
    expect((await readdir(scratch)).toSorted()).toEqual(["dev.json", "writer"]);
  });

  it.each(["dev.json.tmp", "writer-lock.json"])("leaves an unrelated %s alone", async (name) => {
    await writeFile(join(scratch, name), "kept");
    await expect(claimDevData(scratch)).rejects.toThrow("left alone");
    expect(await readdir(scratch)).toEqual([name]);
    expect(await readFile(join(scratch, name), "utf8")).toBe("kept");
  });

  it.each(["dev.json", "dev.json.tmp", "writer-lock.json.tmp", "writer/writer-lock.json.tmp"])(
    "refuses a link at %s, --reset or not",
    async (name) => {
      const root = join(scratch, "root");
      const elsewhere = join(scratch, "elsewhere");
      await (
        await claimDevData(root)
      )();
      await writeFile(join(root, "writer", "notes.md"), "kept");
      const state = await readFile(join(root, "dev.json"), "utf8");
      await writeFile(elsewhere, state);
      for (const makeLink of [symlink, link]) {
        await rm(join(root, name), { force: true });
        await makeLink(elsewhere, join(root, name));
        for (const reset of [false, true])
          await expect(claimDevData(root, { reset })).rejects.toThrow("is a link");
      }
      expect(await readFile(elsewhere, "utf8")).toBe(state);
      expect(await readFile(join(root, "writer", "notes.md"), "utf8")).toBe("kept");
    },
  );

  it("replaces its keys with a new file only it can read", async () => {
    await (
      await claimDevData(scratch)
    )();
    await writeFile(join(scratch, "dev.json.tmp"), "kept", { mode: 0o644 });
    await (
      await claimDevData(scratch, { reset: true })
    )();
    expect(await readFile(join(scratch, "dev.json.tmp"), "utf8")).toBe("kept");
    expect((await stat(join(scratch, "dev.json"))).mode & 0o777).toBe(0o600);
  });

  it("finishes a first run that stopped once it had the lock", async () => {
    await (
      await ownDataDirectory(scratch)
    )();
    await (
      await claimDevData(scratch)
    )();
    expect(await readdir(scratch)).toContain("dev.json");
  });

  it("resets only what pnpm dev wrote", async () => {
    await (
      await claimDevData(scratch)
    )();
    const before = await readFile(join(scratch, "dev.json"), "utf8");
    await writeFile(join(scratch, "writer", "waypoint.db"), "dev data");
    await writeFile(join(scratch, "important.txt"), "kept");
    await (
      await claimDevData(scratch, { reset: true })
    )();
    expect(await readFile(join(scratch, "important.txt"), "utf8")).toBe("kept");
    expect(await readdir(scratch)).not.toContain("writer");
    expect(await readFile(join(scratch, "dev.json"), "utf8")).not.toBe(before);
  });
});

/** A server that reports each start, then behaves as its source says. */
async function supervised(source: string, build = () => Promise.resolve(true)) {
  const directory = join(scratch, "src");
  const server = join(directory, "server.ts");
  const starts = join(scratch, "starts");
  await mkdir(directory);
  await writeFile(server, source);
  await writeFile(starts, "");
  const stop = new AbortController();
  const code = supervise({
    start: () =>
      spawn(process.execPath, [server, starts], { stdio: ["ignore", "ignore", "ignore", "ipc"] }),
    build,
    sources: [directory],
    signal: stop.signal,
  });
  const started = (times: number) =>
    vi.waitFor(async () => expect(await readFile(starts, "utf8")).toBe("x".repeat(times)), 5000);
  return { server, code, stop, started };
}
const bytes = (value: string) => new TextEncoder().encode(value);

describe("supervise", () => {
  const report = 'require("node:fs").appendFileSync(process.argv[2], "x");process.send("ready");';
  const stayUp = `${report}setInterval(() => {}, 1000);`;

  it("restarts on a source change, and after a crash waits for the next one", async () => {
    const { server, code, stop, started } = await supervised(report);
    await started(1);
    await writeFile(join(scratch, "src", "notes.txt"), "not source");
    await writeFile(server, `${report}process.disconnect();`);
    await started(2);
    await vi.waitFor(() =>
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("The server stopped")),
    );
    await writeFile(server, report);
    await started(3);
    stop.abort();
    await code;
  });

  it("gives up with the exit code of a first start that fails", async () => {
    const { code } = await supervised("process.exit(3)");
    expect(await code).toBe(3);
  });

  it("keeps the server up while the build fails, and restarts it once that's fixed", async () => {
    const build = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const { server, code, stop, started } = await supervised(stayUp, build);
    await started(1);
    await writeFile(server, `${stayUp} `);
    await vi.waitFor(() =>
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("The build failed")),
    );
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("The server stopped"));
    await started(1);
    await writeFile(server, stayUp);
    await started(2);
    expect(build).toHaveBeenCalledTimes(2);
    stop.abort();
    await code;
  });

  it("keeps the server up for a change made during a build, however late", async () => {
    let builds = 0;
    const build = vi.fn<() => Promise<boolean>>().mockImplementation(async () => {
      builds += 1;
      // The first build works, but by then the source is broken, and still settling.
      if (builds === 1) {
        await writeFile(join(scratch, "src", "server.ts"), "process.exit(1)");
        await delay(50);
      }
      return builds !== 2;
    });
    const { server, code, stop, started } = await supervised(stayUp, build);
    await started(1);
    await writeFile(server, `${stayUp} `);
    await vi.waitFor(() =>
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("The build failed")),
    );
    expect(console.log).not.toHaveBeenCalled();
    await writeFile(server, stayUp);
    await started(2);
    expect(builds).toBe(3);
    stop.abort();
    await code;
  });
});

/** A build that needs a.css, whose script writes the file it's told to, then runs `rest`. */
async function assetBuild(rest = "") {
  const script = join(scratch, "build.ts");
  const write = (content: string, then = "", name = "a.css") =>
    writeFile(
      script,
      `require("node:fs").writeFileSync(process.argv[2] + "/${name}", "${content}");${then}`,
    );
  await write("one", rest);
  const output = join(scratch, "output");
  const build = { script, files: ["a.css"], output, temporary: join(scratch, "temporary") };
  return { build, write };
}

describe("buildAssets", () => {
  const going = new AbortController().signal;

  it("makes the same files as build:viewer", async () => {
    const output = join(scratch, "output");
    const build = { ...VIEWER_ASSETS, output, temporary: scratch };
    expect(await buildAssets(build, going)).toBe(true);
    const names = (await readdir(VIEWER_ASSETS.output)).toSorted();
    expect((await readdir(output)).toSorted()).toEqual(names);
    for (const name of names)
      expect(await readFile(join(output, name))).toEqual(
        await readFile(join(VIEWER_ASSETS.output, name)),
      );
  });

  it("leaves the last good files when a build fails, and reads the fixed script", async () => {
    const { build, write } = await assetBuild();
    const built = () => readFile(join(build.output, "a.css"), "utf8");
    expect(await buildAssets(build, going)).toBe(true);
    await write("half", 'throw new Error("broken build")');
    expect(await buildAssets(build, going)).toBe(false);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("broken build"));
    expect(await built()).toBe("one");
    await write("incomplete", "", "b.css");
    expect(await buildAssets(build, going)).toBe(false);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("didn't make a.css"));
    expect(await built()).toBe("one");
    // A link's target would stay behind.
    await write(
      "linked",
      'require("node:fs").symlinkSync("b.css", process.argv[2] + "/a.css");',
      "b.css",
    );
    expect(await buildAssets(build, going)).toBe(false);
    expect(await built()).toBe("one");
    await write("two");
    expect(await buildAssets(build, going)).toBe(true);
    expect(await built()).toBe("two");
    expect(await readdir(build.temporary)).toEqual([]);
  });

  it("adds and removes nothing else in the output directory", async () => {
    const { build } = await assetBuild(
      'require("node:fs").writeFileSync(process.argv[2] + "/a.css.map", "")',
    );
    await mkdir(build.output);
    await writeFile(join(build.output, "neighbour"), "kept");
    expect(await buildAssets(build, going)).toBe(true);
    expect((await readdir(build.output)).toSorted()).toEqual(["a.css", "neighbour"]);
  });

  it("stops at once when pnpm dev does, leaving nothing behind", async () => {
    const { build } = await assetBuild("setInterval(() => {}, 1000)");
    const stop = new AbortController();
    const built = buildAssets(build, stop.signal);
    await vi.waitFor(async () => {
      const [directory = ""] = await readdir(build.temporary);
      expect(await readdir(join(build.temporary, directory))).toEqual(["a.css"]);
    }, 5000);
    stop.abort();
    expect(await built).toBe(false);
    expect(await readdir(build.temporary)).toEqual([]);
    expect(await readdir(scratch)).not.toContain("output");
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe("FileBucket", () => {
  it("keeps its objects for the next instance and answers like the real bucket", async () => {
    const options = { contentType: "text/plain", contentLength: 1 };
    const bucket = new FileBucket(scratch);
    expect(await bucket.list("")).toEqual([]);
    await bucket.putIfAbsent("blobs/sha256/a", bytes("1"), options);
    await bucket.putIfAbsent("blobs/sha256/a", bytes("2"), options);
    await bucket.put("collections/b.json", bytes("1"));
    await bucket.put("collections/b.json", bytes("2"));
    const later = new FileBucket(scratch);
    expect(await later.list("")).toEqual(["blobs/sha256/a", "collections/b.json"]);
    expect(await text(await later.get("blobs/sha256/a"))).toBe("1");
    expect(await text(await later.get("collections/b.json"))).toBe("2");
    await later.delete("blobs/sha256/a");
    await later.delete("blobs/sha256/a");
    expect(await later.head("blobs/sha256/a")).toBe(false);
    await expect(later.get("blobs/sha256/a")).rejects.toMatchObject({
      status: 404,
      code: "NoSuchKey",
    });
    await expect(later.put("../outside", bytes("1"))).rejects.toThrow("Invalid bucket key");
  });
});
