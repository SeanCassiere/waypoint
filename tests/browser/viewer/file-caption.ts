// A data file (CSV, JSON, text, code, PDF) has the image stage's caption bar under the frame: its
// name, size, type, change against the parent revision, and Download, which saves the stored bytes.
// Markdown keeps Download in the More menu (the caption is hidden); images keep their own caption and
// other files their download card. An in-shell switch refills or hides the caption.
import { readFile } from "node:fs/promises";

import type { Page } from "playwright";
import { z } from "zod";

import { assert, openFile, VIEWPORTS, type ViewerScenario } from "../harness.ts";

const captionSchema = z
  .object({
    hidden: z.boolean(),
    name: z.string(),
    size: z.string(),
    kind: z.string(),
    chip: z.string().nullable(),
    changes: z.string().nullable(),
    download: z.string(),
  })
  .nullable();
const caption = async (page: Page) =>
  captionSchema.parse(
    await page.evaluate(`(() => {
      const c = document.querySelector("[data-filecap]");
      if (!c) return null;
      const text = (s) => c.querySelector(s).textContent.replace(/\\s+/g, " ").trim();
      const chip = c.querySelector("[data-cap-chg]");
      return { hidden: c.hidden, name: text("[data-cap-name]"), size: text("[data-cap-size]"),
        kind: text("[data-cap-kind]"), chip: chip.hidden ? null : text("[data-cap-chg-text]"),
        changes: chip.hidden ? null : chip.querySelector("a").getAttribute("href"),
        download: c.querySelector("[data-download-raw]").getAttribute("href") };
    })()`),
  );
/** The frame has loaded `path` and the shell has caught up with it (the caption's Download, like
 *  the tree and the More menu, follows the frame's load). */
const shows = async (page: Page, path: string) =>
  page.waitForFunction(
    `(() => { const f = document.querySelector("[data-frame]");
      const d = document.querySelector("[data-filecap] [data-download-raw]");
      return f.contentWindow.location.pathname.endsWith(${JSON.stringify(`/${path}`)}) &&
        d.getAttribute("href").endsWith(${JSON.stringify(`/${path}?download`)}); })()`,
  );

const CSV_1 = "id,score\n1,10\n2,20\n";
const CSV_2 = "id,score\n1,11\n2,22\n3,33\n";

const scenario: ViewerScenario = {
  name: "Data file caption: name, size, type, change and Download; refilled on switches",
  async run(ctx) {
    const { writer } = ctx;
    const unchanged = await Promise.all([
      writer.write("index.md", "# Data\n\n[Scores](data/scores.csv)\n"),
      writer.write("data/config.json", '{ "a": 1 }\n'),
      writer.write("shot.png", new Uint8Array([137, 80, 78, 71]), "image/png"),
      writer.write("build.zip", "PK zip", "application/zip"),
    ]);
    const first = await writer.api("/api/collections", {
      title: "Data caption",
      head_path: "index.md",
      files: [...unchanged, await writer.write("data/scores.csv", CSV_1)],
    });
    const second = await writer.api(`/api/collections/${first.collection_id}/revisions`, {
      message: "Rescored",
      files: [...unchanged, await writer.write("data/scores.csv", CSV_2)],
    });
    const at = new URL(second.url).pathname;
    const rev = at.split("/")[4] ?? "";

    const { page } = await ctx.newPage(VIEWPORTS.desktop);
    await page.goto(`${writer.base}${at}data/scores.csv`);
    assert.deepEqual(await caption(page), {
      hidden: false,
      name: "scores.csv",
      size: `${CSV_2.length} B`,
      kind: "CSV",
      chip: "~ Changed in #2",
      changes: `${at}changes?file=data%2Fscores.csv`,
      download: `/raw/r/${rev}/data/scores.csv?download`,
    });
    const button = page.locator("[data-filecap] [data-download-raw]");
    assert.equal((await button.textContent())?.trim(), "Download");
    const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
    assert.equal(download.suggestedFilename(), "scores.csv");
    assert.equal(await readFile(await download.path(), "utf8"), CSV_2, "the stored bytes");

    // Markdown: hidden (Download stays in the More menu). Images and other files: no caption.
    await page.goto(`${writer.base}${at}`);
    assert.equal((await caption(page))?.hidden, true, "index.md: hidden");
    for (const path of ["shot.png", "build.zip"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two pages, checked in order.
      await page.goto(`${writer.base}${at}${path}`);
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two pages, checked in order.
      assert.equal(await caption(page), null, `${path}: no caption`);
    }

    // In-shell switches refill it from the tree row, and hide it again for the document.
    await page.goto(`${writer.base}${at}`);
    await openFile(page, "data/config.json");
    await shows(page, "data/config.json");
    assert.deepEqual(await caption(page), {
      hidden: false,
      name: "config.json",
      size: "11 B",
      kind: "JSON",
      chip: null,
      changes: null,
      download: `/raw/r/${rev}/data/config.json?download`,
    });
    await openFile(page, "index.md");
    await shows(page, "index.md");
    assert.equal((await caption(page))?.hidden, true, "back to index.md: hidden");
    // A link in the document opens the CSV in the frame: the caption follows it too.
    await page.frameLocator("iframe.frame").getByRole("link", { name: "Scores" }).click();
    await shows(page, "data/scores.csv");
    const followed = await caption(page);
    assert.equal(followed?.name, "scores.csv");
    assert.equal(followed?.chip, "~ Changed in #2");

    // On a phone the caption wraps under the frame and the button keeps a 44 px target.
    const { page: phone } = await ctx.newPage(VIEWPORTS.phone);
    await phone.goto(`${writer.base}${at}data/scores.csv`);
    const box = await phone.locator("[data-filecap] [data-download-raw]").boundingBox();
    assert.ok(box && box.height >= 44, `the phone button is ${box?.height} px tall`);
    assert.ok(box && box.y + box.height <= 844, "the button is on screen");
  },
};
export default scenario;
