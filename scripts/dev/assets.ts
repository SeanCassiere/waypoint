// Rebuilds the viewer's browser assets while `pnpm dev` runs.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface AssetBuild {
  /** A build script that writes its files into the directory it's given. */
  script: string;
  /** The files the server needs from it. */
  files: string[];
  /** Where they go once all of them are built. */
  output: string;
  /** Where to build them first: a directory on the same file system as `output`. */
  temporary: string;
}

const inRepo = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));

/** What apps/writer/src/viewer/assets.ts reads. */
export const VIEWER_ASSETS: AssetBuild = {
  script: inRepo("apps/writer/viewer.build.ts"),
  files: ["viewer-client.browser.js", "viewer-pages.browser.js", "viewer.css"],
  output: inRepo("apps/writer/dist/viewer"),
  temporary: inRepo(".dev"),
};

/**
 * Runs the build in its own process, so it reads the script and its imports as they are now.
 * `output` changes only after the whole build worked, and each file is replaced in one step, so a
 * failed or stopped build, or another process reading, never meets half of one. Anything else the
 * script makes (say a source map being tried out) stays out of `output`, because turbo wouldn't
 * remove it later. Prints why a build failed; returns whether it worked.
 */
export async function buildAssets(
  { script, files, output, temporary }: AssetBuild,
  signal: AbortSignal,
): Promise<boolean> {
  let directory: string | undefined;
  try {
    await mkdir(temporary, { recursive: true });
    directory = await mkdtemp(join(temporary, "assets-"));
    const child = spawn(
      process.execPath,
      ["--conditions=@waypoint/source", script, directory],
      // esbuild reports every build on stderr; only a failed one is worth showing.
      { signal, stdio: ["ignore", "ignore", "pipe"] },
    );
    let log = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      log += chunk;
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("close", resolve);
      // Stopping it is an error too, but then it still has to exit.
      child.once("error", (error) => {
        if (child.pid === undefined) reject(error);
      });
    });
    if (signal.aborted) return false;
    if (code !== 0) {
      console.error(log.trimEnd());
      return false;
    }
    const made = await readdir(directory, { withFileTypes: true });
    const missing = files.filter(
      (file) => !made.some((entry) => entry.name === file && entry.isFile()),
    );
    if (missing.length > 0) {
      console.error(`${script} didn't make ${missing.join(", ")}`);
      return false;
    }
    await mkdir(output, { recursive: true });
    for (const name of files) await rename(join(directory, name), join(output, name));
    return true;
  } catch (error) {
    console.error(error);
    return false;
  } finally {
    if (directory)
      await rm(directory, { recursive: true, force: true }).catch((error: unknown) =>
        console.error(error),
      );
  }
}
