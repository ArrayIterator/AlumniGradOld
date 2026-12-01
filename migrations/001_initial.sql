CREATE TABLE IF NOT EXISTS modules (
  name TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO modules (name, enabled) VALUES
  ('ai-mcp', 0), ('forum', 0), ('events', 0), ('certificates', 0);

CREATE TABLE IF NOT EXISTS content (
  kind TEXT NOT NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  published INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (kind, slug)
);
