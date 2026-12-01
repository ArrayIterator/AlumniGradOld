import { createUser } from "../../src/server/accounts";
import { createApp } from "../../src/server/app";
import { loadConfig } from "../../src/server/config";
import { type Db, openDatabase } from "../../src/server/db";
import { migrate } from "../../src/server/db/migrate";
import { seed } from "../../src/server/db/seed";
import { registry } from "../../src/server/rpc/registry";
import { MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { SettingsStore } from "../../src/server/settings-store";

/** Loosely typed JSON-RPC response used by assertions. */
// biome-ignore lint/suspicious/noExplicitAny: assertions drill into arbitrary result shapes.
type Loose = any;
type RpcBody = { result?: Loose; error?: { code: number; message: string; data?: Loose } };

export const SITE = "https://alumni.owlgraduation.example";
export const PASSWORD = "correct horse battery";

/** Opens a migrated, seeded database (SQLite in memory unless a URL is given). */
export async function freshDb(url = ":memory:"): Promise<Db> {
  const db = await openDatabase(url);
  await migrate(db);
  await seed(db);
  return db;
}

/** Boots the full request pipeline over an in-memory database. */
export async function bootApp() {
  const db = await freshDb();
  const settings = new SettingsStore(db);
  const config = loadConfig({ NODE_ENV: "test" });
  const fetch = createApp({ db, config, settings, limiter: new MemoryRateLimiter() }, registry);
  const site = await settings.get();
  const userId = (username: string, roles: string[]) =>
    createUser(
      db,
      {
        email: `${username}@owlgraduation.example`,
        username,
        displayName: username,
        password: PASSWORD,
        status: "active",
        roles,
      },
      site,
    );

  const rpc = async (
    method: string,
    params: object = {},
    auth?: { cookie: string; csrf: string },
    headers: Record<string, string> = {},
  ) => {
    const res = await fetch(
      new Request(`${SITE}/api/rpc`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(auth ? { cookie: auth.cookie, "x-csrf-token": auth.csrf } : {}),
          ...headers,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    return {
      res,
      body: (res.status === 200 ? await res.json() : null) as RpcBody,
    };
  };

  const login = async (scope: "users" | "members", login: string) => {
    const { res, body } = await rpc("auth.login", { scope, login, password: PASSWORD });
    const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
    return { cookie, csrf: body.result?.csrfToken as string };
  };

  const get = (path: string, init: RequestInit = {}) => fetch(new Request(`${SITE}${path}`, init));

  return { db, settings, fetch, rpc, login, get, userId, site };
}
