// BULK-01: selection mode (D94), on Recent. Nothing floats over the page until
// something is selected; a click anywhere on a row selects it instead of opening it; Esc leaves and
// gives the links back. Each action confirms once, then acts row by row: a row that fails stays
// selected with its reason, whether the writer refused it (the page reloads) or stopped answering
// (it doesn't, or the page would be lost). It trashes the demo's collections, so it runs its
// own seeded demo writer. BULK-02 covers Trash and Public links.
import type { Locator } from "playwright";
import { z } from "zod";

import { assert, axe, startDemoWriter, VIEWPORTS, type ViewerScenario } from "../harness.ts";

const ONBOARDING = "Q4 onboarding revamp"; // one live link
const EVAL = "Search relevance eval — run 2026-10-06";
const AUTH = "Auth session refactor plan";
const E2E = "Waypoint phase 1 — end-to-end check";
const AUDIT = "Checkout flow screenshot audit";

const listed = z.object({
  collections: z.array(z.object({ id: z.string(), title: z.string(), deleted: z.boolean() })),
});

const scenario: ViewerScenario = {
  name: "BULK-01 selecting rows, acting on all of them, and keeping the ones that failed",
  async run(ctx) {
    const writer = await startDemoWriter();
    const { base } = writer;
    const { page } = await ctx.newPage(VIEWPORTS.desktop);
    page.setDefaultTimeout(10_000);
    const bar = page.locator("[data-selbar]");
    const count = page.locator("[data-selbar-count]");
    const toggle = page.locator('[data-action="select-mode"]');
    const all = page.locator('[data-action="select-all"]');
    const confirm = page.locator("dialog#confirm");
    const ok = confirm.locator("[data-confirm-ok]");
    const success = page.locator('[data-toast-slot="success"]');
    const error = page.locator('[data-toast-slot="error"]');
    const row = (title: string): Locator => page.locator("[data-select]", { hasText: title });
    const state = async (title: string) => {
      const { collections } = listed.parse(
        await (await writer.fetch("/api/collections?include_deleted=1&limit=100")).json(),
      );
      const found = collections.find((collection) => collection.title === title);
      return found ? (found.deleted ? "trash" : "live") : "gone";
    };
    const idOf = async (title: string) => (await row(title).getAttribute("data-select")) ?? "";
    const reloads = async (action: () => Promise<void>) => {
      const loaded = page.waitForEvent("load");
      await action();
      await loaded;
    };
    const focused = (action: string) =>
      page.evaluate(`document.activeElement?.dataset.action === ${JSON.stringify(action)}`);
    /** How far the toast's top is below the reason's bottom (negative: it covers the reason). */
    const clearance = async (which: "first" | "last") => {
      await page.waitForFunction("document.getAnimations().length === 0");
      return z.number().parse(
        await page.evaluate(`(() => {
          const reasons = [...document.querySelectorAll(".rowerr")];
          const reason = reasons.at(${which === "first" ? 0 : -1}).getBoundingClientRect();
          if (reason.top < document.querySelector("header.bar").getBoundingClientRect().bottom) return -1;
          return document.querySelector("[data-toast]").getBoundingClientRect().top - reason.bottom;
        })()`),
      );
    };
    /** At the end of the page, at both widths, the last reason isn't under the toast. */
    const lastIsClear = async (where: string) => {
      for (const size of [VIEWPORTS.phone, VIEWPORTS.desktop]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page, one size at a time.
        await page.setViewportSize({ width: size.width, height: size.height });
        // Two frames: the toast's new height reaches the page through a ResizeObserver.
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page, one size at a time.
        await page.evaluate(
          "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => { scrollTo(0, document.documentElement.scrollHeight); done(); })))",
        );
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page, one size at a time.
        const gap = await clearance("last");
        assert.ok(gap >= 0, `${where} at ${size.width}: the toast covers the reason by ${-gap}`);
      }
    };
    const noViolations = async (where: string) => {
      // Colours are only final once a dialog has faded in.
      await page.waitForFunction("document.getAnimations().length === 0");
      assert.deepEqual(
        (await axe(page)).map((violation) => violation.id),
        [],
        where,
      );
    };

    // Recent: no checkboxes and no bar until Select, and still no bar until a row is selected.
    await page.goto(`${base}/`);
    const total = await page.locator("[data-select]").count();
    assert.ok(total > 5, `${total} rows`);
    assert.equal(await page.locator(".pick").count(), 0);
    assert.equal(await bar.isVisible(), false);
    assert.equal(await all.isVisible(), false);
    await toggle.click();
    assert.equal(await toggle.textContent(), "Done");
    assert.equal(await page.locator("[data-select] .pick input").count(), total);
    assert.equal(await bar.isVisible(), false, "nothing selected, no bar");
    assert.equal(await all.textContent(), `Select all ${total}All ${total}`);
    assert.equal(await page.locator("[data-select] a[href]").count(), 0, "rows aren't links");
    await noViolations("Recent, selecting");

    // A click on the row's text selects it and stays on the page; again, and the bar goes.
    await row(AUTH).locator(".tt").click();
    assert.equal(await bar.isVisible(), true);
    assert.equal(await count.textContent(), "1 selected");
    assert.equal(new URL(page.url()).pathname, "/");
    await noViolations("Recent, one selected");
    await row(AUTH).click({ position: { x: 500, y: 60 } });
    assert.equal(await bar.isVisible(), false);
    // Shift+click takes the rows between; Clear drops them and leaves focus on Select all.
    await page.locator("[data-select]").nth(0).locator(".tt").click();
    await page
      .locator("[data-select]")
      .nth(3)
      .locator(".tt")
      .click({ modifiers: ["Shift"] });
    assert.equal(await count.textContent(), "4 selected");
    await page.locator('[data-action="select-clear"]').click();
    assert.equal(await bar.isVisible(), false);
    assert.equal(await focused("select-all"), true);
    // A day's checkbox takes its rows; Select all takes every row and disables itself.
    const day = page.locator("[data-groups] > section").first();
    const inDay = await day.locator("[data-select]").count();
    await day.locator("[data-pick-group] input").click();
    assert.equal(await count.textContent(), `${inDay} selected`);
    assert.equal(await day.locator("[data-pick-group] input").isChecked(), true);
    if (inDay < total) await all.click();
    assert.equal(await count.textContent(), `${total} selected`);
    assert.equal(await all.isDisabled(), true);
    // By keyboard: Space on a checkbox, then Esc from it leaves and gives everything back.
    await row(AUTH).locator(".pick input").press("Space");
    assert.equal(await count.textContent(), `${total - 1} selected`);
    await row(AUTH).locator(".pick input").press("Escape");
    assert.equal(await toggle.textContent(), "Select");
    assert.equal(await focused("select-mode"), true);
    assert.equal(await page.locator(".pick").count(), 0);
    assert.equal(await page.locator("[data-select] a.tlink[href]").count(), total);

    // Move to Trash: the dialog names each collection and counts the links that stop working.
    await toggle.click();
    await row(AUTH).locator(".tt").click();
    await row(ONBOARDING).locator(".tt").click();
    await page.locator('[data-action="bulk-trash"]').click();
    assert.equal(
      await confirm.locator("[data-confirm-title]").textContent(),
      "Move 2 collections to Trash?",
    );
    const said = (await confirm.locator("[data-confirm-body]").textContent()) ?? "";
    for (const part of [AUTH, ONBOARDING, "1 public link stops working until then"])
      assert.ok(said.includes(part), said);
    await noViolations("the bulk dialog");
    await reloads(() => ok.click());
    assert.equal(await success.locator(".tt").textContent(), "Moved 2 collections to Trash");
    assert.deepEqual([await state(AUTH), await state(ONBOARDING)], ["trash", "trash"]);
    assert.equal(await toggle.textContent(), "Select");

    // One refused by the writer: the other goes, the page reloads, and the refused row is still
    // selected, with its reason, under a toast that clears the bar.
    await toggle.click();
    const refused = await idOf(EVAL);
    const refuse = `**/api/collections/${refused}`;
    await page.route(refuse, (route) =>
      route.request().method() === "DELETE"
        ? route.fulfill({
            status: 500,
            json: { error: { code: "internal_error", message: "disk full" } },
          })
        : route.fallback(),
    );
    await row(EVAL).locator(".tt").click();
    await row(AUDIT).locator(".tt").click();
    await page.locator('[data-action="bulk-trash"]').click();
    await reloads(() => ok.click());
    await error.locator(".tt").waitFor();
    assert.equal(
      await error.locator(".tt").textContent(),
      "Moved 1 collection to Trash. 1 failed.",
    );
    assert.deepEqual([await state(EVAL), await state(AUDIT)], ["live", "trash"]);
    assert.equal(await count.textContent(), "1 selected");
    assert.equal(await row(EVAL).locator(".pick input").isChecked(), true);
    assert.match(
      (await row(EVAL).locator(".rowerr").textContent()) ?? "",
      /The writer hit an error/,
    );
    const [barBox, toastBox] = [await bar.boundingBox(), await error.boundingBox()];
    assert.ok(barBox && toastBox && toastBox.y + toastBox.height <= barBox.y, "toast over the bar");
    assert.ok((await clearance("first")) >= 0, "the toast covers the refused row's reason");
    await lastIsClear("a refused row");
    await noViolations("a failed row");
    // Nothing worked at all: the dialog says why and stays open.
    await page.locator('[data-action="bulk-trash"]').click();
    await ok.click();
    await page.waitForFunction(`document.querySelector("[data-confirm-error]").textContent !== ""`);
    assert.equal(await confirm.isVisible(), true);
    await confirm.locator("[data-confirm-cancel]").click();
    await page.unroute(refuse);

    // The writer stops answering midway: no reload; the finished row goes, the rest stay selected,
    // and the ones after the failure weren't tried.
    await page.reload();
    await toggle.click();
    const lost = await idOf(E2E);
    const order = z
      .array(z.string())
      .parse(
        await page.evaluate(
          `[...document.querySelectorAll("[data-select]")].map((row) => row.dataset.select)`,
        ),
      );
    const before = order[order.indexOf(lost) - 1];
    assert.ok(before, "a row above it");
    const tried: string[] = [];
    await page.route("**/api/collections/*", (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      const id = new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
      tried.push(id);
      return id === before ? route.fallback() : route.abort();
    });
    await page.evaluate("window.stillHere = true");
    await all.click();
    for (const id of order.slice(0, order.indexOf(before)))
      // oxlint-disable-next-line eslint/no-await-in-loop -- One page, one click at a time.
      await page.locator(`[data-select="${id}"] .pick input`).click();
    const picked = order.length - order.indexOf(before);
    await page.locator('[data-action="bulk-trash"]').click();
    await ok.click();
    await error.locator(".tt").waitFor();
    assert.equal(await page.evaluate("window.stillHere"), true, "no reload");
    assert.deepEqual(tried, [before, lost]);
    assert.equal(await page.locator(`[data-select="${before}"]`).count(), 0);
    assert.equal(await count.textContent(), `${picked - 1} selected`);
    assert.equal(await page.locator(".rowerr").count(), picked - 1);
    assert.ok((await clearance("first")) >= 0, "the toast covers the first lost row's reason");
    await lastIsClear("lost rows");
    await page.unroute("**/api/collections/*");

    await writer.stop();
  },
};
export default scenario;
