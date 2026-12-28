/** A port given on the command line as `--name`. */
export function parsePort(name: string, text: string): number {
  const port = Number(text);
  if (!/^\d+$/.test(text) || port < 1 || port > 65535)
    throw new Error(`--${name} must be a port from 1 to 65535`);
  return port;
}

/** Explains a failure to listen, if it's that something else has the port `--name` chose. */
export function listenError(what: string, name: string, port: number, error: unknown): unknown {
  if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE")) return error;
  return new Error(
    `Port ${port} is taken, so the ${what} can't start. Stop what's using it (another pnpm dev or pnpm dev:stack?) or choose another with --${name} <n>.`,
    { cause: error },
  );
}
