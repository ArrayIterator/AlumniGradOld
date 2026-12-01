import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { moduleNames, type Modules } from "../shared/types";

export function openDatabase(path: string) {
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(readFileSync(new URL("../../migrations/001_initial.sql", import.meta.url), "utf8"));
  return db;
}

export function getModules(db: Database): Modules {
  const modules = Object.fromEntries(moduleNames.map((name) => [name, false])) as Modules;
  const rows = db.query("SELECT name, enabled FROM modules").all() as { name: string; enabled: number }[];
  for (const row of rows) {
    if (moduleNames.includes(row.name as (typeof moduleNames)[number])) {
      modules[row.name as (typeof moduleNames)[number]] = row.enabled === 1;
    }
  }
  return modules;
}

export function getContent(db: Database, kind: string, slug: string) {
  return db.query("SELECT title, description, body FROM content WHERE kind = ? AND slug = ? AND published = 1")
    .get(kind, slug) as { title: string; description: string; body: string } | null;
}
