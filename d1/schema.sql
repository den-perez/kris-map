-- Projects Map on Cloudflare D1 (SQLite). One database serves every customer company;
-- every company-owned row carries company_id, and the Worker filters on it on every query.

-- D1 enforces foreign keys by default.

-- A paying customer (or Kris's own company).
CREATE TABLE companies (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,          -- used in URLs, e.g. texdirt.com/acme
  plan        TEXT NOT NULL DEFAULT 'trial', -- trial | active | past_due | canceled (set by billing later)
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Anyone who can sign in. Sign-in stays Google: the Worker matches the verified Google email.
CREATE TABLE users (
  id          INTEGER PRIMARY KEY,
  email       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Who belongs to which company, and what they may do there.
-- viewer = see the map; editor = also edit and delete projects; admin = also manage people.
-- Replaces the sheet's Access tab and editor list.
CREATE TABLE memberships (
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer', 'editor', 'admin')),
  added_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (company_id, user_id)
);
CREATE INDEX memberships_by_user ON memberships(user_id);

-- A company can keep several maps, like today's "austin" and "us" sheets.
CREATE TABLE maps (
  id          INTEGER PRIMARY KEY,
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,                 -- ?sheet=<key> in today's URLs
  name        TEXT NOT NULL,
  UNIQUE (company_id, key)
);

-- One row per project (today: one row on the Master tab).
CREATE TABLE projects (
  id                  INTEGER PRIMARY KEY,
  company_id          INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  map_id              INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  record_type         TEXT,                  -- Project | Facility | Contractor
  category            TEXT,
  tier                TEXT,                  -- 'Tier 1'..'Tier 4' as in the sheet
  status              TEXT,
  zone                TEXT,
  address             TEXT,
  start_date          TEXT,                  -- 'YYYY-MM-DD' (first of month when only a month is known)
  end_date            TEXT,
  general_contractor  TEXT,
  value_usd           INTEGER,               -- whole dollars; the map shows $4.2B / $310M
  notes               TEXT,
  lat                 REAL,
  lng                 REAL,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by          INTEGER REFERENCES users(id),
  deleted_at          TEXT,                  -- soft delete, like today's Deleted tab
  deleted_by          INTEGER REFERENCES users(id)
);
CREATE INDEX projects_by_map ON projects(company_id, map_id, deleted_at);

-- Every edit and delete, with who did it. Today these all show as the script owner in the sheet's history.
CREATE TABLE project_changes (
  id          INTEGER PRIMARY KEY,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id),
  action      TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore')),
  changes     TEXT,                          -- JSON: {"status": ["Planning", "Active"], ...}
  at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX project_changes_by_project ON project_changes(project_id, at);

-- Stars follow the person across devices (today they live in each browser).
CREATE TABLE stars (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  starred_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, project_id)
);
