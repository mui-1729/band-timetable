CREATE TABLE schedules (
  id TEXT PRIMARY KEY,
  edit_hash TEXT NOT NULL,
  schedule TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
