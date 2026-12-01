/** Parameter readers for RPC handlers; each throws `invalidParams` with the offending field name. */
import { RPC_ERRORS, RpcError } from "./core";

type Params = Record<string, unknown>;

const invalid = (field: string, reason: string) =>
  new RpcError(RPC_ERRORS.invalidParams, `Invalid params: ${field} ${reason}`, { field });

/** Reads a required trimmed string within length bounds. */
export function str(p: Params, field: string, max = 255, min = 1): string {
  const value = p[field];
  if (typeof value !== "string") {
    throw invalid(field, "must be a string");
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw invalid(field, `must be ${min}-${max} characters`);
  }
  return trimmed;
}

/** Reads an optional string; `undefined`/`null` yield `null`. */
export const optStr = (p: Params, field: string, max = 255): string | null =>
  p[field] === undefined || p[field] === null || p[field] === "" ? null : str(p, field, max);

/** Reads a string from an allowed set. */
export function oneOf<T extends string>(p: Params, field: string, allowed: readonly T[], fallback?: T): T {
  const value = p[field] ?? fallback;
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw invalid(field, `must be one of ${allowed.join(", ")}`);
  }
  return value as T;
}

/** Reads an integer within bounds, falling back when absent. */
export function int(p: Params, field: string, min: number, max: number, fallback: number): number {
  const value = p[field] ?? fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw invalid(field, `must be an integer between ${min} and ${max}`);
  }
  return value;
}

/** Reads a boolean. */
export function bool(p: Params, field: string, fallback?: boolean): boolean {
  const value = p[field] ?? fallback;
  if (typeof value !== "boolean") {
    throw invalid(field, "must be a boolean");
  }
  return value;
}

/** Reads and normalizes an email address. */
export function email(p: Params, field = "email"): string {
  const value = str(p, field, 254, 3).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    throw invalid(field, "must be an email address");
  }
  return value;
}

/** Reads a URL slug (`lowercase-words-123`). */
export function slug(p: Params, field = "slug"): string {
  const value = str(p, field, 191);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) {
    throw invalid(field, "must be lowercase words separated by hyphens");
  }
  return value;
}

/** Page/limit pagination with a hard cap. */
export function paging(p: Params, maxLimit = 100): { limit: number; offset: number; page: number } {
  const page = int(p, "page", 1, 100_000, 1);
  const limit = int(p, "limit", 1, maxLimit, 20);
  return { page, limit, offset: (page - 1) * limit };
}
