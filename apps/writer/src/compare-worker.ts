// The diff worker thread started by DiffWorkers (compare.ts): one job at a time, a diff, a
// batch of Changes-page Markdown fragments or the syntax colours of a diff's lines. A bundle entry
// of its own (dist/compare-worker.js).
import { parentPort } from "node:worker_threads";

import { DIFF_TIME_BUDGET_MS, diffFile, type WorkerJob } from "./compare.ts";

if (!parentPort) throw new Error("The diff worker requires a parent port");
const port = parentPort;
// Loaded only here: the renderer is heavy, and only workers render fragments and colours.
const { highlightRows, relativeLinkResolver, renderFragments } = await import("@waypoint/render");
async function run(job: WorkerJob): Promise<void> {
  const result =
    job.kind === "diff"
      ? diffFile(job.file, job.base, job.head, job.mode)
      : job.kind === "highlight"
        ? await highlightRows(job)
        : renderFragments(
            job.sources,
            DIFF_TIME_BUDGET_MS,
            job.links ? relativeLinkResolver(job.links) : undefined,
          );
  port.postMessage(result, []);
}
port.on("message", (job: WorkerJob) => void run(job));
