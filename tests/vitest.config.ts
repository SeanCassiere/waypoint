import { packageTests } from "../vitest.shared.ts";

export default packageTests({
  include: ["*.test.ts"],
  // Says so when the `pnpm dev:stack` test was skipped.
  globalSetup: ["../scripts/tursodb.ts"],
});
