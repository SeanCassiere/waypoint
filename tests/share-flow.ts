import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

const Created = z.object({ collection_id: z.string() });
const Shared = z.object({ share_link: z.object({ id: z.string() }), url: z.string() });

/** Asks until the answer has this status, or fails after `withinMs`. */
async function eventually(
  url: string,
  status: number,
  withinMs: number,
  pollMs: number,
): Promise<Response> {
  const deadline = Date.now() + withinMs;
  for (;;) {
    const response = await fetch(url);
    if (response.status === status) return response;
    await response.body?.cancel();
    if (Date.now() > deadline)
      assert.fail(`${url} still answers ${response.status}, not ${status}, after ${withinMs} ms`);
    await delay(pollMs);
  }
}

/**
 * The path a user's content takes through a running writer and the public reader behind it: create
 * a collection, share it, open the page and its file in the reader, revoke the link and get 404.
 * It needs only their URLs, so it works however they were started. The writer's share URLs must
 * point at `reader`, and both must be disposable: the collection stays behind.
 */
export async function checkShareFlow({
  writer,
  reader,
  opensWithinMs = 10_000,
  revokedWithinMs = 10_000,
  pollMs = 100,
}: {
  writer: string;
  reader: string;
  /** Allows for the commit, and for the push where there is one. */
  opensWithinMs?: number;
  /** Allows for the reader's 5 s link cache, and for the push where there is one. */
  revokedWithinMs?: number;
  /** The Worker blocks an address for a minute after 30 denials, so poll that one slowly. */
  pollMs?: number;
}): Promise<void> {
  const text = `Shared at ${Date.now()}`;
  const form = new FormData();
  form.set("meta", JSON.stringify({ title: "Share flow" }));
  form.set("file:plan.md", new Blob([`# Plan\n\n${text}\n`]), "plan.md");
  const create = await fetch(`${writer}/api/collections`, { method: "POST", body: form });
  assert.equal(create.status, 200, "the writer creates the collection");
  const { collection_id: collection } = Created.parse(await create.json());

  const post = (path: string) =>
    fetch(`${writer}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  const share = await post(`/api/collections/${collection}/share-links`);
  assert.equal(share.status, 201, "the writer creates the link");
  const { share_link: link, url } = Shared.parse(await share.json());
  assert.equal(new URL(url).origin, new URL(reader).origin, "the share URL points at the reader");

  const page = await (await eventually(url, 200, opensWithinMs, pollMs)).text();
  const frame = /<iframe[^>]*\ssrc="([^"]+)"/.exec(page)?.[1];
  assert.ok(frame, "the page frames the file");
  const content = new URL(frame, url).href;
  const file = await fetch(content);
  assert.equal(file.status, 200, "the reader serves the file");
  const body = await file.text();
  assert.ok(body.includes(text), "the file has the content that was created");
  assert.ok(/<h1\b.*Plan<\/h1>/.test(body), "the Markdown is rendered");

  const revoke = await post(`/api/share-links/${link.id}/revoke`);
  assert.equal(revoke.status, 200, "the writer revokes the link");
  await eventually(url, 404, revokedWithinMs, pollMs);
  await eventually(content, 404, revokedWithinMs, pollMs);
}
