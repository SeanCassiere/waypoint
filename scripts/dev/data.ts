// `pnpm dev`'s data directory: `dev.json` (its generated keys), `writer/` (the writer's own data
// directory) and `bucket/` (the stand-in bucket).
import { randomBytes, randomUUID } from "node:crypto";
import { lstat, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

import { ownDataDirectory } from "../../apps/writer/src/data-dir.ts";

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

const STATE_FILE = "dev.json";
/** In `dev.json`, so another program's file of that name isn't taken for ours. */
const CREATED_BY = "waypoint pnpm dev";
/** 32 bytes as base64url. */
const KEY = /^[A-Za-z0-9_-]{43}$/;
/** The lock, which a first run stopped before it wrote `dev.json` leaves behind. */
const LOCK = /^writer-lock\.db(?:-wal)?$/;

export interface DevState {
  /** Derives share tokens, so it has to survive restarts for share URLs to. */
  shareTokenKey: string;
  /** Signs the reader's content URLs. */
  rawCapKey: string;
  /** Whether the sample content was added. It's never added twice. */
  seeded: boolean;
}

/** A path with its links resolved, as far as it exists. */
async function resolved(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!hasCode(error, "ENOENT") || dirname(path) === path) throw error;
    return join(await resolved(dirname(path)), basename(path));
  }
}
/** Whether `path` is `directory` or in it, wherever links lead. */
export async function isInside(path: string, directory: string): Promise<boolean> {
  const way = relative(await resolved(directory), await resolved(path));
  return way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

export const writerDirectory = (root: string): string => join(root, "writer");
export const bucketDirectory = (root: string): string => join(root, "bucket");

export async function readState(root: string): Promise<DevState> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(join(root, STATE_FILE), "utf8"));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (
    !value ||
    typeof value !== "object" ||
    !("createdBy" in value && value.createdBy === CREATED_BY) ||
    !("shareTokenKey" in value && typeof value.shareTokenKey === "string") ||
    !("rawCapKey" in value && typeof value.rawCapKey === "string") ||
    !(KEY.test(value.shareTokenKey) && KEY.test(value.rawCapKey)) ||
    !("seeded" in value && typeof value.seeded === "boolean")
  )
    throw new Error(
      `${join(root, STATE_FILE)} isn't pnpm dev's, or is damaged, so ${root} is left alone. If it's a pnpm dev directory, delete it yourself to start afresh`,
    );
  return {
    shareTokenKey: value.shareTokenKey,
    rawCapKey: value.rawCapKey,
    seeded: value.seeded,
  };
}

export async function writeState(root: string, state: DevState): Promise<void> {
  const path = join(root, STATE_FILE);
  // Always a new file (`wx`): an existing one would keep its own mode, or be a link elsewhere.
  const temporary = `${path}.${randomUUID()}`;
  try {
    await writeFile(temporary, `${JSON.stringify({ createdBy: CREATED_BY, ...state })}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

const newState = (): DevState => ({
  shareTokenKey: randomBytes(32).toString("base64url"),
  rawCapKey: randomBytes(32).toString("base64url"),
  seeded: false,
});

/**
 * What's in a directory, or nothing if there isn't one. Refuses links, hard ones too: `pnpm dev`
 * makes none, and writing or deleting through one would reach files outside its directory.
 */
async function names(directory: string): Promise<string[]> {
  let found: string[];
  try {
    found = await readdir(directory);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return [];
    throw error;
  }
  for (const name of found) {
    const entry = await lstat(join(directory, name));
    if (entry.isSymbolicLink() || (entry.isFile() && entry.nlink > 1))
      throw new Error(`${join(directory, name)} is a link, so ${directory} is left alone`);
  }
  return found;
}

/**
 * Takes the directory for this process until the returned function runs, creating it, or with
 * `reset` emptying it. Refuses a directory `pnpm dev` didn't make, so a mistyped `--data-dir`
 * can't change or delete anything else, and one another `pnpm dev` is using.
 */
export async function claimDevData(
  root: string,
  { reset = false }: { reset?: boolean } = {},
): Promise<() => Promise<void>> {
  const found = await names(root);
  const existing = found.includes(STATE_FILE);
  if (!existing && found.some((name) => !LOCK.test(name)))
    throw new Error(
      `${root} holds something other than pnpm dev's data, so it's left alone. If a first pnpm dev was cut short there, delete it yourself`,
    );
  // Another program may have a dev.json too, so its contents have to be ours as well.
  if (existing) await readState(root);
  await names(writerDirectory(root));
  const release = await ownDataDirectory(root, "pnpm dev");
  try {
    if (!existing) await writeState(root, newState());
    // A server whose `pnpm dev` was killed may still hold the writer's own directory.
    await (
      await ownDataDirectory(writerDirectory(root), "pnpm dev")
    )();
    if (reset && existing) {
      // The state first: if this is interrupted, the next start still adds the sample content.
      await writeState(root, newState());
      // Only what a server writes, whatever else is in there.
      for (const directory of [writerDirectory(root), bucketDirectory(root)])
        await rm(directory, { recursive: true, force: true });
    }
  } catch (error) {
    await release();
    throw error;
  }
  return release;
}
