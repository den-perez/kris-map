-- Copy of the projects-map D1 schema as of 2026-12-02, used by smoke-test.sh for a local database.
CREATE TABLE companies (id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, plan TEXT NOT NULL DEFAULT 'trial', created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE memberships (company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer', 'editor', 'admin')), added_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (company_id, user_id));
CREATE INDEX memberships_by_user ON memberships(user_id);
CREATE TABLE maps (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE, key TEXT NOT NULL, name TEXT NOT NULL, UNIQUE (company_id, key));
CREATE TABLE projects (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE, map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE, name TEXT NOT NULL, record_type TEXT, category TEXT, tier TEXT, status TEXT, zone TEXT, address TEXT, start_date TEXT, end_date TEXT, general_contractor TEXT, value_usd INTEGER, notes TEXT, lat REAL, lng REAL, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), updated_by INTEGER REFERENCES users(id), deleted_at TEXT, deleted_by INTEGER REFERENCES users(id), geocode_failed TEXT);
CREATE INDEX projects_by_map ON projects(company_id, map_id, deleted_at);
-- Added 2026-12-03 for placeProjects in index.js: the address no lookup could place, and a small index of the projects it looks at.
CREATE INDEX projects_unplaced ON projects(id) WHERE lat IS NULL OR lng IS NULL;
CREATE TABLE project_changes (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE, user_id INTEGER REFERENCES users(id), action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore')), changes TEXT, at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX project_changes_by_project ON project_changes(project_id, at);
CREATE TABLE stars (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, starred_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (user_id, project_id));
-- Added 2026-12-03: messages from the landing page's contact form (POST /contact).
CREATE TABLE contact_requests (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, company TEXT, message TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
-- Added 2026-12-04: which maps each person can open (admins open every map). Run once on an existing database; the second
-- statement gives everyone who is already a member every map they had before.
CREATE TABLE map_access (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE, PRIMARY KEY (user_id, map_id));
-- INSERT INTO map_access (user_id, map_id) SELECT m.user_id, mp.id FROM memberships m JOIN maps mp ON mp.company_id = m.company_id;
-- Added 2026-12-04: emails about $1B+ projects. email_alerts is each person's on/off (on by default); alerted_at is set on a
-- project once its alert has been sent, so it never repeats. The UPDATE marks every project already at $1B+ as done, so
-- turning the emails on doesn't send one for each. Run these once on an existing database.
ALTER TABLE users ADD COLUMN email_alerts INTEGER NOT NULL DEFAULT 1;
ALTER TABLE projects ADD COLUMN alerted_at TEXT;
UPDATE projects SET alerted_at = datetime('now') WHERE value_usd >= 1000000000;
-- Added 2026-12-04: the Admin page's Alerts tab. alert_usd is the amount that triggers an email (default $1 billion) and
-- alerts_on pauses all of them; alert_log keeps the result of each email sent. Run these once on an existing database.
ALTER TABLE companies ADD COLUMN alert_usd INTEGER NOT NULL DEFAULT 1000000000;
ALTER TABLE companies ADD COLUMN alerts_on INTEGER NOT NULL DEFAULT 1;
CREATE TABLE alert_log (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE, project_id INTEGER, project_name TEXT, email TEXT NOT NULL, status TEXT NOT NULL, error TEXT, at TEXT NOT NULL DEFAULT (datetime('now')));
-- Added 2026-12-04: Admin tabs. last_seen is when someone last used the map (Manage Access shows it); handled_at marks a
-- contact-form message as dealt with. Run these once on an existing database.
ALTER TABLE users ADD COLUMN last_seen TEXT;
ALTER TABLE contact_requests ADD COLUMN handled_at TEXT;
-- Added 2026-12-04: the contact form's per-visitor limit (a keyed hash of the sender's address). Run once on an existing database.
ALTER TABLE contact_requests ADD COLUMN sender TEXT;
-- Added 2026-12-05: a map with hidden_at set doesn't show anywhere (switcher, Manage Access, alert emails) but keeps all its
-- projects, history and stars. Hide one with UPDATE maps SET hidden_at = datetime('now') WHERE key = 'us'; show it again
-- with hidden_at = NULL. Run the ALTER once on an existing database, before deploying the API that uses it.
ALTER TABLE maps ADD COLUMN hidden_at TEXT;
-- Added 2026-12-05: the every-minute $1B check (alertMissed) read the whole projects table, and the whole alert_log once for
-- each recent project. These let it read just the recent projects not yet emailed about (on the live database: 14,705 rows a
-- run down to about 600). Run once on an existing database.
CREATE INDEX projects_unalerted ON projects(created_at) WHERE alerted_at IS NULL AND deleted_at IS NULL;
CREATE INDEX alert_log_by_project ON alert_log(project_id);
