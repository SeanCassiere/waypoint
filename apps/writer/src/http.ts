import { createHash } from "node:crypto";
import { open, readFile, stat } from "node:fs/promises";
import { Readable } from "node:stream";

import {
  attachmentDisposition,
  buildInfo,
  isContentHash,
  isWaypointError,
  validatePath,
  validateClientId,
  isTextMime,
  rawContentType,
  rendererFor,
  MCP_LAUNCHER_API,
  WaypointError,
  newId,
  deriveShareToken,
  hashShareToken,
  shareShellUrl,
  type CreateCollectionRequest,
  type AddRevisionRequest,
  type BuildInfo,
} from "@waypoint/core";
import { sourceLanguage, TEXT_LIMITS } from "@waypoint/render";
import { Hono } from "hono";
import { Context } from "hono";
import { z } from "zod";

import type { RerenderBackfill } from "./backfill.ts";
import { BlobStore } from "./blob-store.ts";
import type { Bucket } from "./bucket.ts";
import { BucketError } from "./bucket.ts";
import { blobKey, type WriterCommitter } from "./committer.ts";
import {
  compareManifests,
  DiffCache,
  DiffWorkers,
  MAX_SIDE_BYTES,
  HIGHLIGHT_TIME_BUDGET_MS,
  splitLines,
  type CompareFile,
  type FileDiff,
  type LineDiffRow,
} from "./compare.ts";
import { compression } from "./compression.ts";
import { inSeries, type Db, type DbHandle } from "./db.ts";
import { IngestService } from "./ingest.ts";
import { checkoutPath } from "./layout.ts";
import { parseMultipart } from "./multipart.ts";
import { ReadModel } from "./read-model.ts";
import {
  API_LINKS_DEFAULT,
  API_LINKS_MAX,
  collectionLinks,
  extendLink,
  listLinks,
  liveLinkWhere,
  requireLinks,
  requireSharing,
  URL_UNAVAILABLE,
  revokeAll,
  revokeLinks,
  SHARE_COLUMNS,
  shareViews,
  trashedPendingIds,
  withoutCollection,
  type LinkFilter,
  type ShareRow,
} from "./shares.ts";
import { getStatus, RERENDER_PENDING_SQL } from "./status-data.ts";
import type { SyncLoop } from "./sync-loop.ts";
import { viewerApp } from "./viewer/index.tsx";
import { FOLD_LOAD_LIMIT, foldFragment, unitCount } from "./viewer/pages/changes/index.tsx";
import {
  FOLD_LINE_LIMIT,
  foldLinesFragment,
  fragmentLinks,
} from "./viewer/pages/changes/units.tsx";
import { mcpMarkdown as mcpNotes, mcpPage } from "./viewer/pages/mcp.tsx";
export interface HttpServices {
  waypoint: Db;
  queue: Db;
  blobs: BlobStore;
  reads: ReadModel;
  ingest: IngestService;
  bucket?: Bucket | undefined;
  committer?: WriterCommitter | undefined;
  syncLoop?: SyncLoop | undefined;
  /** The background rerender (D89): its /api/status block, the start endpoint, its hooks. */
  backfill?:
    | Pick<RerenderBackfill, "status" | "startNow" | "collectionChanged" | "promote">
    | undefined;
  environment?: "dev" | "prod";
  /** Version and git commit for /healthz and /api/status; defaults to no recorded commit. */
  build?: BuildInfo;
  port?: number;
  publicBaseUrl?: string;
  /** Derives share-link tokens; needed to create links and show URLs (see sharingEnabled). */
  shareTokenKey?: Uint8Array;
  mcpTarballPath?: string;
  mcpLauncherPath?: string;
  mcpServerPath?: string;
  mcpSkillPath?: string;
  shutdownSignal?: AbortSignal;
}
async function parseJson(c: Context): Promise<unknown> {
  const type = c.req.header("content-type") ?? "";
  if (!/^application\/json(?:\s*;|$)/i.test(type))
    throw new WaypointError("unsupported_media_type", "Content-Type must be application/json");
  const source = c.req.raw.body;
  if (!source) throw new WaypointError("validation_failed", "JSON body required");
  let size = 0;
  const limited = source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > 8 * 1024 * 1024)
          throw new WaypointError("revision_too_large", "JSON body exceeds limit");
        controller.enqueue(chunk);
      },
    }),
  );
  try {
    return await new Response(limited).json();
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new WaypointError("validation_failed", "Malformed JSON body");
    throw error;
  }
}
const fileSchema = z.object({ path: z.string(), hash: z.string(), mime: z.string().optional() });
const createSchema = z.object({
  collection_id: z.string().optional(),
  revision_id: z.string().optional(),
  title: z.string(),
  head_path: z.string().optional(),
  message: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  files: z.array(fileSchema),
});
const addSchema = z.object({
  revision_id: z.string().optional(),
  parent_revision_id: z.string().optional(),
  mode: z.enum(["merge", "replace"]).optional(),
  head_path: z.string().optional(),
  message: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  files: z.array(fileSchema).optional(),
  remove: z.array(z.string()).optional(),
});
function validated<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new WaypointError("validation_failed", "Invalid request body");
  return result.data;
}
function createRequest(input: unknown): CreateCollectionRequest {
  const value = validated(createSchema, input);
  return {
    title: value.title,
    files: value.files.map((file) => ({
      path: file.path,
      hash: file.hash,
      ...(file.mime ? { mime: file.mime } : {}),
    })),
    ...(value.collection_id ? { collection_id: value.collection_id } : {}),
    ...(value.revision_id ? { revision_id: value.revision_id } : {}),
    ...(value.head_path ? { head_path: value.head_path } : {}),
    ...(value.message ? { message: value.message } : {}),
    ...(value.metadata ? { metadata: value.metadata } : {}),
  };
}
function addRequest(input: unknown): AddRevisionRequest {
  const value = validated(addSchema, input);
  return {
    ...(value.revision_id ? { revision_id: value.revision_id } : {}),
    ...(value.parent_revision_id ? { parent_revision_id: value.parent_revision_id } : {}),
    ...(value.mode ? { mode: value.mode } : {}),
    ...(value.head_path ? { head_path: value.head_path } : {}),
    ...(value.message ? { message: value.message } : {}),
    ...(value.metadata ? { metadata: value.metadata } : {}),
    ...(value.files
      ? {
          files: value.files.map((file) => ({
            path: file.path,
            hash: file.hash,
            ...(file.mime ? { mime: file.mime } : {}),
          })),
        }
      : {}),
    ...(value.remove ? { remove: value.remove } : {}),
  };
}
const artifact = (path: string) =>
  readFile(path).then(
    (bytes) => ({ bytes, hash: createHash("sha256").update(bytes).digest("hex") }),
    (error: unknown) => {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
        return undefined;
      throw error;
    },
  );
