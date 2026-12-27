// `pnpm test`: every package's tests, then the timing tests by themselves (arguments go to those).
// It ends with what `tursodb` has to do with the result, whether they passed or not, where it isn't
// lost above hundreds of lines.
import { spawnSync } from "node:child_process";

import { findTursodb, teardown } from "./tursodb.ts";

const run = (...args: string[]): boolean =>
  spawnSync("pnpm", args, { stdio: "inherit", shell: process.platform === "win32" }).status === 0;

let passed = run("turbo", "run", "test") && run("test:timing", ...process.argv.slice(2));
if (process.env.TURSODB_BIN) {
  // Also for results turbo replayed from its cache, which ran no test that would have noticed.
  try {
    findTursodb();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    passed = false;
  }
}
teardown();
process.exit(passed ? 0 : 1);
