# D1 database (in progress)

The SQL version of the map's data, on Cloudflare D1 in Kris's Cloudflare account
(database `projects-map`, id `4963b12c-87a5-4013-80fd-67e7222d2daf`). The live map still reads the Google Sheets;
nothing uses this database yet.

- `schema.sql`: the tables. One database holds every customer company; each company's rows carry `company_id`.
- `seed.sql`: fictional demo data (company "Demo Construction Co.", people at example.com, 70 made-up projects).

| Today (Google Sheet) | D1 |
|---|---|
| Master tab rows | `projects` |
| `austin` / `us` sheets | `maps` |
| Access tab + sheet editors | `users` + `memberships` (role: viewer, editor, admin) |
| Deleted tab | `projects.deleted_at` / `deleted_by` |
| Sheet version history (shows the script owner) | `project_changes` (shows the real person) |
| Stars saved in each browser | `stars` (follow the person across devices) |

To rebuild from scratch: run `schema.sql`, then `seed.sql`, against an empty database
(`npx wrangler d1 execute projects-map --remote --file=d1/schema.sql`, then the same with `seed.sql`).

Next: give the Worker a D1 binding and read and write projects from it instead of the stored sheet copy.
