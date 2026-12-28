// The local Turso sync server that `pnpm dev:stack` and the tests run: finds the binary, and refuses
// one that isn't the version scripts/fetch-tursodb.sh pins. Nothing else would notice a
// binary left over from before the pin moved, and its passing tests would be cached as the new
// version's. This compares versions only; the script is what checks the download's SHA-256.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CHECKOUT = fileURLToPath(new URL("../", import.meta.url));
const FETCH = "bash scripts/fetch-tursodb.sh";

/** The platforms scripts/fetch-tursodb.sh knows. */
const TARGETS: Partial<Record<string, string>> = {
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "darwin-arm64": "aarch64-apple-darwin",
};
const target = TARGETS[`${process.platform}-${process.arch}`];
/** Where the script puts the binary, in a checkout. */
export const fetched: string | undefined = target && `.tools/turso_cli-${target}/tursodb`;

/** The version scripts/fetch-tursodb.sh pins, which is its only copy. */
export function pinnedVersion(checkout: string = CHECKOUT): string {
  const script = join(checkout, "scripts/fetch-tursodb.sh");
  const version = /^version=v(\S+)$/m.exec(readFileSync(script, "utf8"))?.[1];
  if (!version) throw new Error(`${script} has no version=v… line`);
  return version;
}

/** What's wrong with this binary, if anything. */
function problem(binary: string, needed: string): string | undefined {
  if (!existsSync(binary))
    return `There's no tursodb at ${binary}, and this checkout needs ${needed}.`;
  let output: string;
  try {
    output = execFileSync(binary, ["--version"], {
      encoding: "utf8",
      // `pnpm dev:stack` keeps the shell's settings from everything it runs.
      env: { PATH: process.env.PATH },
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
      killSignal: "SIGKILL",
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return `${binary} can't say which version of tursodb it is (${reason}), and this checkout needs ${needed}.`;
  }
  const found = /^Turso (\S+)$/m.exec(output)?.[1];
  if (!found)
    return `${binary} doesn't answer --version like tursodb does, and this checkout needs tursodb ${needed}.`;
  return found === needed ? undefined : `tursodb is ${found}, but this checkout needs ${needed}.`;
}

const real = (path: string): string => (existsSync(path) ? realpathSync(path) : path);

/**
 * Whether the tests that need tursodb run: TURSODB_BIN is set, or this checkout has a copy. Whatever
 * that is, findTursodb() then has to accept it. Turbo has to know the answer too, or it would replay
 * a run that skipped them: both are in the cache key of the `test` tasks that call this (turbo.json).
 */
export function hasTursodb(checkout: string = CHECKOUT): boolean {
  return Boolean(process.env.TURSODB_BIN || (fetched && existsSync(join(checkout, fetched))));
}

/**
 * The tursodb to run: TURSODB_BIN, or where scripts/fetch-tursodb.sh puts it. Throws, saying what
 * to do, unless it's there and has the pinned version. Without TURSODB_BIN it also refuses a
 * symbolic link to the binary or to a directory it's in: turbo doesn't hash what's behind one, so it
 * could replay a run that skipped the tests or used another version.
 */
export function findTursodb({
  chosen = process.env.TURSODB_BIN,
  checkout = CHECKOUT,
}: { chosen?: string | undefined; checkout?: string } = {}): string {
  if (!chosen && !fetched)
    throw new Error(
      "tursodb is pinned for Linux x64 and arm64 and macOS arm64 only, so pnpm dev:stack doesn't run here. Use pnpm dev.",
    );
  const binary = chosen ? resolve(chosen) : join(checkout, fetched!);
  if (!chosen && existsSync(binary) && real(binary) !== join(real(checkout), fetched!))
    throw new Error(
      `${binary} is a symbolic link, or is behind one, which turbo's cache doesn't follow. Remove the link, and set TURSODB_BIN to ${real(binary)} to use that copy.`,
    );
  const wrong = problem(binary, pinnedVersion(checkout));
  if (!wrong) return binary;
  const own = fetched && join(checkout, fetched);
  // Fetching wouldn't change a binary that's somewhere else.
  const elsewhere =
    own && (binary === own || real(binary) === real(own))
      ? ""
      : ` TURSODB_BIN is ${chosen}, which isn't this checkout's copy: also unset it.`;
  throw new Error(`${wrong} Run \`${FETCH}\`.${elsewhere}`);
}

/**
 * Says that tests were skipped, when they were. Vitest calls it after the tests of a package that
 * has some (`globalSetup`), and `pnpm test` once more at its very end (test.ts).
 */
export function teardown(checkout?: string): void {
  if (hasTursodb(checkout)) return;
  console.log(
    `Skipped the sync and pnpm dev:stack tests: ${
      fetched
        ? `they need tursodb. To run them, from the repository root: \`${FETCH}\`, then \`pnpm test\`.`
        : "no tursodb is pinned for this platform. CI runs them."
    }`,
  );
}
