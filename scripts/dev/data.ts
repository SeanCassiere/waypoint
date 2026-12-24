// `pnpm dev`'s data directory: `dev.json` (its generated keys), `writer/` (the writer's own data
// directory) and `bucket/` (the stand-in bucket).
import { randomBytes } from "node:crypto";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { ownDataDirectory } from "../../apps/writer/src/data-dir.ts";

const STATE_FILE = "dev.json";
/** What an interrupted first run can leave behind before `dev.json` exists. */
const LEFTOVER = /^(?:writer-lock\.|dev\.json\.tmp$)/;

export interface DevState {
  /** Derives share tokens, so it has to survive restarts for share URLs to. */
  shareTokenKey: string;
  /** Signs the reader's content URLs. */
  rawCapKey: string;
  /** Whether the sample content was added. It's never added twice. */
  seeded: boolean;
}

export const writerDirectory = (root: string): string => join(root, "writer");
export const bucketDirectory = (root: string): string => join(root, "bucket");

export async function readState(root: string): Promise<DevState> {
  const value: unknown = JSON.parse(await readFile(join(root, STATE_FILE), "utf8"));
  if (
    !value ||
    typeof value !== "object" ||
    !("shareTokenKey" in value && typeof value.shareTokenKey === "string") ||
    !("rawCapKey" in value && typeof value.rawCapKey === "string") ||
    !("seeded" in value && typeof value.seeded === "boolean")
  )
    throw new Error(`${join(root, STATE_FILE)} is damaged. Start afresh with pnpm dev --reset`);
  return {
    shareTokenKey: value.shareTokenKey,
    rawCapKey: value.rawCapKey,
    seeded: value.seeded,
  };
}

export async function writeState(root: string, state: DevState): Promise<void> {
  const path = join(root, STATE_FILE);
  await rm(`${path}.tmp`, { force: true });
  await writeFile(`${path}.tmp`, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

const newState = (): DevState => ({
  shareTokenKey: randomBytes(32).toString("base64url"),
  rawCapKey: randomBytes(32).toString("base64url"),
  seeded: false,
});

/**
 * Takes the directory for this process until the returned function runs, creating it, or with
 * `reset` emptying it. Refuses a directory `pnpm dev` didn't make, so a mistyped `--data-dir`
 * can't change or delete anything else, and one another `pnpm dev` is using.
 */
export async function claimDevData(
  root: string,
  { reset = false }: { reset?: boolean } = {},
): Promise<() => Promise<void>> {
  const found = await readdir(root).catch((error: unknown): string[] => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  });
  const existing = found.includes(STATE_FILE);
  if (!existing && found.some((name) => !LEFTOVER.test(name)))
    throw new Error(`${root} holds something other than pnpm dev's data, so it's left alone`);
  const release = await ownDataDirectory(root, "pnpm dev");
  try {
    if (!existing) await writeState(root, newState());
    // A server whose `pnpm dev` was killed may still hold the writer's own directory.
    await (
      await ownDataDirectory(writerDirectory(root), "pnpm dev")
    )();
    if (reset && existing) {
      // Everything but this process's lock, which must outlive the deletion, and the state, which
      // marks the directory as pnpm dev's until the new one replaces it.
      for (const name of await readdir(root))
        if (name !== STATE_FILE && !LEFTOVER.test(name))
          await rm(join(root, name), { recursive: true, force: true });
      await writeState(root, newState());
    }
  } catch (error) {
    await release();
    throw error;
  }
  return release;
}
