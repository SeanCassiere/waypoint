// The sample content of a new `pnpm dev` or `pnpm dev:stack` data directory, added through the
// writer's API like any other content. `pnpm demo` has the larger set, with every state the UI can show.
import { setTimeout as delay } from "node:timers/promises";

import type { ShareLink } from "../../packages/core/src/index.ts";
import { DEV, type DataOwner, readState, writeState } from "./data.ts";

const SAMPLE_LABEL = "pnpm dev sample";

/** Each collection opens on its first file. */
const COLLECTIONS: { title: string; files: Record<string, string> }[] = [
  {
    title: "Harbour survey plan",
    files: {
      "plan.md":
        "# Harbour survey plan\n\nTwo boats, three days, one map.\n\n- [x] Book the slipway\n- [ ] Check the tide tables\n- [ ] Calibrate the sonar\n\n```ts\nconst depth = (seconds: number) => (seconds * 1500) / 2;\n```\n\nThe readings go in [the log](data/soundings.csv).\n",
      "data/soundings.csv": "station,depth_m,tide\nA1,12.4,rising\nA2,9.8,rising\nB1,15.1,slack\n",
    },
  },
  {
    title: "Tide clock prototype",
    files: {
      "index.html":
        '<!doctype html><html lang="en"><meta charset="utf-8"><title>Tide clock</title><style>body{font:1.25rem system-ui;display:grid;place-items:center;min-height:90vh}</style><main><h1>Tide clock</h1><p>High water in <output id="left">3</output> h</p><button onclick="left.value = (Number(left.value) + 11) % 12">An hour later</button></main></html>\n',
    },
  },
  {
    title: "Launch notes",
    files: {
      "notes.txt": "Slipway opens at 07:00.\nBring the spare battery.\n",
      "route.svg":
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#dce9f2"/><path d="M20 140q60-90 130-50t150-60" fill="none" stroke="#1e5ccc" stroke-width="6"/></svg>\n',
    },
  },
];

async function api<T>(origin: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${origin}${path}`, init);
  if (!response.ok)
    throw new Error(`${path} answered ${response.status}: ${await response.text()}`);
  // This process's own writer answers; each caller names the response type it documents.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return (await response.json()) as T;
}

/** Adds whatever is missing, so a run stopped halfway is finished by the next one. */
async function seed(origin: string): Promise<void> {
  const ids = new Map(
    (
      await api<{ collections: { id: string; title: string }[] }>(origin, "/api/collections")
    ).collections.map((collection) => [collection.title, collection.id]),
  );
  for (const { title, files } of COLLECTIONS) {
    if (ids.has(title)) continue;
    const form = new FormData();
    form.set("meta", JSON.stringify({ title, head_path: Object.keys(files)[0] }));
    for (const [path, text] of Object.entries(files))
      form.set(`file:${path}`, new Blob([text]), path);
    const created = await api<{ collection_id: string }>(origin, "/api/collections", {
      method: "POST",
      body: form,
    });
    ids.set(title, created.collection_id);
  }
  if (await sampleLink(origin)) return;
  await api(origin, `/api/collections/${ids.get(COLLECTIONS[0]!.title)}/share-links`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ label: SAMPLE_LABEL }),
  });
}

/** A live link's URL: the sample one, or another once that's revoked. */
async function sampleLink(origin: string): Promise<string | undefined> {
  const { share_links: links } = await api<{ share_links: ShareLink[] }>(
    origin,
    "/api/share-links?state=active&limit=200",
  );
  const live = links.filter((link) => link.url !== null);
  return (live.find((link) => link.label === SAMPLE_LABEL) ?? live[0])?.url ?? undefined;
}

/** Adds the sample content to a new directory; returns a share URL that opens, if there is one. */
export async function openSample(
  root: string,
  origin: string,
  {
    signal,
    owner = DEV,
    pollMs = 100,
  }: { signal: AbortSignal; owner?: DataOwner; pollMs?: number },
): Promise<string | undefined> {
  const state = await readState(root, owner);
  if (!state.seeded) {
    await seed(origin);
    await writeState(root, { ...state, seeded: true }, owner);
  }
  const url = await sampleLink(origin);
  if (!url) return undefined;
  // A new link opens once its collection has committed.
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && !signal.aborted) {
    const response = await fetch(url);
    await response.body?.cancel();
    if (response.ok) return url;
    await delay(pollMs);
  }
  if (signal.aborted) return undefined;
  throw new Error(`${url} doesn't open in the reader`);
}
