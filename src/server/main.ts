/**
 * Server entry point and CLI.
 *
 * ```sh
 * bun src/server/main.ts serve        # migrate, seed and listen on LISTEN (default 3000)
 * bun src/server/main.ts migrate      # apply pending migrations
 * bun src/server/main.ts user:create --email a@b.c --username admin --name "Admin" [--role superadmin]
 * ```
 * `user:create` reads the password from `ADMIN_PASSWORD` or prompts for it, so it never lands in shell history.
 */
import { lstat, mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { createUser } from "./accounts";
import { createApp } from "./app";
import { purgeExpiredSessions } from "./auth/sessions";
import { type Config, loadConfig } from "./config";
import { openDatabase } from "./db";
import { migrate } from "./db/migrate";
import { seed } from "./db/seed";
import { registry } from "./rpc/registry";
import { MemoryRateLimiter } from "./security/rate-limit";
import { SettingsStore } from "./settings-store";

async function open(config: Config) {
  if (config.databaseUrl.startsWith("sqlite://")) {
    await mkdir(dirname(config.databaseUrl.slice("sqlite://".length)), { recursive: true });
  }
  const db = await openDatabase(config.databaseUrl);
  const applied = await migrate(db);
  if (applied.length) {
    console.log(`applied migrations: ${applied.join(", ")}`);
  }
  await seed(db);
  return db;
}

async function serve(config: Config) {
  const db = await open(config);
  const fetch = createApp(
    { db, config, settings: new SettingsStore(db), limiter: new MemoryRateLimiter() },
    registry,
  );
  const common = { fetch, maxRequestBodySize: 64 * 1024 * 1024, development: false } as const;
  if (config.listen.kind === "unix") {
    const existing = await lstat(config.listen.path).catch(() => null);
    if (existing && !existing.isSocket()) {
      throw new Error(`${config.listen.path} exists and is not a socket`);
    }
    if (existing) {
      await rm(config.listen.path);
    }
  }
  const server =
    config.listen.kind === "unix"
      ? Bun.serve({ ...common, unix: config.listen.path })
      : Bun.serve({ ...common, hostname: config.listen.hostname, port: config.listen.port });
  const where = config.listen.kind === "unix" ? `unix:${config.listen.path}` : server.url.href;
  console.log(`AlumniGrad ${config.buildId} listening on ${where}`);
  const sweep = setInterval(() => void purgeExpiredSessions(db).catch(() => {}), 60 * 60 * 1000);
  const shutdown = async () => {
    clearInterval(sweep);
    await server.stop();
    await db.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function userCreate(config: Config, args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      email: { type: "string" },
      username: { type: "string" },
      name: { type: "string" },
      role: { type: "string", multiple: true },
    },
  });
  if (!values.email || !values.username || !values.name) {
    throw new Error("--email, --username and --name are required");
  }
  const password = process.env.ADMIN_PASSWORD ?? prompt("Password:") ?? "";
  const db = await open(config);
  const id = await createUser(
    db,
    {
      email: values.email.toLowerCase(),
      username: values.username.toLowerCase(),
      displayName: values.name,
      password,
      status: "active",
      roles: values.role ?? ["superadmin"],
    },
    await new SettingsStore(db).get(),
  );
  console.log(`created user ${id}`);
  await db.close();
}

const [command = "serve", ...rest] = process.argv.slice(2);
const config = loadConfig();
try {
  if (command === "serve") {
    await serve(config);
  } else if (command === "migrate") {
    await (await open(config)).close();
  } else if (command === "user:create") {
    await userCreate(config, rest);
  } else {
    throw new Error(`Unknown command: ${command}`);
  }
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
