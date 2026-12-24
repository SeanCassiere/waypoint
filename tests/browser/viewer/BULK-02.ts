// BULK-02: what a selection does on Trash and Public links (D94; BULK-01 covers selecting itself).
// One restore choice covers every paused link and nothing is chosen for you (D44); a purge waits for
// its typed count; Revoke… stays quiet red text (VS-05c) on a phone's bar along the bottom edge.
// It purges and revokes, so it runs its own seeded demo writer.
import type { Locator } from "playwright";
import { z } from "zod";

import { assert, axe, startDemoWriter, VIEWPORTS, type ViewerScenario } from "../harness.ts";

const ONBOARDING = "Q4 onboarding revamp"; // one live link, paused once it's in Trash
const AUTH = "Auth session refactor plan";
// Seeded in Trash.
const SCRATCH = "Scratch: MCP smoke run 2026-10-05";
const LEAKED = "Leaked .env in run output (do not share)"; // one paused link

const listed = z.object({
  collections: z.array(z.object({ id: z.string(), title: z.string(), deleted: z.boolean() })),
});

const scenario: ViewerScenario = {
  name: "BULK-02 restoring, purging and revoking a selection",
  async run(ctx) {
    const writer = await startDemoWriter();
    const { base } = writer;
    const { page } = await ctx.newPage(VIEWPORTS.desktop);
    page.setDefaultTimeout(10_000);
    const toggle = page.locator('[data-action="select-mode"]');
    const confirm = page.locator("dialog#confirm");
    const ok = confirm.locator("[data-confirm-ok]");
    const success = page.locator('[data-toast-slot="success"]');
    const row = (title: string): Locator => page.locator("[data-select]", { hasText: title });
    const collections = async () =>
      listed.parse(
        await (await writer.fetch("/api/collections?include_deleted=1&limit=100")).json(),
      ).collections;
    const state = async (title: string) => {
      const found = (await collections()).find((collection) => collection.title === title);
      return found ? (found.deleted ? "trash" : "live") : "gone";
    };
    const reloads = async (action: () => Promise<void>) => {
      const loaded = page.waitForEvent("load");
      await action();
      await loaded;
    };
    const noViolations = async (where: string) =>
      assert.deepEqual(
        (await axe(page)).map((violation) => violation.id),
        [],
        where,
      );
    const seeded = await collections();
    await Promise.all(
      [ONBOARDING, AUTH].map(async (title) => {
        const id = seeded.find((collection) => collection.title === title)?.id ?? "";
        const response = await writer.fetch(`/api/collections/${id}`, { method: "DELETE" });
        assert.equal(response.status, 200);
      }),
    );

    // Trash: one choice for every paused link, and nothing chosen for you.
    await page.goto(`${base}/trash`);
    await toggle.click();
    await noViolations("Trash, selecting");
    const heads = z
      .array(z.number())
      .parse(
        await page.evaluate(
          `[".selhead h1", ".selacts", ".selhead p"].map((s) => document.querySelector(s).getBoundingClientRect().top)`,
        ),
      );
    assert.ok(
      Math.abs((heads[0] ?? 0) - (heads[1] ?? 99)) < 8 && (heads[2] ?? 0) > (heads[1] ?? 0) + 20,
      `title and controls on one line, the lede below: ${heads.join(", ")}`,
    );
    await row(LEAKED).locator(".tt").click();
    await row(ONBOARDING).locator(".tt").click();
    await page.locator('[data-action="bulk-restore"]').click();
    assert.equal(await ok.isDisabled(), true);
    assert.equal(
      await confirm.locator("[data-confirm-note]").textContent(),
      "Choose what happens to the links",
    );
    await confirm.locator('input[value="keep"]').check();
    await reloads(() => ok.click());
    assert.equal(await success.locator(".td").textContent(), "2 public links work again.");
    assert.deepEqual([await state(LEAKED), await state(ONBOARDING)], ["live", "live"]);
    // Purge waits for its phrase.
    await toggle.click();
    await row(SCRATCH).locator(".tt").click();
    await row(AUTH).locator(".tt").click();
    await page.locator('[data-action="bulk-purge"]').click();
    const typed = confirm.locator(".confirm-input");
    assert.equal(await ok.isDisabled(), true);
    await typed.fill("purge 1 collection");
    assert.equal(await ok.isDisabled(), true);
    await typed.fill("Purge 2  collections");
    assert.equal(await ok.isDisabled(), false);
    await reloads(() => ok.click());
    assert.match(
      (await success.locator(".tt").textContent()) ?? "",
      /^Purg(ing|ed) 2 collections$/,
    );
    assert.equal(await row(SCRATCH).count(), 0);

    // Public links, on a phone: the bar runs along the bottom edge, 44 px controls, no sideways
    // scroll; Revoke… is quiet red text there too (VS-05c).
    const { page: phone } = await ctx.newPage(VIEWPORTS.phone);
    phone.setDefaultTimeout(10_000);
    await phone.goto(`${base}/links`);
    const links = await phone.locator("[data-select]").count();
    assert.ok(links > 1, `${links} links`);
    await phone.locator('[data-action="select-mode"]').tap();
    await phone.locator('[data-action="select-all"]').tap();
    const layout = z
      .object({ bottom: z.number(), width: z.number(), scroll: z.number(), small: z.number() })
      .parse(
        await phone.evaluate(`(() => {
          const box = document.querySelector("[data-selbar]").getBoundingClientRect();
          const controls = [...document.querySelectorAll(".selbar button, .selacts button")].filter((b) => b.checkVisibility());
          return { bottom: innerHeight - box.bottom, width: box.width,
            scroll: document.documentElement.scrollWidth - innerWidth,
            small: controls.filter((b) => b.offsetHeight < 44).length };
        })()`),
      );
    assert.deepEqual(layout, { bottom: 0, width: 390, scroll: 0, small: 0 });
    const revoke = phone.locator('[data-action="bulk-revoke"]');
    assert.equal(await revoke.getAttribute("class"), "txtbtn danger");
    await revoke.tap();
    const loaded = phone.waitForEvent("load");
    await phone.locator("dialog#confirm [data-confirm-ok]").tap();
    await loaded;
    assert.equal(
      await phone.locator('[data-toast-slot="success"] .tt').textContent(),
      `Revoked ${links} public links`,
    );
    assert.equal(await phone.locator("[data-select]").count(), 0);
    assert.equal(await phone.locator('[data-action="select-mode"]').count(), 0);

    // Results in Trash have no actions, so there's nothing to select.
    await page.goto(`${base}/?q=in:trash`);
    assert.equal(await toggle.count(), 0);
    assert.ok((await page.locator("li.item.trash").count()) > 0);
    await writer.stop();
  },
};
export default scenario;
