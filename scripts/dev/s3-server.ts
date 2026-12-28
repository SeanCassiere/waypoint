// `pnpm dev:stack`'s stand-in for an S3-compatible bucket: the requests the writer's and the
// reader's S3 clients make, over a FileBucket. It checks no signatures, so it can't catch a wrong
// credential or a missing permission.
import { BucketError } from "../../apps/writer/src/bucket.ts";
import type { FileBucket } from "./file-bucket.ts";

const escapeXml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const xml = (status: number, body: string): Response =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${body}`, {
    status,
    headers: { "content-type": "application/xml" },
  });
const failure = (status: number, code: string, message: string): Response =>
  xml(status, `<Error><Code>${code}</Code><Message>${escapeXml(message)}</Message></Error>`);

const LIST_PARAMETERS = new Set(["list-type", "prefix", "max-keys", "x-id"]);

/** Answers path-style requests (`/<name>/<key>`) for the one bucket called `name`. */
export function s3Handler(
  bucket: FileBucket,
  name: string,
): (request: Request) => Promise<Response> {
  async function answer(request: Request): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);
    const [, bucketName = "", key = ""] = /^\/([^/]*)\/?(.*)$/.exec(pathname) ?? [];
    if (decodeURIComponent(bucketName) !== name)
      return failure(404, "NoSuchBucket", `There is only ${name}`);
    const object = decodeURIComponent(key);
    const unsupported = (): Response => {
      const what = `${request.method} ${request.url}`;
      console.error(`The bucket stand-in doesn't support ${what}`);
      return failure(501, "NotImplemented", what);
    };
    if (!object) {
      if (
        request.method !== "GET" ||
        searchParams.get("list-type") !== "2" ||
        [...searchParams.keys()].some((parameter) => !LIST_PARAMETERS.has(parameter))
      )
        return unsupported();
      // One page, however long. The reader's health check asks for no keys at all.
      const keys =
        searchParams.get("max-keys") === "0"
          ? []
          : await bucket.list(searchParams.get("prefix") ?? "");
      return xml(
        200,
        `<ListBucketResult><Name>${name}</Name><KeyCount>${keys.length}</KeyCount><IsTruncated>false</IsTruncated>${keys.map((found) => `<Contents><Key>${escapeXml(found)}</Key></Contents>`).join("")}</ListBucketResult>`,
      );
    }
    switch (request.method) {
      case "GET":
        return new Response(
          new Uint8Array(Buffer.concat(await (await bucket.get(object)).toArray())),
        );
      case "HEAD":
        return new Response(null, { status: (await bucket.head(object)) ? 200 : 404 });
      case "PUT": {
        // A body in signed chunks would be stored with its framing.
        if (request.headers.has("x-amz-decoded-content-length")) return unsupported();
        const condition = request.headers.get("if-none-match");
        if (condition !== null && condition !== "*") return unsupported();
        const body = new Uint8Array(await request.arrayBuffer());
        if (!condition) await bucket.put(object, body, request.signal);
        else if (await bucket.head(object))
          return failure(412, "PreconditionFailed", `${object} exists`);
        // Never replaces an object that appeared since.
        else
          await bucket.putIfAbsent(object, body, {
            contentType: "",
            contentLength: body.byteLength,
            signal: request.signal,
          });
        return new Response(null);
      }
      case "DELETE":
        await bucket.delete(object);
        return new Response(null, { status: 204 });
      default:
        return unsupported();
    }
  }
  return async (request) => {
    try {
      return await answer(request);
    } catch (error) {
      if (error instanceof BucketError && error.status === 404)
        return failure(404, "NoSuchKey", error.message);
      console.error(`The bucket stand-in failed at ${request.method} ${request.url}:`, error);
      return failure(500, "InternalError", String(error));
    }
  };
}