const matchesEtag = (header: string | undefined, etag: string) =>
  header?.split(",").some((item) => {
    const token = item.trim().replace(/^W\//, "");
    return token === etag || token === "*";
  }) ?? false;
/** Shared by every app instance: diff and fragment workers hold no per-app state. */
const diffWorkers = new DiffWorkers();

export function createApp(s: HttpServices): Hono {
  const app = new Hono();
  app.use("*", compression());
  const revisionEvents = s.reads.revisionEvents;
  let waiters = 0;
  /** Agents long-polling for a new revision (B5). In memory only; cleared on restart. */
  const watchers = new Map<
    number,
    { collection_id: string; after: string; since: number; client: string | null }
  >();
  let watcherSeq = 0;
  const tarballPath = s.mcpTarballPath ?? checkoutPath("packages/mcp/dist/waypoint-mcp.tgz");
  const tarball = artifact(tarballPath);
  const launcher = artifact(s.mcpLauncherPath ?? checkoutPath("packages/mcp/dist/launcher.mjs"));
  const serverBundle = artifact(
    s.mcpServerPath ?? checkoutPath("packages/mcp/dist/waypoint-mcp-server.mjs"),
  );
  const skill = artifact(s.mcpSkillPath ?? checkoutPath("skills/waypoint/SKILL.md"));
  const downloads = new Map<string, Promise<void>>();
  async function ensureBlob(hash: string): Promise<void> {
    if (await s.blobs.has(hash)) return;
    if (!s.bucket || !(await s.waypoint.get("SELECT hash FROM blobs WHERE hash=?", [hash]))) return;
    let flight = downloads.get(hash);
    if (!flight) {
      flight = (async () => {
        try {
          await s.blobs.put(await s.bucket!.get(blobKey(hash)), hash);
        } catch (error) {
          if (isWaypointError(error) && error.code === "blob_hash_mismatch") {
            console.error(`Corrupt bucket blob ${hash}`);
            throw new WaypointError("bucket_corrupt", "Bucket blob hash mismatch");
          }
          if (error instanceof BucketError) {
            if (error.status === 404 && error.code === "NoSuchKey")
              throw new WaypointError("not_found", "Bucket blob not found");
            console.error(`Bucket blob read failed for ${hash}: ${error.message}`);
            throw new WaypointError("bucket_unavailable", "Bucket blob unavailable");
          }
          throw error;
        }
      })().finally(() => downloads.delete(hash));
      downloads.set(hash, flight);
    }
    await flight;
  }
  /** Text of a blob for diffs: null when the side is absent, undefined when too large or unavailable. */
  async function blobText(
    side: { hash: string; size: number } | null,
  ): Promise<string | null | undefined> {
    if (!side) return null;
    if (side.size > MAX_SIDE_BYTES) return undefined;
    try {
      await ensureBlob(side.hash);
      return new TextDecoder().decode(await readFile(s.blobs.path(side.hash)));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      if (isWaypointError(error) && ["not_found", "bucket_unavailable"].includes(error.code))
        return undefined;
      throw error;
    }
  }
  const diffs = new DiffCache();
  async function fileDiff(file: CompareFile, mode: "blocks" | "lines"): Promise<FileDiff> {
    const key = `${file.base?.hash ?? "-"}|${file.head?.hash ?? "-"}|${mode}|${file.mime}|${file.path}`;
    const cached = diffs.get(key);
    if (cached) return cached;
    // Large inputs are diffed in a worker with a time limit, never on the event loop.
    const result = await diffWorkers.diff({
      file,
      base: await blobText(file.base),
      head: await blobText(file.head),
      mode,
    });
    if (!result.truncated) diffs.set(key, result);
    return result;
  }
  /**
   * Syntax colours for a line diff's rows (see ViewerExtras). A file is coloured up to the same
   * limits as its text view; over them, or without a language, its rows stay plain for good. The
   * budget covers the blob reads too, and no failure here may cost the caller its diff. A caller
   * that has the head's text passes it.
   */
  async function highlightRows(
    file: CompareFile,
    rows: readonly LineDiffRow[],
    budgetMs: number,
    knownHead?: string,
  ): Promise<(string | null)[] | undefined> {
    const deadline = Date.now() + budgetMs;
    const colour = async () => {
      const language = sourceLanguage(file.mime);
      // Only removed lines come from the base.
      const base = rows.some((row) => row.op === "delete") ? file.base : null;
      const head = rows.some((row) => row.op === "equal" || row.op === "insert") ? file.head : null;
      if (!language || Math.max(base?.size ?? 0, head?.size ?? 0) > TEXT_LIMITS.highlightBytes)
        return [];
      if (budgetMs <= 0) return undefined;
      const [baseText, headText] = await Promise.all([blobText(base), knownHead ?? blobText(head)]);
      if (baseText === undefined || headText === undefined) return undefined;
      return diffWorkers.highlight({
        // Split as diffTextLines does, so the numbers agree with the line diff's.
        base: splitLines(baseText ?? ""),
        head: splitLines(headText ?? ""),
        rows,
        language,
        deadline,
      });
    };
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), Math.max(0, budgetMs));
    });
    try {
      return await Promise.race([colour(), late]);
    } catch (error) {
      console.error(`Syntax colours failed for ${file.path}: ${String(error)}`);
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }
  async function compareRevisions(id: string, baseId: string | undefined) {
    const head = await s.reads.revision(id);
    if (!head) throw new WaypointError("not_found", "Revision not found");
    const baseRef = baseId ?? head.parent_revision_id ?? undefined;
    const baseRevision = baseRef ? await s.reads.revision(baseRef) : undefined;
    if (baseRef && (!baseRevision || baseRevision.collection_id !== head.collection_id))
      throw new WaypointError("not_found", "Base revision not found in this collection");
    return {
      head,
      base: baseRevision,
      compare: compareManifests(baseRevision?.manifest ?? null, head.manifest),
    };
  }
  async function revisionSummary(id: string) {
    const { files: _files, ...rest } = await s.reads.getRevision(id);
    return rest;
  }
  app.onError((error, c) => {
    if (isWaypointError(error))
      return new Response(JSON.stringify(error.toBody()), {
        status: error.httpStatus,
        headers: { "content-type": "application/json" },
      });
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    return c.json(new WaypointError("internal_error", "Internal server error").toBody(), 500);
  });
  const base = new URL(s.reads.baseUrl);
  const port = s.port ?? 7410;
  const allowedOrigins = new Set([
    base.origin,
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
  ]);
  app.use("*", async (c, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method)) {
      const site = c.req.header("sec-fetch-site")?.toLowerCase();
      const origin = c.req.header("origin");
      if (
        site === "cross-site" ||
        site === "same-site" ||
        (origin !== undefined && !allowedOrigins.has(origin))
      )
        throw new WaypointError(
          "forbidden",
          "Cross-origin write rejected. Check that WAYPOINT_BASE_URL matches the browser origin, including the published port.",
        );
    }
    await next();
    // Viewer pages can't be framed by other sites (clickjacking their buttons). /raw is framed
    // by the viewer itself and the API isn't HTML, so both are left alone.
    if (
      !c.req.path.startsWith("/raw/") &&
      !c.req.path.startsWith("/api/") &&
      c.res.headers.get("content-type")?.toLowerCase().startsWith("text/html")
    ) {
      c.res.headers.set("Content-Security-Policy", "frame-ancestors 'self'");
      c.res.headers.set("X-Frame-Options", "SAMEORIGIN");
    }
  });
  app.use("/api/*", async (c, next) => {
    const length = Number(c.req.header("content-length") ?? 0);
    const max =
      c.req.path.startsWith("/api/blobs/") && c.req.method === "PUT"
        ? s.blobs.maxBlobBytes
        : s.ingest.maxRevisionBytes + 8 * 1024 * 1024;
    if (Number.isFinite(length) && length > max)
      throw new WaypointError(
        c.req.method === "PUT" ? "blob_too_large" : "revision_too_large",
        "Request body exceeds limit",
      );
    await next();
  });
  // Deploy health gates read `ok`; version and sha are for operators and upgrade checks.
  const build = s.build ?? buildInfo(undefined);
  app.get("/healthz", (c) => c.json({ ok: true, version: build.version, sha: build.sha }));
  const mcpMarkdown = () =>
    new Response(mcpNotes(s.reads.baseUrl), {
      headers: { "content-type": "text/markdown; charset=utf-8" },
    });
  app.get("/mcp.md", () => mcpMarkdown());
  // Browsers get the Connect an agent page; agents and curl keep the markdown. The body depends
  // on Accept, so caches must key on it.
  app.get("/mcp", async (c) => {
    const response = (c.req.header("accept") ?? "").includes("text/html")
      ? await mcpPage(s, c, (await serverBundle)?.hash.slice(0, 7) ?? null)
      : mcpMarkdown();
    response.headers.append("Vary", "Accept");
    return response;
  });
  app.get("/mcp/server.mjs", async (c) => {
    const loaded = await serverBundle;
    if (!loaded) return new Response("MCP server bundle not built", { status: 404 });
    const etag = `"sha256-${loaded.hash}"`;
    const headers = {
      "content-type": "text/javascript; charset=utf-8",
      etag,
      "x-waypoint-content-sha256": loaded.hash,
      "cache-control": "no-cache",
    };
    if (matchesEtag(c.req.header("if-none-match"), etag))
      return new Response(null, { status: 304, headers });
    return new Response(loaded.bytes, { headers });
  });
  app.get("/mcp/version", async (c) => {
    const [server, packageTarball, launcherCode] = await Promise.all([
      serverBundle,
      tarball,
      launcher,
    ]);
    if (!server || !packageTarball || !launcherCode)
      return new Response("MCP artifacts not built", { status: 404 });
    return c.json({
      server_sha256: server.hash,
      package_sha256: packageTarball.hash,
      launcher_sha256: launcherCode.hash,
      launcher_api: MCP_LAUNCHER_API,
    });
  });
  app.get("/mcp/skill/SKILL.md", async () => {
    const loaded = await skill;
    return loaded
      ? new Response(loaded.bytes, { headers: { "content-type": "text/markdown; charset=utf-8" } })
      : new Response("Skill not found", { status: 404 });
  });
  app.get("/mcp/:filename", async (c) => {
    const loaded = await tarball;
    if (!loaded) return new Response("MCP tarball not built", { status: 404 });
    const filename = c.req.param("filename");
    // Legacy URLs help machines that never installed; existing npx cache entries stay pinned until cleared or reconfigured.
    if (filename !== "waypoint-mcp.tgz" && !/^waypoint-mcp-[a-f0-9]{12}\.tgz$/.test(filename))
      return new Response("Not found", { status: 404 });
    const { bytes, hash } = loaded;
    const etag = `"sha256-${hash}"`;
    const headers = {
      "content-type": "application/octet-stream",
      "content-length": String(bytes.length),
      etag,
      "cache-control": "no-cache",
    };
    if (filename === "waypoint-mcp.tgz" && matchesEtag(c.req.header("if-none-match"), etag))
      return new Response(null, { status: 304, headers });
    return new Response(bytes, { headers });
  });
  app.post("/api/blobs/check", async (c) => {
    const body = validated(z.object({ hashes: z.array(z.string()) }), await parseJson(c));
    if (
      !Array.isArray(body.hashes) ||
      body.hashes.some((x) => typeof x !== "string" || !isContentHash(x))
    )
      throw new WaypointError("validation_failed", "hashes must be content hashes");
    const missing: string[] = [];
    // oxlint-disable-next-line eslint/no-await-in-loop -- One hash at a time, so a long list doesn't open many files at once.
    for (const hash of body.hashes) if (!(await s.blobs.has(hash))) missing.push(hash);
    return c.json({ missing });
  });
  app.put("/api/blobs/:hash", async (c) => {
    const hash = c.req.param("hash");
    if (!isContentHash(hash)) throw new WaypointError("validation_failed", "Invalid hash");
    if (!c.req.raw.body) throw new WaypointError("validation_failed", "Body required");
    const result = await s.blobs.put(Readable.fromWeb(c.req.raw.body), hash);
    return c.json(result);
  });
  async function validateMultipartMeta(
    meta: Record<string, unknown>,
    collectionId?: string,
  ): Promise<void> {
    if ("files" in meta)
      throw new WaypointError("validation_failed", "Multipart meta must not contain files");
    if (collectionId === undefined) {
      const request = createRequest({ ...meta, files: [] });
      if (request.head_path) validatePath(request.head_path);
      if (request.collection_id) {
        const existing = await s.reads.collection(request.collection_id);
        if (existing) {
          const first = (await s.reads.revisions(existing.id))[0];
          if (!request.revision_id || first?.id !== request.revision_id)
            throw new WaypointError("revision_conflict", "Collection ID already used");
          return;
        }
        validateClientId(request.collection_id, { prefix: "col", now: Date.now() });
      }
      if (request.revision_id) {
        if (await s.reads.revision(request.revision_id))
          throw new WaypointError("revision_conflict", "Revision ID already used");
        validateClientId(request.revision_id, { prefix: "rev", now: Date.now() });
      }
      return;
    }
    const request = addRequest(meta);
    const collection = await s.reads.collection(collectionId);
    if (!collection) throw new WaypointError("collection_not_found", "Collection not found");
    if (collection.deleted_at != null)
      throw new WaypointError("collection_deleted", "Collection is deleted");
    if (
      await s.queue.get("SELECT collection_id FROM pending_purges WHERE collection_id=?", [
        collectionId,
      ])
    )
      throw new WaypointError("collection_purged", "Collection is being purged");
    if (request.head_path) validatePath(request.head_path);
    for (const path of request.remove ?? []) validatePath(path);
    if (request.revision_id) {
      const retried = await s.reads.revision(request.revision_id);
      if (retried) {
        if (
          retried.collection_id === collectionId &&
          (request.parent_revision_id === undefined ||
            request.parent_revision_id === retried.parent_revision_id)
        )
          return;
        throw new WaypointError("revision_conflict", "Revision ID already used");
      }
    }
    let parentId = request.parent_revision_id;
    if (!parentId) {
      const revisions = await s.reads.revisions(collectionId);
      const newest = revisions.at(-1);
      if (newest?.sync_state === "failed")
        throw new WaypointError("parent_failed", "Newest revision failed", {
          revision_id: newest.id,
        });
      parentId = (await s.reads.latest(collectionId))?.id;
    }
    if (parentId) {
      const parent = await s.reads.revision(parentId);
      if (!parent || parent.collection_id !== collectionId)
        throw new WaypointError("parent_not_found", "Parent revision not found", {
          revision_id: parentId,
        });
      if (parent.sync_state === "failed")
        throw new WaypointError("parent_failed", "Parent revision failed", {
          revision_id: parentId,
        });
    }
    if (request.revision_id)
      validateClientId(request.revision_id, {
        prefix: "rev",
        now: Date.now(),
        ...(parentId ? { parentId } : {}),
      });
  }
  async function writeBody(c: Context, collectionId?: string): Promise<Record<string, unknown>> {
    const type = c.req.header("content-type") ?? "";
    if (type.startsWith("multipart/form-data"))
      return parseMultipart(
        c.req.raw,
        s.blobs,
        {
          maxFiles: s.ingest.maxFiles,
          maxRevisionBytes: s.ingest.maxRevisionBytes,
        },
        (meta) => validateMultipartMeta(meta, collectionId),
      );
    return validated(z.record(z.string(), z.unknown()), await parseJson(c));
  }
  app.post("/api/collections", async (c) => {
    const result = await s.ingest.create(createRequest(await writeBody(c)));
    s.reads.notifyRevision(result.collection_id);
    return c.json(result);
  });
  app.post("/api/collections/:id/revisions", async (c) => {
    const result = await s.ingest.add(
      c.req.param("id"),
      addRequest(await writeBody(c, c.req.param("id"))),
    );
    s.reads.notifyRevision(result.collection_id);
    return c.json(result);
  });
  app.get("/api/collections", async (c) => {
    const params = c.req.query();
    let metadata: Record<string, unknown> | undefined;
    if (params.metadata !== undefined) {
      try {
        const parsed: unknown = JSON.parse(params.metadata);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
        metadata = z.record(z.string(), z.unknown()).parse(parsed);
      } catch {
        throw new WaypointError("validation_failed", "Invalid metadata filter");
      }
    }
    const updated = params.updated_after;
    if (
      updated !== undefined &&
      !/^\d+$/.test(updated) &&
      !z.iso.datetime({ offset: true }).safeParse(updated).success &&
      !z.iso.date().safeParse(updated).success
    )
      throw new WaypointError("validation_failed", "Invalid updated_after");
    const updatedAfter =
      updated === undefined
        ? undefined
        : /^\d+$/.test(updated)
          ? Number(updated)
          : Date.parse(updated);
    if (updatedAfter !== undefined && (!Number.isSafeInteger(updatedAfter) || updatedAfter < 0))
      throw new WaypointError("validation_failed", "Invalid updated_after");
    const sort = params.sort;
    if (sort !== undefined && sort !== "updated" && sort !== "created")
      throw new WaypointError("validation_failed", "Invalid sort");
    return c.json(
      await s.reads.searchCollections({
        query: params.query,
        metadata,
        updated_after: updatedAfter,
        sort,
        limit: params.limit === undefined ? undefined : Number(params.limit),
        cursor: params.cursor,
        include_deleted: params.include_deleted === "true" || params.include_deleted === "1",
      }),
    );
  });
  app.get("/api/collections/:id", async (c) => {
    const input = c.req.param("id");
    const id = input.startsWith("col_") ? input : (await s.reads.collectionByPublicId(input))?.id;
    if (!id) throw new WaypointError("collection_not_found", "Collection not found");
    const detail = await s.reads.getCollection(id, c.req.query("revision_id"));
    if (c.req.query("include_head") !== "1") return c.json(detail);
    const headPath = detail.revision?.head_path;
    const file = detail.revision?.files.find((entry) => entry.path === headPath);
    if (!file || !headPath) return c.json({ ...detail, head: null });
    if (!isTextMime(file.mime))
      return c.json({
        ...detail,
        head: { path: headPath, mime: file.mime, text: null, truncated: false, url: file.url },
      });
    try {
      await ensureBlob(file.hash);
    } catch (error) {
      if (!(
        isWaypointError(error) &&
        (error.code === "not_found" || error.code === "blob_missing")
      ))
        throw error;
      return c.json({
        ...detail,
        head: {
          path: headPath,
          mime: file.mime,
          text: null,
          truncated: false,
          url: file.url,
          unavailable: true,
        },
      });
    }
    const max = 64 * 1024;
    let handle;
    try {
      handle = await open(s.blobs.path(file.hash), "r");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      return c.json({
        ...detail,
        head: {
          path: headPath,
          mime: file.mime,
          text: null,
          truncated: false,
          url: file.url,
          unavailable: true,
        },
      });
    }
    const bytes = Buffer.alloc(max + 1);
    let count = 0;
    try {
      while (count < bytes.length) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Reads the file in order until the buffer is full.
        const read = await handle.read(bytes, count, bytes.length - count, count);
        if (!read.bytesRead) break;
        count += read.bytesRead;
      }
    } finally {
      await handle.close();
    }
    const truncated = count > max;
    let end = Math.min(count, max);
    if (truncated) {
      for (let trim = 0; trim < 4; trim++) {
        try {
          new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, end));
          break;
        } catch {
          end--;
        }
      }
    }
    const text = new TextDecoder().decode(bytes.subarray(0, end));
    return c.json({
      ...detail,
      head: { path: headPath, mime: file.mime, text, truncated, url: file.url },
    });
  });
  app.patch("/api/collections/:id", async (c) => {
    const id = c.req.param("id");
    const body = validated(
      z.object({
        title: z.string().min(1).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
      await parseJson(c),
    );
    if (body.title === undefined && body.metadata === undefined)
      throw new WaypointError("validation_failed", "No changes supplied");
    return c.json(
      await s.ingest.withCollectionLock(id, async () => {
        const row = await s.reads.collection(id);
        if (!row) throw new WaypointError("collection_not_found", "Collection not found");
        if (await s.queue.get("SELECT 1 FROM pending_purges WHERE collection_id=?", [id]))
          throw new WaypointError("conflict", "Collection purge is queued");
        const pending = await s.queue.get("SELECT id FROM pending_collections WHERE id=?", [id]);
        if (!pending)
          await s.queue.run(
            "INSERT OR REPLACE INTO pending_snapshots (collection_id,requested_at) VALUES (?,?)",
            [id, Date.now()],
          );
        const db = pending ? s.queue : s.waypoint;
        const table = pending ? "pending_collections" : "collections";
        const result = await db.run(`UPDATE ${table} SET title=?,metadata=? WHERE id=?`, [
          body.title ?? row.title,
          JSON.stringify(body.metadata ?? JSON.parse(row.metadata)),
          id,
        ]);
        if (!result.changes)
          throw new WaypointError("collection_not_found", "Collection not found");
        s.ingest.committer.wake();
        return s.reads.getCollection(id);
      }),
    );
  });
  app.delete("/api/collections/:id", async (c) => {
    const id = c.req.param("id");
    return c.json(
      await s.ingest.withCollectionLock(id, async () => {
        const row = await s.reads.collection(id);
        if (!row) throw new WaypointError("collection_not_found", "Collection not found");
        if (await s.queue.get("SELECT 1 FROM pending_purges WHERE collection_id=?", [id]))
          throw new WaypointError("conflict", "Collection purge is queued");
        const pending = await s.queue.get("SELECT id FROM pending_collections WHERE id=?", [id]);
        if (pending) {
          const result = await s.queue.run(
            "UPDATE pending_collections SET deleted_at=COALESCE(deleted_at,?) WHERE id=?",
            [Date.now(), id],
          );
          if (!result.changes)
            throw new WaypointError("collection_not_found", "Collection not found");
        } else {
          await s.queue.run(
            "INSERT OR REPLACE INTO pending_snapshots (collection_id,requested_at) VALUES (?,?)",
            [id, Date.now()],
          );
          await s.waypoint.run(
            "INSERT OR IGNORE INTO collection_tombstones (collection_id,deleted_at) VALUES (?,?)",
            [id, Date.now()],
          );
        }
        s.ingest.committer.wake();
        return s.reads.getCollection(id);
      }),
    );
  });
  app.post("/api/collections/:id/undelete", async (c) => {
    const id = c.req.param("id");
    return c.json(
      await s.ingest.withCollectionLock(id, async () => {
        const row = await s.reads.collection(id);
        if (!row) throw new WaypointError("collection_not_found", "Collection not found");
        if (row.deleted_at == null)
          throw new WaypointError("conflict", "Collection is not deleted");
        if (await s.queue.get("SELECT 1 FROM pending_purges WHERE collection_id=?", [id]))
          throw new WaypointError("collection_purged", "Collection is being purged");
        const pending = await s.queue.get("SELECT id FROM pending_collections WHERE id=?", [id]);
        if (pending) {
          const result = await s.queue.run(
            "UPDATE pending_collections SET deleted_at=NULL WHERE id=?",
            [id],
          );
          if (!result.changes)
            throw new WaypointError("collection_not_found", "Collection not found");
        } else {
          await s.queue.run(
            "INSERT OR REPLACE INTO pending_snapshots (collection_id,requested_at) VALUES (?,?)",
            [id, Date.now()],
          );
          const result = await s.waypoint.run(
            "DELETE FROM collection_tombstones WHERE collection_id=?",
            [id],
          );
          if (!result.changes) throw new WaypointError("conflict", "Collection is not deleted");
        }
        s.ingest.committer.wake();
        // Back from Trash: its stale renditions are re-rendered first.
        s.backfill?.collectionChanged(id, { front: true });
        return s.reads.getCollection(id);
      }),
    );
  });
  app.post("/api/collections/:id/share-links", async (c) => {
    const sharing = requireSharing(s);
    const id = c.req.param("id");
    const body = validated(
      z.object({
        revision_id: z.string().optional(),
        label: z.string().max(200).nullable().optional(),
        expires_at: z.number().int().positive().nullable().optional(),
      }),
      await parseJson(c),
    );
    return c.json(
      await s.ingest.withCollectionLock(id, async () => {
        const collection = await s.reads.collection(id);
        if (!collection) throw new WaypointError("collection_not_found", "Collection not found");
        if (collection.deleted_at != null)
          throw new WaypointError("collection_deleted", "Collection is deleted");
        if (await s.queue.get("SELECT 1 FROM pending_purges WHERE collection_id=?", [id]))
          throw new WaypointError("collection_purged", "Collection is being purged");
        if (body.revision_id) {
          const revision = await s.reads.revision(body.revision_id);
          if (!revision || revision.collection_id !== id)
            throw new WaypointError("validation_failed", "Revision does not belong to collection");
          if (revision.sync_state === "failed")
            throw new WaypointError("validation_failed", "Failed revision cannot be shared");
        } else if (!(await s.reads.latest(id))) {
          throw new WaypointError("validation_failed", "No successful revision to share");
        }
        if (body.expires_at != null && body.expires_at <= Date.now())
          throw new WaypointError("validation_failed", "Expiry must be in the future");
        const linkId = newId("shl");
        const token = await deriveShareToken(sharing.key, linkId);
        const row: ShareRow = {
          id: linkId,
          collection_id: id,
          revision_id: body.revision_id ?? null,
          label: body.label ?? null,
          expires_at: body.expires_at ?? null,
          revoked_at: null,
          created_at: Date.now(),
        };
        await s.queue.run(
          "INSERT OR REPLACE INTO pending_snapshots (collection_id,requested_at) VALUES (?,?)",
          [id, Date.now()],
        );
        await s.waypoint.run(
          "INSERT INTO share_links (id,token_hash,collection_id,revision_id,label,expires_at,revoked_at,created_at) VALUES (?,?,?,?,?,?,?,?)",
          [
            row.id,
            await hashShareToken(token),
            id,
            row.revision_id,
            row.label,
            row.expires_at,
            null,
            row.created_at,
          ],
        );
        s.ingest.committer.wake();
        s.syncLoop?.triggerPush();
        const target = row.revision_id
          ? await s.reads.revision(row.revision_id)
          : await s.reads.latest(id);
        if (row.revision_id && !target)
          throw new WaypointError("internal_error", "Pinned revision missing");
        // The same stable, path-less URL every share-link response reports for this link.
        const url = shareShellUrl(
          sharing.base,
          token,
          collection.public_id,
          row.revision_id ? target?.public_id : undefined,
        );
        const [view] = await shareViews(s, [row]);
        if (!view) throw new WaypointError("internal_error", "Share link view missing");
        return { share_link: { ...withoutCollection(view), url }, url, token };
      }),
      201,
    );
  });
  app.get("/api/collections/:id/share-links", async (c) => {
    requireLinks(s);
    const id = c.req.param("id");
    if (!(await s.reads.collection(id)))
      throw new WaypointError("collection_not_found", "Collection not found");
    return c.json({ share_links: (await collectionLinks(s, id)).map(withoutCollection) });
  });
  // B3: links across collections, newest first, a page at a time, optionally one status
  // (active is live only, OW-05). `limit` defaults to 50, at most 200; `cursor` is next_cursor.
  app.get("/api/share-links", async (c) => {
    requireLinks(s);
    const raw = c.req.query("state");
    const states: readonly LinkFilter[] = ["active", "paused", "waiting", "expired", "revoked"];
    const state = states.find((value) => value === raw);
    if (raw !== undefined && !state)
      throw new WaypointError("validation_failed", "Invalid state filter");
    const limitText = c.req.query("limit");
    const limit = limitText === undefined ? API_LINKS_DEFAULT : Number(limitText);
    if (!/^\d+$/u.test(limitText ?? "1") || limit < 1 || limit > API_LINKS_MAX)
      throw new WaypointError(
        "validation_failed",
        `limit must be an integer from 1 to ${API_LINKS_MAX}`,
      );
    const page = await listLinks(s, { filter: state, cursor: c.req.query("cursor"), limit });
    return c.json({ share_links: page.views, next_cursor: page.next });
  });
  app.get("/api/share-links/:id", async (c) => {
    requireLinks(s);
    const row = await s.waypoint.get<ShareRow>(
      `SELECT ${SHARE_COLUMNS} FROM share_links WHERE id=?`,
      [c.req.param("id")],
    );
    const [view] = await shareViews(s, row ? [row] : []);
    if (!view) throw new WaypointError("not_found", "Share link not found");
    return c.json({ share_link: withoutCollection(view) });
  });
  // The link's public URL, recomputed from its ID (D50). Links created before deterministic
  // tokens, or under another key, have none (URL_UNAVAILABLE).
  app.get("/api/share-links/:id/url", async (c) => {
    requireSharing(s);
    const row = await s.waypoint.get<ShareRow>(
      `SELECT ${SHARE_COLUMNS} FROM share_links WHERE id=?`,
      [c.req.param("id")],
    );
    const [view] = await shareViews(s, row ? [row] : []);
    if (!view) throw new WaypointError("not_found", "Share link not found");
    if (!view.url) throw new WaypointError("conflict", URL_UNAVAILABLE);
    return c.json({ url: view.url });
  });
  app.post("/api/share-links/revoke-all", async (c) => {
    requireLinks(s);
    await parseJson(c);
    if ((c.req.query("state") ?? "active") !== "active")
      throw new WaypointError("validation_failed", "Only state=active can be revoked in bulk");
    // Live links only (OW-05): expired, paused and waiting links are left as they are.
    const live = liveLinkWhere(Date.now(), await trashedPendingIds(s));
    const rows = await s.waypoint.all<{ id: string; collection_id: string }>(
      `SELECT s.id,s.collection_id FROM share_links s WHERE ${live.sql} ORDER BY s.collection_id,s.id`,
      live.args,
    );
    const byCollection = new Map<string, string[]>();
    for (const row of rows) {
      const ids = byCollection.get(row.collection_id) ?? [];
      ids.push(row.id);
      byCollection.set(row.collection_id, ids);
    }
    let revoked = 0;
    await inSeries(byCollection, async ([id, ids]) => {
      revoked += await revokeLinks(s, id, ids);
    });
    return c.json({ revoked });
  });
  app.post("/api/collections/:id/share-links/revoke-all", async (c) => {
    requireLinks(s);
    await parseJson(c);
    const id = c.req.param("id");
    if (!(await s.reads.collection(id)))
      throw new WaypointError("collection_not_found", "Collection not found");
    return c.json({ revoked: await revokeAll(s, id) });
  });
  app.post("/api/share-links/:id/extend", async (c) => {
    requireLinks(s);
    const body = validated(
      z.object({ expires_at: z.number().int().positive() }),
      await parseJson(c),
    );
    return c.json({
      share_link: withoutCollection(await extendLink(s, c.req.param("id"), body.expires_at)),
    });
  });
  app.post("/api/share-links/:id/revoke", async (c) => {
    requireLinks(s);
    await parseJson(c);
    const id = c.req.param("id");
    const found = await s.waypoint.get<ShareRow>(
      `SELECT ${SHARE_COLUMNS} FROM share_links WHERE id=?`,
      [id],
    );
    if (!found) throw new WaypointError("not_found", "Share link not found");
    await s.ingest.withCollectionLock(found.collection_id, async () => {
      const row = await s.waypoint.get<ShareRow>(
        `SELECT ${SHARE_COLUMNS} FROM share_links WHERE id=?`,
        [id],
      );
      if (!row) throw new WaypointError("not_found", "Share link not found");
      if (row.revoked_at === null) {
        await s.queue.run(
          "INSERT OR REPLACE INTO pending_snapshots (collection_id,requested_at) VALUES (?,?)",
          [row.collection_id, Date.now()],
        );
        await s.waypoint.run(
          "UPDATE share_links SET revoked_at=? WHERE id=? AND revoked_at IS NULL",
          [Date.now(), id],
        );
        s.ingest.committer.wake();
        s.syncLoop?.triggerPush();
      }
    });
    const current = await s.waypoint.get<ShareRow>(
      `SELECT ${SHARE_COLUMNS} FROM share_links WHERE id=?`,
      [id],
    );
    const [view] = await shareViews(s, current ? [current] : []);
    if (!view) throw new WaypointError("not_found", "Share link not found");
    return c.json(withoutCollection(view));
  });
  app.post("/api/collections/:id/purge", async (c) => {
    const id = c.req.param("id");
    const body = validated(z.object({ confirm: z.string() }), await parseJson(c));
    if (body.confirm !== id)
      throw new WaypointError("validation_failed", "Purge confirmation must match collection ID");
    return c.json(
      await s.ingest.withCollectionLock(id, async () => {
        const row = await s.reads.collection(id);
        if (!row) throw new WaypointError("collection_not_found", "Collection not found");
        const pending = await s.queue.get("SELECT id FROM pending_collections WHERE id=?", [id]);
        if (pending) {
          const unused = await s.queue.transaction(async (tx) => {
            const revisions = await tx.all<{ id: string }>(
              "SELECT id FROM pending_revisions WHERE collection_id=?",
              [id],
            );
            for (const revision of revisions)
              // oxlint-disable-next-line eslint/no-await-in-loop -- One transaction; its statements run in order.
              await tx.run(
                "INSERT INTO pending_r2_deletes (key,requested_at) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET next_attempt_at=NULL,last_error=NULL",
                [`manifests/${revision.id}.json`, Date.now()],
              );
            await tx.run(
              "INSERT INTO pending_r2_deletes (key,requested_at) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET next_attempt_at=NULL,last_error=NULL",
              [`collections/${id}.json`, Date.now()],
            );
            await tx.run("DELETE FROM pending_revisions WHERE collection_id=?", [id]);
            await tx.run("DELETE FROM pending_snapshots WHERE collection_id=?", [id]);
            const result = await tx.run("DELETE FROM pending_collections WHERE id=?", [id]);
            if (!result.changes)
              throw new WaypointError("collection_not_found", "Collection not found");
            return prunePendingStorage(tx, s.waypoint);
          });
          await s.ingest.withGcExclusive(() => deleteUnusedBlobs(s, unused));
          await s.waypoint.run("DELETE FROM share_links WHERE collection_id=?", [id]);
          s.syncLoop?.triggerPush();
          s.ingest.committer.wake();
          return { purged: true };
        }
        // Revoke public access as soon as the purge is accepted, even if bucket
        // deletion retries for days. The snapshot is queued before the DB edit.
        await s.queue.run(
          "INSERT OR REPLACE INTO pending_snapshots (collection_id,requested_at) VALUES (?,?)",
          [id, Date.now()],
        );
        await s.waypoint.run(
          "UPDATE share_links SET revoked_at=? WHERE collection_id=? AND revoked_at IS NULL",
          [Date.now(), id],
        );
        s.syncLoop?.triggerPush();
        // The title and public ID let the viewer name the purge after its rows are gone.
        await s.queue.run(
          "INSERT INTO pending_purges (collection_id,requested_at,step,title,public_id) VALUES (?,?,0,?,?) ON CONFLICT(collection_id) DO UPDATE SET next_attempt_at=NULL,last_error=NULL,title=COALESCE(title,excluded.title),public_id=COALESCE(public_id,excluded.public_id)",
          [id, Date.now(), row.title, row.public_id],
        );
        s.ingest.committer.wake();
        return { queued: true };
      }),
      202,
    );
  });
  app.get("/api/collections/:id/revisions", async (c) => {
    const input = c.req.param("id");
    const id = input.startsWith("col_") ? input : (await s.reads.collectionByPublicId(input))?.id;
    if (!id) throw new WaypointError("collection_not_found", "Collection not found");
    if (!(await s.reads.collection(id)))
      throw new WaypointError("collection_not_found", "Collection not found");
    const after = c.req.query("after");
    // Change counts read every file of every revision, so they're opt-in (`?changes=1`).
    if (!after)
      return c.json(
        await s.reads.listRevisions(id, {
          changes: ["1", "true"].includes(c.req.query("changes") ?? ""),
        }),
      );
    const seconds = Number(c.req.query("wait") ?? 0);
    if (!Number.isFinite(seconds)) throw new WaypointError("validation_failed", "Invalid wait");
    const waitSeconds = Math.max(0, Math.min(seconds, 50));
    const list = async () => {
      const revisions = (await s.reads.listRevisions(id)).revisions;
      if (!revisions.some((revision) => revision.id === after))
        throw new WaypointError("not_found", "Revision does not belong to collection");
      return revisions.filter((revision) => revision.id > after);
    };
    if (waitSeconds === 0) {
      const revisions = await list();
      return c.json({ changed: revisions.length > 0, revisions });
    }
    let notified = false;
    let wake: (() => void) | undefined;
    const onRevision = (changedId: string) => {
      if (changedId === id) {
        notified = true;
        wake?.();
      }
    };
    const onAbort = () => wake?.();
    revisionEvents.on("revision", onRevision);
    c.req.raw.signal.addEventListener("abort", onAbort);
    s.shutdownSignal?.addEventListener("abort", onAbort);
    let counted = false;
    let watcher: number | undefined;
    try {
      let revisions = await list();
      if (notified && !revisions.length) {
        notified = false;
        revisions = await list();
      }
      if (revisions.length || c.req.raw.signal.aborted || s.shutdownSignal?.aborted)
        return c.json({ changed: revisions.length > 0, revisions });
      if (waiters >= 200) {
        c.header("Retry-After", "2");
        return c.json(
          { error: { code: "unavailable", message: "Too many revision waiters", details: {} } },
          503,
        );
      }
      waiters++;
      counted = true;
      const header = c.req.header("x-waypoint-client") ?? "";
      watcher = ++watcherSeq;
      watchers.set(watcher, {
        collection_id: id,
        after,
        since: Date.now(),
        client: /^[\w.@+-]{1,60}\/[\w.@+-]{1,60}$/.test(header) ? header : null,
      });
      const deadline = Date.now() + waitSeconds * 1000;
      while (
        !revisions.length &&
        Date.now() < deadline &&
        !c.req.raw.signal.aborted &&
        !s.shutdownSignal?.aborted
      ) {
        if (notified) {
          notified = false;
          // oxlint-disable-next-line eslint/no-await-in-loop -- Waits for a wake or the deadline, then checks again.
          revisions = await list();
          continue;
        }
        // oxlint-disable-next-line eslint/no-await-in-loop -- Waits for a wake or the deadline, then checks again.
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, Math.min(2000, deadline - Date.now()));
          function done() {
            clearTimeout(timer);
            if (wake === done) wake = undefined;
            resolve();
          }
          wake = done;
          if (notified || c.req.raw.signal.aborted || s.shutdownSignal?.aborted) done();
        });
        // oxlint-disable-next-line eslint/no-await-in-loop -- Waits for a wake or the deadline, then checks again.
        if (!c.req.raw.signal.aborted && !s.shutdownSignal?.aborted) revisions = await list();
      }
      return c.json({ changed: revisions.length > 0, revisions });
    } finally {
      if (counted) waiters--;
      if (watcher !== undefined) watchers.delete(watcher);
      revisionEvents.off("revision", onRevision);
      c.req.raw.signal.removeEventListener("abort", onAbort);
      s.shutdownSignal?.removeEventListener("abort", onAbort);
    }
  });
  app.get("/api/revisions/:id", async (c) => c.json(await s.reads.getRevision(c.req.param("id"))));
  // B1: manifest-level compare; base defaults to the parent.
  app.get("/api/revisions/:id/compare", async (c) => {
    const {
      head,
      base: baseRevision,
      compare,
    } = await compareRevisions(c.req.param("id"), c.req.query("base"));
    return c.json({
      base: baseRevision ? await revisionSummary(baseRevision.id) : null,
      head: await revisionSummary(head.id),
      ...compare,
    });
  });
  // B1: per-file diff. mode=blocks (Markdown) or lines.
  app.get("/api/revisions/:id/compare/*", async (c) => {
    const url = new URL(c.req.raw.url);
    const encoded = url.pathname.split("/compare/").slice(1).join("/compare/");
    if (/%(?:2f|5c)/i.test(encoded))
      throw new WaypointError("path_invalid", "Encoded separator in file path");
    let path: string;
    try {
      path = validatePath(decodeURIComponent(encoded));
    } catch {
      throw new WaypointError("path_invalid", "Invalid file path");
    }
    const mode = c.req.query("mode") === "lines" ? "lines" : "blocks";
    const { head, compare } = await compareRevisions(c.req.param("id"), c.req.query("base"));
    const file = compare.files.find((item) => item.path === path);
    if (!file) throw new WaypointError("not_found", "File not in either revision");
    if (c.req.query("format") === "html") {
      if (mode === "lines") {
        // An opened source-view hunk: head lines [from, to), numbered from base line bfrom. The
        // range is checked before the blob is read.
        const from = Number(c.req.query("from"));
        const to = Number(c.req.query("to"));
        const bfrom = Number(c.req.query("bfrom"));
        if (
          !Number.isSafeInteger(from) ||
          !Number.isSafeInteger(to) ||
          !Number.isSafeInteger(bfrom) ||
          from < 1 ||
          bfrom < 1 ||
          to <= from ||
          to - from > FOLD_LINE_LIMIT
        )
          throw new WaypointError("validation_failed", "Invalid line range");
        if (!file.head) throw new WaypointError("not_found", "File not in this revision");
        const text = await blobText(file.head);
        if (typeof text !== "string")
          throw new WaypointError("validation_failed", "This file is too large to show");
        // Split as diffTextLines does, so the numbers agree with the line diff's.
        const lines = splitLines(text);
        if (to - 1 > lines.length)
          throw new WaypointError("validation_failed", "Invalid line range");
        const rows = lines.slice(from - 1, to - 1).map((line, at) => ({
          op: "equal" as const,
          base: bfrom + at,
          head: from + at,
          text: line,
        }));
        const coloured = await highlightRows(file, rows, HIGHLIGHT_TIME_BUDGET_MS, text);
        // Late colours may be ready next time: don't keep the plain lines.
        return c.html(foldLinesFragment(rows, coloured), 200, {
          "cache-control": coloured ? "private, max-age=3600" : "no-store",
        });
      }
      // A folded run of the Changes page, rendered: blocks [from, to) of the block diff.
      const diff = await fileDiff(file, "blocks");
      const from = Number(c.req.query("from"));
      const to = Number(c.req.query("to"));
      if (
        diff.truncated ||
        !Number.isSafeInteger(from) ||
        !Number.isSafeInteger(to) ||
        from < 0 ||
        to <= from ||
        to - from > FOLD_LOAD_LIMIT ||
        to > unitCount(diff.ops)
      )
        throw new WaypointError("validation_failed", "Invalid block range");
      // Relative links resolve into the head revision, so the same content in two revisions
      // renders differently: the cache key includes the root.
      const collection = await s.reads.collection(head.collection_id);
      if (!collection) throw new WaypointError("not_found", "Collection not found");
      const links = fragmentLinks(collection.public_id, head.public_id, file.path);
      const html = await foldFragment(
        diff,
        from,
        to,
        (sources) => diffWorkers.fragments(sources, links),
        `${file.base?.hash ?? "-"}|${file.head?.hash ?? "-"}|${file.path}|${links.root}`,
      );
      return c.html(html, 200, { "cache-control": "private, max-age=3600" });
    }
    const { ops: _ops, ...diff } = await fileDiff(file, mode);
    return c.json(diff);
  });
  async function serve(
    id: string,
    path: string,
    source: boolean,
    ifNoneMatch?: string,
    mode: "api" | "raw" | "download" = "api",
  ): Promise<Response> {
    if (/%(?:2f|5c)/i.test(path))
      throw new WaypointError("path_invalid", "Encoded separator in file path");
    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      throw new WaypointError("path_invalid", "Malformed file path encoding");
    }
    const filePath = validatePath(decoded);
    const entry = await s.reads.file(id, filePath);
    // The raw route substitutes each type's rendition (rendererFor); the API only markdown's. A
    // download (RX-06) and `?source` are always the stored file under its original type.
    const renderer =
      source || mode === "download"
        ? null
        : mode === "raw"
          ? rendererFor(entry.mime)
          : entry.mime === "text/markdown"
            ? "markdown"
            : null;
    const rendition = renderer ? await s.reads.rendition(entry.hash, renderer) : undefined;
    // An older rendition (or none) is served as it is: the writer never renders on request. The
    // background rerender does this source next (T0); noting it never delays or fails the request.
    if (renderer)
      try {
        s.backfill?.promote(entry.hash, renderer, rendition?.version ?? null);
      } catch (error) {
        console.error(
          `Rerender promote failed for ${entry.hash}: ${error instanceof Error ? error.message : "unknown error"}`,
        );
      }
    if (rendition)
      try {
        await ensureBlob(rendition.hash);
      } catch (error) {
        console.error(
          `Rendition fetch failed for ${rendition.hash}: ${error instanceof Error ? error.message : "unknown error"}`,
        );
      }
    const availableRendition =
      rendition && (await s.blobs.has(rendition.hash)) ? rendition : undefined;
    const served = availableRendition
      ? {
          hash: availableRendition.hash,
          mime: availableRendition.mime,
          size: await s.blobs.size(availableRendition.hash),
        }
      : entry;
    await ensureBlob(served.hash);
    if (!(await s.blobs.has(served.hash)))
      throw new WaypointError("not_found", "Blob is unavailable locally");
    const mime =
      mode === "raw"
        ? rawContentType(served.mime)
        : isTextMime(served.mime)
          ? `${served.mime}; charset=utf-8`
          : served.mime;
    const changeable = renderer !== null;
    const headers = new Headers({
      "content-type": mime,
      "x-content-type-options": "nosniff",
      "cache-control": changeable ? "no-cache" : "public, max-age=31536000, immutable",
    });
    if (mode === "download") headers.set("content-disposition", attachmentDisposition(filePath));
    if (changeable) {
      const etag = `"${served.hash}"`;
      headers.set("etag", etag);
      if (
        ifNoneMatch
          ?.split(",")
          .some((candidate) => [etag, `W/${etag}`, "*"].includes(candidate.trim()))
      )
        return new Response(null, { status: 304, headers });
    }
    headers.set("content-length", String(served.size));
    return new Response(Readable.toWeb(s.blobs.open(served.hash)), {
      headers,
    });
  }
  app.get("/api/revisions/:id/files/*", async (c) =>
    serve(
      c.req.param("id"),
      new URL(c.req.raw.url).pathname.split("/files/").slice(1).join("/files/"),
      new URL(c.req.raw.url).searchParams.has("source"),
      c.req.header("if-none-match"),
    ),
  );
  app.post("/api/resolve", async (c) => {
    const body = validated(z.object({ url: z.string() }), await parseJson(c));
    if (typeof body.url !== "string") throw new WaypointError("validation_failed", "url required");
    return c.json(await s.reads.resolve(body.url));
  });
  app.get("/raw/r/:publicId/*", async (c) => {
    const publicId = c.req.param("publicId").toLowerCase();
    const row =
      (await s.queue.get<{ id: string }>("SELECT id FROM pending_revisions WHERE public_id=?", [
        publicId,
      ])) ??
      (await s.waypoint.get<{ id: string }>("SELECT id FROM revisions WHERE public_id=?", [
        publicId,
      ]));
    if (!row) throw new WaypointError("not_found", "Revision not found");
    const pathname = new URL(c.req.raw.url).pathname;
    const prefix = `/raw/r/${c.req.param("publicId")}/`;
    return serve(
      row.id,
      pathname.startsWith(prefix) ? pathname.slice(prefix.length) : "",
      new URL(c.req.raw.url).searchParams.has("source"),
      c.req.header("if-none-match"),
      new URL(c.req.raw.url).searchParams.has("download") ? "download" : "raw",
    );
  });
  app.get("/api/status", async (c) => c.json(await getStatus(s)));
  // Ends the background rerender's post-start delay. Same-origin only, like every write (the guard above).
  app.post("/api/rerender/start", async (c) => {
    if (!s.backfill) throw new WaypointError("conflict", "This writer has no background rerender");
    if (s.backfill.status(0).mode !== "auto")
      throw new WaypointError("conflict", "Automatic re-rendering is off (WAYPOINT_RERENDER=off)");
    const standalone = (await s.queue.get<{ n: number }>(RERENDER_PENDING_SQL))?.n ?? 0;
    s.backfill.startNow();
    return c.json(s.backfill.status(standalone));
  });
  app.get("/api/facets", async (c) => c.json(await s.reads.facets()));
  app.get("/api/watchers", (c) => c.json({ watchers: [...watchers.values()] }));
  // Every failed revision at once (or one collection's), a collection at a time under its lock. One
  // that stopped being failed since the list was read (a retry or drop elsewhere) is left as it is.
  app.post("/api/queue/retry-failed", async (c) => {
    const body = validated(z.object({ collection_id: z.string().optional() }), await parseJson(c));
    const rows = await s.queue.all<{ id: string; collection_id: string }>(
      `SELECT id,collection_id FROM pending_revisions WHERE state='failed'${body.collection_id ? " AND collection_id=?" : ""} ORDER BY collection_id,id`,
      body.collection_id ? [body.collection_id] : [],
    );
    const byCollection = new Map<string, string[]>();
    for (const row of rows) {
      const ids = byCollection.get(row.collection_id) ?? [];
      ids.push(row.id);
      byCollection.set(row.collection_id, ids);
    }
    const retried: string[] = [];
    await inSeries(byCollection, async ([collectionId, ids]) => {
      await s.ingest.withCollectionLock(collectionId, async () => {
        retried.push(...(await requeueFailed(s, collectionId, ids)));
      });
    });
    return c.json({ retried });
  });
  app.post("/api/queue/:revision_id/retry", async (c) => {
    const id = c.req.param("revision_id");
    const root = await s.queue.get<{ collection_id: string }>(
      "SELECT collection_id FROM pending_revisions WHERE id=?",
      [id],
    );
    if (!root) throw new WaypointError("not_found", "Queue revision not found");
    return c.json(
      await s.ingest.withCollectionLock(root.collection_id, async () => {
        const current = await s.queue.get<{ state: string }>(
          "SELECT state FROM pending_revisions WHERE id=?",
          [id],
        );
        if (!current) throw new WaypointError("not_found", "Queue revision not found");
        if (current.state !== "failed")
          throw new WaypointError("conflict", "Revision is not failed");
        const descendants = await descendantsOf(s.queue, id);
        return { retried: await requeueFailed(s, root.collection_id, descendants) };
      }),
    );
  });
  // B7: lets a Drop confirmation name every revision the drop removes.
  app.get("/api/queue/:revision_id/descendants", async (c) => {
    const id = c.req.param("revision_id");
    const root = await s.queue.get<{ collection_id: string }>(
      "SELECT collection_id FROM pending_revisions WHERE id=?",
      [id],
    );
    if (!root) throw new WaypointError("not_found", "Queue revision not found");
    const ids = await descendantsOf(s.queue, id);
    const numbers = new Map(
      (await s.reads.revisions(root.collection_id)).map((row) => [row.id, row.display_number]),
    );
    return c.json({ ids, display_numbers: ids.map((item) => numbers.get(item) ?? null) });
  });
  app.delete("/api/queue/:revision_id", async (c) => {
    const id = c.req.param("revision_id");
    const root = await s.queue.get<{ collection_id: string }>(
      "SELECT collection_id FROM pending_revisions WHERE id=?",
      [id],
    );
    if (!root) throw new WaypointError("not_found", "Queue revision not found");
    if (s.ingest.isCollectionIngesting(root.collection_id))
      throw new WaypointError("conflict", "Collection ingest is in flight");
    return c.json(
      await s.ingest.withCollectionLock(root.collection_id, async () => {
        if (s.ingest.isCollectionIngesting(root.collection_id))
          throw new WaypointError("conflict", "Collection ingest is in flight");
        if (await s.waypoint.get("SELECT id FROM revisions WHERE id=?", [id]))
          throw new WaypointError("conflict", "Revision is already committed");
        const descendants = await descendantsOf(s.queue, id);
        if (!descendants.length) throw new WaypointError("not_found", "Queue revision not found");
        const unused = await s.queue.transaction(async (tx) => {
          await inSeries(descendants.toReversed(), async (revision) => {
            const deleted = await tx.run("DELETE FROM pending_revisions WHERE id=?", [revision]);
            if (!deleted.changes) throw new WaypointError("not_found", "Queue revision not found");
            await tx.run(
              "INSERT INTO pending_r2_deletes (key,requested_at) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET next_attempt_at=NULL,last_error=NULL",
              [`manifests/${revision}.json`, Date.now()],
            );
          });
          if (
            !(await tx.get("SELECT id FROM pending_revisions WHERE collection_id=?", [
              root.collection_id,
            ]))
          )
            await tx.run("DELETE FROM pending_collections WHERE id=?", [root.collection_id]);
          return prunePendingStorage(tx, s.waypoint);
        });
        await s.ingest.committer.refreshSyncing?.(root.collection_id);
        await s.ingest.withGcExclusive(() => deleteUnusedBlobs(s, unused));
        s.ingest.committer.wake();
        return { dropped: descendants };
      }),
    );
  });
  app.route(
    "/",
    viewerApp(s, {
      serverBundle: async () => (await serverBundle)?.hash.slice(0, 7) ?? null,
      fileDiff,
      highlightRows,
      renderFragments: (sources, links) => diffWorkers.fragments(sources, links),
      watchers: () => [...watchers.values()],
    }),
  );
  return app;
}
async function prunePendingStorage(tx: DbHandle, waypoint: Db): Promise<string[]> {
  const rows = await tx.all<{ manifest_json: string }>(
    "SELECT manifest_json FROM pending_revisions",
  );
  const referenced = new Set<string>();
  for (const row of rows) {
    const manifest: unknown = JSON.parse(row.manifest_json);
    if (
      !manifest ||
      typeof manifest !== "object" ||
      !("files" in manifest) ||
      !manifest.files ||
      typeof manifest.files !== "object"
    )
      throw new Error("Invalid stored manifest");
    const entries: unknown[] = Object.values(manifest.files);
    for (const entry of entries)
      if (entry && typeof entry === "object" && "hash" in entry && typeof entry.hash === "string")
        referenced.add(entry.hash);
  }
  const renditions = await tx.all<{ source_hash: string; output_hash: string }>(
    "SELECT source_hash,output_hash FROM pending_renditions",
  );
  await inSeries(renditions, async (rendition) => {
    // Rows queued by `rerender` belong to an already committed source, not to a queued revision.
    if (
      !referenced.has(rendition.source_hash) &&
      !(await waypoint.get("SELECT 1 FROM blobs WHERE hash=?", [rendition.source_hash]))
    )
      await tx.run("DELETE FROM pending_renditions WHERE source_hash=?", [rendition.source_hash]);
    else referenced.add(rendition.output_hash);
  });
  const pendingBlobs = await tx.all<{ hash: string }>("SELECT hash FROM pending_blobs");
  const unused = pendingBlobs.filter((blob) => !referenced.has(blob.hash)).map((blob) => blob.hash);
  await inSeries(unused, async (hash) => {
    if (!(await waypoint.get("SELECT hash FROM blobs WHERE hash=?", [hash])))
      await tx.run(
        "INSERT INTO pending_r2_deletes (key,requested_at) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET next_attempt_at=NULL,last_error=NULL",
        [blobKey(hash), Date.now()],
      );
    await tx.run("DELETE FROM pending_blobs WHERE hash=?", [hash]);
  });
  return unused;
}
async function deleteUnusedBlobs(s: HttpServices, hashes: string[]): Promise<void> {
  await inSeries(hashes, async (hash) => {
    if (s.ingest.isBlobInUse(hash)) return;
    if (await s.queue.get("SELECT hash FROM pending_blobs WHERE hash=?", [hash])) return;
    if (await s.waypoint.get("SELECT hash FROM blobs WHERE hash=?", [hash])) return;
    try {
      const file = await stat(s.blobs.path(hash));
      if (Date.now() - file.mtimeMs < 15 * 60_000) return;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
    if (s.ingest.isBlobInUse(hash)) return;
    await s.blobs.delete(hash);
  });
}
/** Re-queues the failed ones of a collection's revisions, restarting their give-up clock; returns
 *  their IDs. Call it under the collection's lock. */
async function requeueFailed(
  s: HttpServices,
  collectionId: string,
  ids: readonly string[],
): Promise<string[]> {
  const retried: string[] = [];
  const now = Date.now();
  await inSeries(ids, async (revision) => {
    const result = await s.queue.run(
      "UPDATE pending_revisions SET state='pending',attempts=0,first_attempt_at=?,next_attempt_at=NULL,last_error=NULL,error_kind=NULL WHERE id=? AND state='failed'",
      [now, revision],
    );
    if (result.changes) retried.push(revision);
  });
  await s.ingest.committer.refreshSyncing?.(collectionId);
  s.ingest.committer.wake();
  return retried;
}
async function descendantsOf(db: Db, id: string): Promise<string[]> {
  const rows = await db.all<{ id: string; parent_revision_id: string | null }>(
    "SELECT id,parent_revision_id FROM pending_revisions",
  );
  const found = new Set<string>();
  if (!rows.some((x) => x.id === id)) return [];
  found.add(id);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows)
      if (row.parent_revision_id && found.has(row.parent_revision_id) && !found.has(row.id)) {
        found.add(row.id);
        changed = true;
      }
  }
  return [...found];
}
