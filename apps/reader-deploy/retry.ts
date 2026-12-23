import { setTimeout as sleep } from "node:timers/promises";

// Only messages constructed here or at explicitly labelled call sites may reach
// the container log. In particular, never stringify a fetch or child-process error.
export class Failure extends Error {
  readonly retryAfter?: number;
  constructor(reason: string, retryAfter?: number) {
    super(reason);
    if (retryAfter !== undefined) this.retryAfter = retryAfter;
  }
}

export function safeFailure(error: unknown, label: string) {
  return error instanceof Failure ? error : new Failure(label + " failed");
}

export async function stage<T>(name: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw safeFailure(error, name);
  }
}

export async function start(
  attempt: (fresh: boolean) => Promise<void>,
  {
    check = false,
    wait = sleep,
    log = console.error,
    now = Date.now,
  }: {
    check?: boolean;
    wait?: (ms: number) => Promise<void>;
    log?: (line: string) => void;
    now?: () => number;
  } = {},
) {
  let delay = 30000;
  let fresh = true;
  for (;;) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One deployment at a time.
      await attempt(fresh);
      return true;
    } catch (error) {
      const failure = safeFailure(error, "Settings");
      const pause = failure.retryAfter ?? delay;
      const next = check ? "" : ". Next attempt " + new Date(now() + pause).toISOString();
      log("Reader deployment: " + failure.message + next);
      if (check) return false;
      fresh = false;
      // oxlint-disable-next-line eslint/no-await-in-loop -- Do not start another attempt during cooldown.
      await wait(pause);
      delay = Math.min(delay * 2, 900000);
    }
  }
}
