import { AppError } from "./http.ts";

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new AppError("CONFIG_MISSING", `Missing environment variable ${name}`);
  return value;
}

export function optionalEnv(name: string): string | undefined {
  return process.env[name] || undefined;
}
