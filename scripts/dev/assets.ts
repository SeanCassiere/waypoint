// Rebuilds the viewer's browser assets while `pnpm dev` runs.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";

export interface AssetBuild {
  /** A build script that writes its files into the directory it's given. */
  script: string;
  /** Where the files go once all of them are built. */
  output: string;
  /** Where to build them first: a directory on the same file system as `output`. */
  temporary: string;
}

/**
 * Runs the build in its own process, so it reads the script and its imports as they are now.
 * `output` changes only after the whole build worked, and each file is replaced in one step, so a
 * failed or stopped build, or another process reading, never meets half of one. Prints why a build
 * failed; returns whether it worked.
 */
export async function buildAssets(
  { script, output, temporary }: AssetBuild,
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
    await mkdir(output, { recursive: true });
    for (const name of await readdir(directory))
      await rename(join(directory, name), join(output, name));
    return true;
  } catch (error) {
    console.error(error);
    return false;
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
