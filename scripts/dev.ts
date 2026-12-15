import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";

const API_PORT = "3001";

/**
 * Runs the local stack with one command, `npm run dev`: the API service (`apps/api/main.ts`) on port 3001 and the Next
 * dev server of `apps/web` on port 3000, with `API_ORIGIN` set to the local API unless the shell sets it. Both read
 * `.env` when it exists. When one process ends, or on Ctrl+C, the other one is stopped too.
 */
function main(): void {
  const env = existsSync(".env") ? ["--env-file=.env"] : [];
  const children: ChildProcess[] = [
    spawn(process.execPath, [...env, "--conditions=react-server", "--watch", "apps/api/main.ts"], {
      stdio: "inherit",
      env: { ...process.env, PORT: API_PORT },
    }),
    spawn(process.execPath, [...env, "node_modules/next/dist/bin/next", "dev", "apps/web"], {
      stdio: "inherit",
      env: { ...process.env, API_ORIGIN: process.env.API_ORIGIN ?? `http://localhost:${API_PORT}` },
    }),
  ];
  const stop = () => children.forEach((child) => child.exitCode === null && child.kill());
  children.forEach((child) => child.on("exit", stop));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main();
