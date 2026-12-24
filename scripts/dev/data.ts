// The data directory of `pnpm dev` or `pnpm dev:stack`: `dev.json` (its generated keys), `writer/`
// (the writer's own data directory), `bucket/` (the stand-in bucket) and, for `pnpm dev:stack`,
// `turso/` (the local sync server's database) and `reader/` (Wrangler's state and settings).
import { randomBytes, randomUUID } from "node:crypto";
import { lstat, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

import { ownDataDirectory } from "../../apps/writer/src/data-dir.ts";

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

const STATE_FILE = "dev.json";
/**
 * A command with data directories of its own. `dev.json` names it, so another program's file of
 * that name, or the other command's, isn't taken for its own.
 */
export interface DataOwner {
  command: string;
  /** What it keeps in there, which `--reset` deletes. */
  directories: string[];
}
export const DEV: DataOwner = { command: "pnpm dev", directories: ["writer", "bucket"] };
export const DEV_STACK: DataOwner = {
  command: "pnpm dev:stack",
  directories: ["writer", "bucket", "turso", "reader"],
};
const createdBy = ({ command }: DataOwner): string => `waypoint ${command}`;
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

export async function readState(root: string, owner = DEV): Promise<DevState> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(join(root, STATE_FILE), "utf8"));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (
    !value ||
    typeof value !== "object" ||
    !("createdBy" in value && value.createdBy === createdBy(owner)) ||
    !("shareTokenKey" in value && typeof value.shareTokenKey === "string") ||
    !("rawCapKey" in value && typeof value.rawCapKey === "string") ||
    !(KEY.test(value.shareTokenKey) && KEY.test(value.rawCapKey)) ||
    !("seeded" in value && typeof value.seeded === "boolean")
  )
    throw new Error(
      `${join(root, STATE_FILE)} isn't ${owner.command}'s, or is damaged, so ${root} is left alone. If it's a ${owner.command} directory, delete it yourself to start afresh`,
    );
  return {
    shareTokenKey: value.shareTokenKey,
    rawCapKey: value.rawCapKey,
    seeded: value.seeded,
  };
}

export async function writeState(root: string, state: DevState, owner = DEV): Promise<void> {
  const path = join(root, STATE_FILE);
  // Always a new file (`wx`): an existing one would keep its own mode, or be a link elsewhere.
  const temporary = `${path}.${randomUUID()}`;
  try {
    const value = { createdBy: createdBy(owner), ...state };
    await writeFile(temporary, `${JSON.stringify(value)}\n`, { flag: "wx", mode: 0o600 });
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
 * What's in a directory, or nothing if there isn't one. Refuses links, hard ones too: neither
 * command makes any, and writing or deleting through one would reach files outside its directory.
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
 * `reset` emptying it. Refuses a directory its `owner` didn't make, so a mistyped `--data-dir`
 * can't change or delete anything else, and one that's in use.
 */
export async function claimDevData(
  root: string,
  { reset = false, owner = DEV }: { reset?: boolean; owner?: DataOwner } = {},
): Promise<() => Promise<void>> {
  const found = await names(root);
  const existing = found.includes(STATE_FILE);
  if (!existing && found.some((name) => !LOCK.test(name)))
    throw new Error(
      `${root} holds something other than ${owner.command}'s data, so it's left alone. If a first ${owner.command} was cut short there, delete it yourself`,
    );
  // Another program may have a dev.json too, so its contents have to be ours as well.
  if (existing) await readState(root, owner);
  for (const name of owner.directories) await names(join(root, name));
  const release = await ownDataDirectory(root, owner.command);
  try {
    if (!existing) await writeState(root, newState(), owner);
    // A server whose starter was killed may still hold the writer's own directory.
    await (
      await ownDataDirectory(writerDirectory(root), owner.command)
    )();
    if (reset && existing) {
      // The state first: if this is interrupted, the next start still adds the sample content.
      await writeState(root, newState(), owner);
      // Only what a server writes, whatever else is in there.
      for (const name of owner.directories)
        await rm(join(root, name), { recursive: true, force: true });
    }
  } catch (error) {
    await release();
    throw error;
  }
  return release;
}
