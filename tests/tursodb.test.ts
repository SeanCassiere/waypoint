// The version check in front of `pnpm dev:stack` and the sync tests (scripts/tursodb.ts), on made-up
// checkouts with a pin and binaries of their own.
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  fetched as fetchedPath,
  findTursodb,
  pinnedVersion,
  teardown,
} from "../scripts/tursodb.ts";

let scratch: string;
let checkout: string;
/** This checkout's own copy. */
let fetched: string;
beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "waypoint-tursodb-"));
  checkout = join(scratch, "checkout");
  fetched = join(checkout, fetchedPath ?? "");
  await mkdir(join(checkout, "scripts"), { recursive: true });
  await writeFile(join(checkout, "scripts/fetch-tursodb.sh"), "set -e\nversion=v1.2.3\n");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(scratch, { recursive: true, force: true });
});

/** A tursodb that runs this when it's asked for its version. */
async function binary(path: string, script: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return path;
}
/** What it says about this TURSODB_BIN. */
function refusal(chosen: string): string {
  try {
    findTursodb({ chosen, checkout });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

// Not on platforms no tursodb is pinned for.
describe.skipIf(!fetchedPath)("findTursodb", () => {
  it("takes the pinned version, wherever it is", async () => {
    for (const path of [fetched, join(scratch, "elsewhere/tursodb")]) {
      const chosen = await binary(path, 'echo "Turso 1.2.3"');
      expect(findTursodb({ chosen, checkout })).toBe(path);
    }
  });

  it("refuses this checkout's own copy when it's another version, and says what to run", async () => {
    for (const version of ["1.2.2", "1.2.30", "1.2.3-pre.1"])
      expect(refusal(await binary(fetched, `echo "Turso ${version}"`))).toBe(
        `tursodb is ${version}, but this checkout needs 1.2.3. Run \`bash scripts/fetch-tursodb.sh\`.`,
      );
    // Also through a link to the checkout.
    await symlink(checkout, join(scratch, "alias"));
    expect(refusal(fetched.replace(checkout, join(scratch, "alias")))).not.toContain("TURSODB_BIN");
  });

  it("says to repoint a TURSODB_BIN from elsewhere, which fetching alone wouldn't fix", async () => {
    for (const path of [join(scratch, "other/tursodb"), join(checkout, ".tools/old-tursodb")]) {
      const chosen = await binary(path, 'echo "Turso 1.2.2"');
      expect(refusal(chosen)).toBe(
        `tursodb is 1.2.2, but this checkout needs 1.2.3. Run \`bash scripts/fetch-tursodb.sh\`. TURSODB_BIN is ${chosen}, which isn't this checkout's copy: also set it to the path that prints. (Unset, pnpm dev:stack uses this checkout's copy, but the tests are skipped.)`,
      );
    }
  });

  it("keeps the shell's settings from the binary", async () => {
    vi.stubEnv("TURSO_AUTH_TOKEN", "secret");
    expect(
      findTursodb({
        chosen: await binary(fetched, 'echo "Turso 1.2.3$TURSO_AUTH_TOKEN"'),
        checkout,
      }),
    ).toBe(fetched);
  });

  it("refuses a binary that isn't there or can't say its version", async () => {
    expect(refusal(fetched)).toContain(`There's no tursodb at ${fetched}`);
    await binary(fetched, "exit 3");
    expect(refusal(fetched)).toContain("can't say which version of tursodb it is");
    await binary(fetched, "echo v26.0.0");
    expect(refusal(fetched)).toContain("doesn't answer --version like tursodb does");
    expect(refusal(fetched)).toContain("needs tursodb 1.2.3. Run `bash scripts/fetch-tursodb.sh`.");
  });

  it("reads the real pin", () => {
    expect(pinnedVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });
});

it("says that tests were skipped only when they were", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.stubEnv("TURSODB_BIN", "/some/tursodb");
  teardown();
  expect(log).not.toHaveBeenCalled();
  vi.stubEnv("TURSODB_BIN", "");
  teardown();
  expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Skipped the sync"));
});
