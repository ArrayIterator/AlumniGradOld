/**
 * Argon2id password hashing via `Bun.password`. Cost comes from the superadmin settings and is
 * clamped to the policy floor in `src/shared/policy.ts`. `Bun.password` does not expose a
 * parallelism option, so hashes are produced with p=1 (the policy minimum).
 */
import { ARGON2ID_POLICY } from "../../shared/policy";

/** Argon2id cost inputs taken from settings. */
export interface Argon2Cost {
  argonMemoryKib: number;
}

/** Iterations used for every hash. */
export const ARGON2_TIME_COST = 2;

/** Minimum and maximum accepted password lengths. */
export const PASSWORD_LIMITS = { min: 10, max: 256 } as const;

const memoryCost = (cost: Argon2Cost) => Math.max(cost.argonMemoryKib, ARGON2ID_POLICY.minMemoryKib);

/**
 * Validates a new password's length (Argon2 has no truncation issue, but unbounded input is a DoS vector).
 * @returns an error message, or `null`.
 */
export function validatePassword(password: unknown): string | null {
  if (typeof password !== "string") {
    return "Password is required.";
  }
  if (password.length < PASSWORD_LIMITS.min) {
    return `Password must be at least ${PASSWORD_LIMITS.min} characters.`;
  }
  if (password.length > PASSWORD_LIMITS.max) {
    return `Password must be at most ${PASSWORD_LIMITS.max} characters.`;
  }
  return null;
}

/** Hashes a password into a PHC string (`$argon2id$v=19$m=…,t=…,p=…$…`). */
export const hashPassword = (password: string, cost: Argon2Cost): Promise<string> =>
  Bun.password.hash(password, {
    algorithm: "argon2id",
    memoryCost: memoryCost(cost),
    timeCost: ARGON2_TIME_COST,
  });

let dummyHash: Promise<string> | null = null;

/**
 * Verifies a password. When `hash` is null (unknown account or no password set) a dummy hash is
 * still verified so response time does not reveal whether the account exists.
 */
export async function verifyPassword(password: string, hash: string | null): Promise<boolean> {
  if (!hash) {
    dummyHash ??= hashPassword("dummy-password-for-timing", {
      argonMemoryKib: ARGON2ID_POLICY.defaultMemoryKib,
    });
    await Bun.password.verify(password, await dummyHash);
    return false;
  }
  try {
    return await Bun.password.verify(password, hash);
  } catch {
    return false;
  }
}

/** True when a stored hash was produced with weaker settings than the current ones. */
export function needsRehash(hash: string, cost: Argon2Cost): boolean {
  const match = /^\$argon2id\$v=\d+\$m=(\d+),t=(\d+),p=\d+\$/.exec(hash);
  if (!match) {
    return true;
  }
  return Number(match[1]) < memoryCost(cost) || Number(match[2]) < ARGON2_TIME_COST;
}
