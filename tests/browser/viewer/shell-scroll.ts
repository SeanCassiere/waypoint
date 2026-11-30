// The collection shell fills the window under the bar and its regions scroll themselves, so the
// document never scrolls. Visually hidden labels (.vh, absolutely positioned) far down a long diff
// or a long Files tree once reached the document's scroll area, so wheeling past the end of the
// diff, or anything that scrolled a label into view, slid the whole shell up under the sticky bar.
import type { Page } from "playwright";
import { z } from "zod";

import { assert, VIEWPORTS, type ViewerScenario } from "../harness.ts";

const metrics = z.object({
  scrollHeight: z.number(),
  innerHeight: z.number(),
  scrollY: z.number(),
  shellTop: z.number(),
  labels: z.number(),
});
const MEASURE = `({
  scrollHeight: document.scrollingElement.scrollHeight,
  innerHeight,
  scrollY,
  shellTop: document.getElementById("shell").getBoundingClientRect().top,
  labels: document.querySelectorAll("#shell .vh").length,
})`;
const measure = async (page: Page) => metrics.parse(await page.evaluate(MEASURE));
/** Tries every way the document could scroll: each region scrolled to its end, the last hidden
 *  label scrolled into view, and the window scrolled directly. */
const tryToScroll = (page: Page) =>
  page.evaluate(`{
    for (const region of document.querySelectorAll(".cmp, .pbody, main")) region.scrollTop = region.scrollHeight;
    const labels = document.querySelectorAll("#shell .vh");
    labels[labels.length - 1]?.scrollIntoView();
    window.scrollTo(0, 100000);
  }`);
const items = (word: string) =>
  Array.from({ length: 400 }, (_, i) => `- Item ${i} is ${word}.`).join("\n\n");

const scenario: ViewerScenario = {
  name: "Collection shell: hidden labels in a long diff or Files tree never make the document scroll",
  async run(ctx) {
    const { writer } = ctx;
    const first = await writer.api("/api/collections", {
      title: "Long diff",
      files: [await writer.write("index.md", `# Long\n\n${items("old")}\n`)],
    });
    // Every item changes (a hidden label per row) and 150 files are added (one in the tree each).
    const added = await Promise.all(
      Array.from({ length: 150 }, (_, i) => writer.write(`tools/f${i}.mjs`, `// ${i}\n`)),
    );
    const second = await writer.api(`/api/collections/${first.collection_id}/revisions`, {
      message: "Every item changes",
      files: [await writer.write("index.md", `# Long\n\n${items("new")}\n`), ...added],
    });
    const doc = new URL(second.url).pathname;
    const changes = `${doc}changes`;

    for (const [label, viewport] of [
      ["desktop", VIEWPORTS.desktop],
      ["phone", VIEWPORTS.phone],
    ] as const) {
      const { page } = await ctx.newPage({ ...viewport, reducedMotion: "reduce" });
      for (const path of [changes, doc]) {
        await page.goto(`${writer.base}${path}`);
        const before = await measure(page);
        assert.ok(
          before.labels > 140,
          `${label} ${path}: has its hidden labels (${before.labels})`,
        );
        await tryToScroll(page);
        const after = await measure(page);
        assert.ok(
          after.scrollHeight <= after.innerHeight,
          `${label} ${path}: the document has nothing to scroll (${after.scrollHeight} > ${after.innerHeight})`,
        );
        assert.equal(after.scrollY, 0, `${label} ${path}: the document stays at the top`);
        assert.equal(after.shellTop, before.shellTop, `${label} ${path}: the shell stays put`);
      }
      await page.close();
    }
  },
};

export default scenario;
