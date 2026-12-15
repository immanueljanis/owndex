import { spawn, type ChildProcess } from "node:child_process";
import { loadDotEnv, nextArgs } from "./next.ts";

const API_PORT = "3001";

/**
 * The arguments that start the API service in watch mode. Like `nextArgs`, they hold no `--env-file` flag: `.env` is
 * read into the environment once, by `loadDotEnv`.
 */
export function apiArgs(): string[] {
  return ["--conditions=react-server", "--watch", "apps/api/main.ts"];
}

/**
 * Runs the local stack with one command, `npm run dev`: the API service (`apps/api/main.ts`) on port 3001 and the Next
 * dev server of `apps/web` on port 3000, with `API_ORIGIN` set to the local API unless the shell sets it. Both get the
 * values of `.env` when it exists. When one process ends, or on Ctrl+C, the other one is stopped too.
 */
function main(): void {
  loadDotEnv();
  const children: ChildProcess[] = [
    spawn(process.execPath, apiArgs(), { stdio: "inherit", env: { ...process.env, PORT: API_PORT } }),
    spawn(process.execPath, nextArgs("dev"), {
      stdio: "inherit",
      env: { ...process.env, API_ORIGIN: process.env.API_ORIGIN ?? `http://localhost:${API_PORT}` },
    }),
  ];
  const stop = () => children.forEach((child) => child.exitCode === null && child.kill());
  children.forEach((child) => child.on("exit", stop));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if ((import.meta as ImportMeta & { main?: boolean }).main) main();
