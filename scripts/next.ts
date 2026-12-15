import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

/**
 * The arguments that start the Next CLI for `apps/web` with `command` (dev, build or start). It passes no
 * `--env-file` flag: Next puts the flags of its own process into `NODE_OPTIONS` for its workers, and Node refuses
 * `--env-file` there, so `loadDotEnv` puts the values into the environment instead.
 */
export function nextArgs(command: string, extra: string[] = []): string[] {
  return ["node_modules/next/dist/bin/next", command, "apps/web", ...extra];
}

/** Reads `.env` of the repository root into `process.env` when the file exists. A value that the shell set wins. */
export function loadDotEnv(file = ".env"): void {
  if (existsSync(file)) process.loadEnvFile(file);
}

/**
 * Runs `node scripts/next.ts <dev|build|start> [args]`: it reads `.env`, starts the Next CLI for `apps/web` with the
 * same environment, and exits with its code.
 */
function main(): void {
  const [command = "dev", ...extra] = process.argv.slice(2);
  loadDotEnv();
  const child = spawn(process.execPath, nextArgs(command, extra), { stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 1));
}

if ((import.meta as ImportMeta & { main?: boolean }).main) main();
