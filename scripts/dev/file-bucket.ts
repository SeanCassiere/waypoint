import { randomUUID } from "node:crypto";
import { link, mkdir, open, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import type { Readable } from "node:stream";

import { BucketError, type Bucket } from "../../apps/writer/src/bucket.ts";

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

/**
 * `pnpm dev`'s stand-in for the real bucket: one file per object. The writer fetches a file's
 * bytes from its bucket whenever its local copy is missing, so unlike `MemoryBucket` this has to
 * keep its objects when the server restarts. Not for real use: it checks no checksums and
 * doesn't sync to disk.
 */
export class FileBucket implements Bucket {
  private readonly objects: string;
  private readonly temporary: string;
  constructor(directory: string) {
    this.objects = join(directory, "objects");
    this.temporary = join(directory, "tmp");
  }
  private path(key: string): string {
    if (key.split(/[/\\]/).some((part) => !part || part === "." || part === ".."))
      throw new BucketError("Invalid bucket key", "permanent");
    return join(this.objects, key);
  }
  /** Writes a whole object aside, then has `place` move it to its key, so none is ever partial. */
  private async write(
    key: string,
    body: Uint8Array | Readable,
    signal: AbortSignal | undefined,
    place: (temporary: string, path: string) => Promise<void>,
  ): Promise<void> {
    const path = this.path(key);
    const temporary = join(this.temporary, randomUUID());
    await Promise.all([
      mkdir(this.temporary, { recursive: true }),
      mkdir(dirname(path), { recursive: true }),
    ]);
    try {
      await writeFile(temporary, body, { signal });
      await place(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  async putIfAbsent(...[key, body, { signal }]: Parameters<Bucket["putIfAbsent"]>): Promise<void> {
    if (await this.head(key)) return;
    await this.write(key, typeof body === "function" ? body() : body, signal, (temporary, path) =>
      link(temporary, path).catch((error: unknown) => {
        if (!hasCode(error, "EEXIST")) throw error;
      }),
    );
  }
  put(key: string, body: Uint8Array, signal?: AbortSignal): Promise<void> {
    return this.write(key, body, signal, rename);
  }
  async get(key: string): Promise<Readable> {
    try {
      return (await open(this.path(key))).createReadStream();
    } catch (error) {
      if (hasCode(error, "ENOENT"))
        throw new BucketError("Bucket object missing", "permanent", 404, "NoSuchKey");
      throw error;
    }
  }
  async head(key: string): Promise<boolean> {
    try {
      return (await stat(this.path(key))).isFile();
    } catch (error) {
      if (hasCode(error, "ENOENT")) return false;
      throw error;
    }
  }
  delete(key: string): Promise<void> {
    return rm(this.path(key), { force: true });
  }
  async list(prefix: string): Promise<string[]> {
    const entries = await readdir(this.objects, { recursive: true, withFileTypes: true }).catch(
      (error: unknown) => {
        if (hasCode(error, "ENOENT")) return [];
        throw error;
      },
    );
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) =>
        relative(this.objects, join(entry.parentPath, entry.name)).replaceAll(sep, "/"),
      )
      .filter((key) => key.startsWith(prefix))
      .toSorted();
  }
  async *listPages(prefix: string): AsyncIterable<string[]> {
    yield await this.list(prefix);
  }
}
