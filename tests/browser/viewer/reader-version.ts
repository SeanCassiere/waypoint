import { z } from "zod";

import { assert, startHttpServer, startWriter, type ViewerScenario } from "../harness.ts";

const status = z.object({
  version: z.string(),
  reader: z.object({ version: z.string().nullable(), status: z.string() }),
});

export default {
  name: "Status checks the public reader in the background and caches its version",
  async run(ctx) {
    for (const expected of ["current", "different", "unreachable"]) {
      let calls = 0;
      let version = "";
      const release = Promise.withResolvers<void>();
      const reader = await startHttpServer((req, res) => {
        calls++;
        assert.equal(req.url, "/healthz");
        assert.equal(req.headers.authorization, undefined);
        assert.equal(req.headers.cookie, undefined);
        void release.promise.then(() => {
          if (expected === "unreachable") res.writeHead(302, { location: "/should-not-follow" });
          else res.setHeader("X-Waypoint-Version", version);
          res.end("ok");
        });
      });
      const writer = await startWriter({ env: { WAYPOINT_PUBLIC_BASE_URL: reader.origin } });
      try {
        const get = async () =>
          status.parse(await (await fetch(writer.base + "/api/status")).json());
        const first = await get();
        assert.equal(first.reader.status, "checking");
        version = expected === "current" ? first.version : "0.0.0";
        release.resolve();
        const { page } = await ctx.newPage();
        await page.goto(writer.base + "/status");
        for (let i = 0; i < 20 && (await get()).reader.status === "checking"; i++)
          await page.waitForTimeout(50);
        assert.deepEqual((await get()).reader, {
          status: expected,
          version: expected === "unreachable" ? null : version,
        });
        await page.reload();
        assert.equal(
          await page.locator("[data-reader-version]").textContent(),
          expected === "unreachable" ? "unreachable" : version,
        );
        assert.equal(
          (await page.locator("main").innerText()).includes("differs from writer"),
          expected === "different",
        );
        assert.equal(calls, 1);
      } finally {
        release.resolve();
        await writer.stop();
        await reader.stop();
      }
    }
  },
} satisfies ViewerScenario;
