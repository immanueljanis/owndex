import "server-only";
import { AppError } from "./http.ts";

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new AppError("CONFIG_MISSING", `Missing environment variable ${name}`);
  return value;
}

export function optionalEnv(name: string): string | undefined {
  return process.env[name] || undefined;
}

/**
 * Reads a positive whole number from the environment.
 * An unset, empty, zero, negative, fractional or non-numeric value gives `fallback`, so a typo never turns a cap off.
 */
export function intEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
