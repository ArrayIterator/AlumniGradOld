export async function hashPassword(password: string, memoryCost = 20 * 1024) {
  if (!Number.isInteger(memoryCost) || memoryCost < 8 * 1024) {
    throw new Error("Argon2id requires at least 8 MiB of memory");
  }
  return Bun.password.hash(password, { algorithm: "argon2id", memoryCost });
}

export function verifyPassword(password: string, hash: string) {
  return Bun.password.verify(password, hash, "argon2id");
}
