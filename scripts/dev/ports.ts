/** A port given on the command line as `--name`. */
export function parsePort(name: string, text: string): number {
  const port = Number(text);
  if (!/^\d+$/.test(text) || port < 1 || port > 65535)
    throw new Error(`--${name} must be a port from 1 to 65535`);
  return port;
}

/** The error for a port something else listens on. */
export const portTaken = (what: string, name: string, port: number, cause?: unknown): Error =>
  new Error(
    `Port ${port} is taken, so the ${what} can't start. Stop what's using it (another pnpm dev?) or choose another with --${name} <n>.`,
    { cause },
  );
