// Ties a command to the process that started this one (stack.ts), which runs it as the leader of
// its own process group: `tether.ts <command> <argument>…`. If that process is gone, however it
// ended, the whole group is killed, so nothing is left holding a port. Otherwise this exits when
// the command does, and the starter kills what's left of the group (Wrangler leaves its workerd
// behind when it's killed).
import { spawn } from "node:child_process";

const [command = "", ...args] = process.argv.slice(2);
process.on("disconnect", () => process.kill(-process.pid, "SIGKILL"));
// Signals go to the whole group: the command decides when to stop, and this waits for it.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => undefined);
const child = spawn(command, args, { stdio: "inherit" });
child.once("error", (error) => {
  console.error(String(error));
  process.exit(1);
});
child.once("exit", (code) => process.exit(code ?? 1));
