// `pnpm test`: every package's tests, then the timing tests by themselves (arguments go to those).
// It ends with what `tursodb` has to do with the result, whether they passed or not, where it isn't
// lost above hundreds of lines.
import { spawnSync } from "node:child_process";

import { findTursodb, hasTursodb, teardown } from "./tursodb.ts";

/** Returns the exit code. */
const run = (...args: string[]): number =>
  spawnSync("pnpm", args, { stdio: "inherit", shell: process.platform === "win32" }).status ?? 1;

let code = run("turbo", "run", "test") || run("test:timing", ...process.argv.slice(2));
if (hasTursodb()) {
  // Also for results turbo replayed from its cache, which ran no test that would have noticed.
  try {
    findTursodb();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    code ||= 1;
  }
}
teardown();
process.exit(code);
