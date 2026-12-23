import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

it("gates the reader on the complete synced schema exercised by the reader probes", async () => {
  const { waypointMigrations } = await import("../apps/writer/src/migrations.ts");
  const required: unknown = JSON.parse(
    readFileSync(join(import.meta.dirname, "../apps/reader-deploy/migrations.json"), "utf8"),
  );
  expect(required).toEqual(waypointMigrations.map(({ id }) => id));
});
