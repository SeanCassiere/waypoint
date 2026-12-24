// Lets the reader's Turso client talk to a local `tursodb --sync-server` for `pnpm dev:stack`.
// The client (@tursodatabase/serverless) reads through `/v3/cursor`, which Turso Cloud has and the
// local server doesn't: that one only takes `execute` and `batch` requests at `/v2/pipeline`
// (docs/turso-sync-notes.md). It checks no token, so it can't catch a missing permission.

interface StepResult {
  cols: unknown[];
  rows: unknown[];
  affected_row_count: number;
  last_insert_rowid: string | null;
}
interface BatchResult {
  step_results: (StepResult | null)[];
  step_errors: (object | null)[];
}
/** What `/v2/pipeline` answers to one `batch` request. */
interface PipelineAnswer {
  results: (
    | { type: "ok"; response: { type: "batch"; result: BatchResult } }
    | { type: "error"; error: object }
  )[];
}

/** The cursor's entries for a batch: each step's rows one by one, or its error. */
function* entries({ step_results: results, step_errors: errors }: BatchResult): Generator<object> {
  for (const [step, result] of results.entries()) {
    const error = errors[step];
    if (error) yield { type: "step_error", step, error };
    // Neither a result nor an error: a step whose condition wasn't met.
    if (!result) continue;
    yield { type: "step_begin", step, cols: result.cols };
    for (const row of result.rows) yield { type: "row", row };
    yield {
      type: "step_end",
      affected_row_count: result.affected_row_count,
      last_insert_rowid: result.last_insert_rowid,
    };
  }
}

function refuse(status: number, message: string): Response {
  console.error(`The database translator failed: ${message}`);
  return Response.json({ message }, { status });
}

/** Answers `/v3/cursor` from the sync server at `server`, and refuses anything else out loud. */
export function cursorHandler(server: string): (request: Request) => Promise<Response> {
  return async (request) => {
    const { pathname } = new URL(request.url);
    if (request.method !== "POST" || pathname !== "/v3/cursor")
      return refuse(
        501,
        `${request.method} ${pathname} isn't supported (scripts/dev/turso-cursor.ts)`,
      );
    try {
      // The reader's own client and the pinned tursodb are the only two that talk here.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const { baton, batch, ...rest } = (await request.json()) as Record<string, unknown>;
      if (baton !== null) return refuse(501, "a stream kept open between requests isn't supported");
      if (Object.keys(rest).length > 0)
        return refuse(501, `a cursor request with ${Object.keys(rest).join(", ")} isn't supported`);
      const response = await fetch(`${server}/v2/pipeline`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requests: [{ type: "batch", batch }] }),
        signal: request.signal,
      });
      if (!response.ok)
        return refuse(502, `tursodb answered ${response.status}: ${await response.text()}`);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const [result] = ((await response.json()) as PipelineAnswer).results;
      if (!result) return refuse(502, "tursodb answered without a result");
      const lines =
        result.type === "ok"
          ? entries(result.response.result)
          : [{ type: "error", error: result.error }];
      return new Response(
        [{ baton: null, base_url: null }, ...lines]
          .map((line) => `${JSON.stringify(line)}\n`)
          .join(""),
      );
    } catch (error) {
      return refuse(502, String(error));
    }
  };
}
