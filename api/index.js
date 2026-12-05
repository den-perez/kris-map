// Projects API on Cloudflare D1 (test copy; the live map still uses worker/ + the sheets).
// Every request: Authorization: Bearer <pass or Google sign-in token>, plus ?company=<slug>&map=<key>.
//   GET    /projects        → {role, maps:[{key,name}], projects:[…], stars:[id], pass?}   any member (viewer, editor, admin)
//   POST   /stars    body {ids:[id], on}  → {ok:true}   any member: their own stars on this map
//   POST   /projects        body {name, …fields}  → {project}   editor or admin
//   PATCH  /projects/<id>   body {updated_at, …fields} → {project}   editor or admin
//   DELETE /projects/<id>   body {updated_at}          → {ok:true}   editor or admin (soft delete: sets deleted_at)
//   POST   /contact  body {name, email, company?, message}  → {ok:true}   public (the landing page's contact form), saved in contact_requests
//   GET    /messages        → {messages:[…]}  contact-form messages, admin only
//   GET / POST / DELETE /members                        who has access, and to which maps: admin only, see members() below
// updated_at is the project's as the client loaded it: if someone saved it since, the answer is 409
// {error:'changed', project: <as it is now>} and nothing is written, so one person's edit never silently undoes another's.
// Writes are logged to project_changes in the same transaction. Settings: DB (D1 binding), PASS_SECRET (secret).
// Every minute (crons in wrangler.toml) projects that have an address but no map position get one: see placeProjects.
const CLIENT_ID = '208947719457-p29rh0prd0g1ktbjf0obi44l45vke2re.apps.googleusercontent.com';
const PASS_DAYS = 7;
const OWNER = 'texdirt'; // the company whose admins read the contact form's messages (they belong to TexDirt, not to any customer)
const KEY = /^[a-z0-9-]{1,32}$/;
const TEXT = ['name', 'record_type', 'category', 'tier', 'status', 'zone', 'address', 'start_date', 'end_date',
  'general_contractor', 'notes'];
const FIELDS = [...TEXT, 'value_usd', 'lat', 'lng'];
const COLS = 'id, ' + FIELDS.join(', ') + ', updated_at';
const enc = new TextEncoder();
const NOW = "strftime('%Y-%m-%d %H:%M:%f', 'now')"; // to the millisecond, so two saves in one second still differ

export default {
  async fetch(req, env, ctx) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(req.url), p = url.searchParams;
    if (url.pathname === '/unsubscribe') return unsubscribe(req, env, url); // the link in an alert email: no sign-in, a signed link instead
    if (url.pathname === '/contact') return contact(req, env); // the landing page's form: the only route that needs no sign-in
    const [, route, idText, extra] = url.pathname.split('/');
    if (!['projects', 'members', 'messages', 'changes', 'settings', 'alerts', 'positions', 'stars'].includes(route) || extra !== undefined || (route !== 'projects' && idText)) return reply({ error: 'not found' }, 404);
    if (!KEY.test(p.get('company') || '') || !KEY.test(p.get('map') || '')) return reply({ error: 'no map' }, 404);

    const cred = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
    const pass = cred.split('.').length === 2 ? await readPass(cred, env) : null;
    const email = pass ? pass.e : await verifiedEmail(cred);
    if (!email) return reply({ error: 'signin' }, 401);
    const me = await env.DB.prepare(`SELECT u.id AS user_id, u.email_alerts, u.last_seen, m.role, mp.id AS map_id, c.id AS company_id, c.slug
      FROM users u JOIN memberships m ON m.user_id = u.id JOIN companies c ON c.id = m.company_id
      JOIN maps mp ON mp.company_id = c.id WHERE u.email = ? AND c.slug = ? AND mp.key = ? AND mp.hidden_at IS NULL
      AND (m.role = 'admin' OR EXISTS (SELECT 1 FROM map_access a WHERE a.user_id = u.id AND a.map_id = mp.id))`)
      .bind(email, p.get('company'), p.get('map')).first();
    if (!me) {
      // Not on this map. If they can open others in the company, say which, so the page can switch to one of them.
      const { results: maps } = await env.DB.prepare(`SELECT mp.key, mp.name FROM users u JOIN memberships m ON m.user_id = u.id
        JOIN companies c ON c.id = m.company_id JOIN maps mp ON mp.company_id = c.id WHERE u.email = ? AND c.slug = ?
        AND mp.hidden_at IS NULL AND (m.role = 'admin' OR EXISTS (SELECT 1 FROM map_access a WHERE a.user_id = u.id AND a.map_id = mp.id)) ORDER BY mp.id`)
        .bind(email, p.get('company')).all();
      return reply({ error: 'not allowed', email, maps }, 403);
    }
    // When they were last here (members list, Manage Access): written at most once an hour, so it costs next to nothing.
    if (!me.last_seen || Date.parse(me.last_seen.replace(' ', 'T') + 'Z') < Date.now() - 3600e3) {
      ctx.waitUntil(env.DB.prepare("UPDATE users SET last_seen = datetime('now') WHERE id = ?").bind(me.user_id).run());
    }
    if (route === 'members') return members(req, env, me, email);
    if (route === 'messages') return messages(req, env, me);
    if (route === 'changes') return changes(req, env, me, p);
    if (route === 'settings') return settings(req, env, me);
    if (route === 'alerts') return alertSettings(req, env, me, email);
    if (route === 'positions') return positions(req, env, me);
    if (route === 'stars') return stars(req, env, me);

    if (req.method === 'GET' && !idText) {
      // The projects list (2+ MB for the US map) is kept in Cloudflare's cache, labelled with the map's latest change,
      // and passed through untouched: building it costs ~25 ms of Worker CPU, over the free plan's 10 ms.
      // Every save sets updated_at (a delete too), so a save gives a new label and the next load rebuilds it.
      // shortcut: an edit made straight in the database without setting updated_at shows up only after a day.
      const [{ results: [ver] }, { results: maps }, { results: starred }] = await env.DB.batch([
        env.DB.prepare('SELECT count(*) AS n, max(updated_at) AS v FROM projects WHERE company_id = ? AND map_id = ?')
          .bind(me.company_id, me.map_id),
        env.DB.prepare(`SELECT key, name FROM maps mp WHERE company_id = ? AND hidden_at IS NULL AND (? = 'admin' OR EXISTS
          (SELECT 1 FROM map_access a WHERE a.user_id = ? AND a.map_id = mp.id)) ORDER BY id`).bind(me.company_id, me.role, me.user_id), // names for the switcher
        env.DB.prepare(`SELECT s.project_id AS id FROM stars s JOIN projects pr ON pr.id = s.project_id
          WHERE s.user_id = ? AND pr.company_id = ? AND pr.map_id = ? AND pr.deleted_at IS NULL ORDER BY s.project_id`)
          .bind(me.user_id, me.company_id, me.map_id), // this person's own, so not part of the cached list
      ]);
      const key = new Request(`${url.origin}/cached/${me.company_id}/${me.map_id}/${ver.n}/${encodeURIComponent(ver.v)}`);
      let list = await caches.default.match(key);
      if (!list) {
        const { list: json } = await env.DB.prepare(`SELECT json_group_array(json_object(${COLS.split(', ').map(c => `'${c}', ${c}`).join(', ')})) AS list
          FROM (SELECT ${COLS} FROM projects WHERE company_id = ? AND map_id = ? AND deleted_at IS NULL ORDER BY id)`)
          .bind(me.company_id, me.map_id).first();
        list = new Response(json, { headers: { 'Cache-Control': 'max-age=86400' } });
        ctx.waitUntil(caches.default.put(key, list.clone()));
      }
      const out = { role: me.role, maps, alerts: !!me.email_alerts, stars: starred.map(s => s.id) };
      // New pass after a Google sign-in, then renewed daily, same as the sheet's web app.
      if (!pass || pass.x * 1000 - Date.now() < (PASS_DAYS - 1) * 86400000) out.pass = await makePass(email, env);
      return reply(new Blob([JSON.stringify(out).slice(0, -1) + ',"projects":', await list.blob(), '}']));
    }
    if (me.role === 'viewer') return reply({ error: 'read only' }, 403);

    let body = {};
    const text = await req.text();
    if (text) try { body = JSON.parse(text); } catch (e) { body = null; }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ error: 'bad body' }, 400);
    const fields = clean(body);
    if (typeof fields === 'string') return reply({ error: fields }, 400);
    // idSql is '?' (with the id in idArgs) or last_insert_rowid() right after an insert in the same batch.
    // Logged only if the statement before it changed a row (a save refused as 'changed' leaves no entry).
    const log = (idSql, idArgs, action, changes) => env.DB.prepare(`INSERT INTO project_changes
      (project_id, company_id, user_id, action, changes) SELECT ${idSql}, ?, ?, ?, ? WHERE changes() > 0`)
      .bind(...idArgs, me.company_id, me.user_id, action, changes && JSON.stringify(changes));

    if (req.method === 'POST' && !idText) {
      if (!fields.name) return reply({ error: 'name required' }, 400);
      const names = Object.keys(fields);
      const [ins] = await env.DB.batch([
        env.DB.prepare(`INSERT INTO projects (company_id, map_id, updated_by, ${names.join(', ')})
          VALUES (?, ?, ?, ${names.map(() => '?').join(', ')}) RETURNING ${COLS}`)
          .bind(me.company_id, me.map_id, me.user_id, ...Object.values(fields)),
        log('last_insert_rowid()', [], 'create', fields),
      ]);
      ctx.waitUntil(alertBig(env, me, p.get('map'), ins.results[0], null));
      return reply({ project: ins.results[0] }, 201);
    }

    if (!/^\d{1,15}$/.test(idText || '')) return reply({ error: 'not found' }, 404);
    const id = Number(idText);
    const old = await env.DB.prepare(`SELECT ${COLS} FROM projects
      WHERE id = ? AND company_id = ? AND map_id = ? AND deleted_at IS NULL`).bind(id, me.company_id, me.map_id).first();
    if (!old) return reply({ error: 'not found' }, 404);
    if (typeof body.updated_at !== 'string') return reply({ error: 'updated_at required' }, 400);
    const changed = () => reply({ error: 'changed', project: old }, 409);
    if (old.updated_at !== body.updated_at) return changed();

    if (req.method === 'DELETE') {
      const [del] = await env.DB.batch([
        env.DB.prepare(`UPDATE projects SET deleted_at = ${NOW}, updated_at = ${NOW}, deleted_by = ?
          WHERE id = ? AND updated_at = ?`).bind(me.user_id, id, body.updated_at),
        log('?', [id], 'delete', null),
      ]);
      return del.meta.changes ? reply({ ok: true }) : changed(); // saved by someone else in the last instant
    }
    if (req.method === 'PATCH') {
      if (fields.name === null) return reply({ error: 'name required' }, 400);
      const diff = {};
      for (const k in fields) if (fields[k] !== old[k]) diff[k] = [old[k], fields[k]];
      const names = Object.keys(diff);
      if (!names.length) return reply({ project: old });
      const [upd] = await env.DB.batch([
        env.DB.prepare(`UPDATE projects SET ${names.map(k => k + ' = ?').join(', ')}, updated_at = ${NOW},
          updated_by = ? WHERE id = ? AND updated_at = ? RETURNING ${COLS}`)
          .bind(...names.map(k => diff[k][1]), me.user_id, id, body.updated_at),
        log('?', [id], 'update', diff),
      ]);
      if (upd.results.length && diff.value_usd) ctx.waitUntil(alertBig(env, me, p.get('map'), upd.results[0], old.value_usd));
      return upd.results.length ? reply({ project: upd.results[0] }) : changed();
    }
    return reply({ error: 'bad request' }, 405);
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(placeProjects(env)); ctx.waitUntil(alertMissed(env)); },
};

// Projects can reach the database without going through this API (a SQL import, the D1 console), and then no save ever
// calls alertBig. Every minute, send the email for any such project: added in the last CATCHUP_HOURS, at or over its
// company's amount, never emailed about and never tried (a failed send isn't retried every minute). Changing the amount or
// resuming paused emails marks the projects already over it as done (alertSettings), so this never sends a backlog.
const CATCHUP_HOURS = 48;
async function alertMissed(env) {
  if (!env.EMAIL) return;
  try {
    const { results } = await env.DB.prepare(`SELECT ${COLS.split(', ').map(c => 'p.' + c).join(', ')}, p.company_id, p.map_id,
        mp.key AS map_key FROM projects p JOIN companies c ON c.id = p.company_id JOIN maps mp ON mp.id = p.map_id
      WHERE p.alerted_at IS NULL AND p.deleted_at IS NULL AND mp.hidden_at IS NULL AND c.alerts_on = 1
        AND p.value_usd >= coalesce(c.alert_usd, ?)
        AND p.created_at >= datetime('now', ?) AND NOT EXISTS (SELECT 1 FROM alert_log a WHERE a.project_id = p.id)
      ORDER BY p.id LIMIT 10`).bind(BIG_USD, `-${CATCHUP_HOURS} hours`).all();
    for (const p of results) await alertBig(env, { company_id: p.company_id, map_id: p.map_id }, p.map_key, p, null);
  } catch (e) { console.error('alertMissed', e); }
}

// Projects that reach the database without a map position (an import, say; the map's own form always sets one) are
// looked up on OpenStreetMap from their address. A run every minute stops after ~50 s and 40 lookups, so it
// ends before the next one starts and stays within a Worker's 50-request limit, and waits a second between lookups as OpenStreetMap asks; the next run carries on.
// A project no lookup can place keeps that address in geocode_failed, so it isn't tried again until the address changes.
// Placing one sets updated_at, so the next map load shows it, and logs an update with no user (user_id NULL).
const PLACE_SECONDS = 50, PLACE_LOOKUPS = 40;
async function placeProjects(env) {
  const start = Date.now();
  let lookups = 0;
  const { results } = await env.DB.prepare(`SELECT id, company_id, address, updated_at FROM projects
    WHERE (lat IS NULL OR lng IS NULL) AND deleted_at IS NULL AND trim(coalesce(address, '')) != ''
    AND address IS NOT geocode_failed ORDER BY id LIMIT 25`).all();
  for (const p of results) {
    let hit = null;
    for (const q of placeQueries(p.address)) {
      if (Date.now() - start > PLACE_SECONDS * 1000 || lookups >= PLACE_LOOKUPS) return;
      if (lookups++) await new Promise(r => setTimeout(r, 1100));
      hit = await lookUp(q);
      if (hit === undefined) return; // OpenStreetMap is down or refusing: leave everything for the next run
      if (hit) break;
    }
    if (hit) {
      await env.DB.batch([
        env.DB.prepare(`UPDATE projects SET lat = ?, lng = ?, geocode_failed = NULL, updated_at = ${NOW}
          WHERE id = ? AND updated_at = ?`).bind(hit.lat, hit.lng, p.id, p.updated_at),
        env.DB.prepare(`INSERT INTO project_changes (project_id, company_id, user_id, action, changes)
          SELECT ?, ?, NULL, 'update', ? WHERE changes() > 0`)
          .bind(p.id, p.company_id, JSON.stringify({ lat: [null, hit.lat], lng: [null, hit.lng] })),
      ]);
    } else { // checked every way: mark it, without touching updated_at (nothing on the map changes)
      await env.DB.prepare('UPDATE projects SET geocode_failed = address WHERE id = ? AND updated_at = ?')
        .bind(p.id, p.updated_at).run();
    }
  }
}
// What to ask OpenStreetMap, most exact first: search texts, or {postalcode} for a ZIP code's area. Imported addresses
// carry notes and site names, e.g. "Harald (BearKat Wind B), Glasscock County, TX (approximate)": try it without the notes
// in brackets, then drop the leading parts one at a time ("Glasscock County, TX"), down to the town or county and state.
// Just before that last one comes the address's ZIP code on its own, which pins a city address to its part of town
// (a search for "Austin, TX 78753" ignores the ZIP and answers with downtown Austin).
// TxDOT-style road words OpenStreetMap doesn't know are dropped or spelled out: travel direction ("Nb", "SB", "E/B"),
// service road ("Svrd", "Svc Rd"), "IH 35" (Interstate 35), "SH 130" (State Highway 130) and "US 183 Hwy" (US 183).
const ROAD_WORDS = [
  [/\b(?:[NSEW]\/?B|Svrd|Svc Rd)\b\.?/gi, ''],
  [/\bI\.?H\.?[\s-]*(\d+)\b/gi, 'Interstate $1'],
  [/\bS\.?H\.?[\s-]*(\d+)\b/gi, 'State Highway $1'],
  [/\b(US[\s-]*\d+)\s+(?:Hwy|Highway)\b\.?/gi, '$1'],
];
function placeQueries(address) {
  let plain = address.replace(/\s*\([^)]*\)/g, '');
  for (const [words, spelled] of ROAD_WORDS) plain = plain.replace(words, spelled);
  plain = plain.replace(/\s+,/g, ',').replace(/\s+/g, ' ').trim();
  const parts = plain.split(',').map(s => s.trim()).filter(Boolean);
  const out = [plain];
  for (let i = 1; i <= parts.length - 2; i++) out.push(parts.slice(i).join(', '));
  const zip = /\b(\d{5})(?:-\d{4})?\s*$/.exec(parts[parts.length - 1] || '');
  if (zip && out.length > 1) out.splice(out.length - 1, 0, { postalcode: zip[1] });
  const seen = new Set();
  return out.filter(q => { const k = JSON.stringify(q); return !seen.has(k) && seen.add(k) && (typeof q !== 'string' || q.length > 2); });
}
// {lat, lng} for the best match, null for no match, undefined when OpenStreetMap couldn't answer.
async function lookUp(q) {
  const ask = typeof q === 'string' ? 'countrycodes=us&q=' + encodeURIComponent(q) : 'country=us&postalcode=' + q.postalcode;
  try {
    const res = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&' + ask,
      { headers: { 'User-Agent': 'texdirt-projects-map/1.0 (https://texdirt.com)' } });
    if (!res.ok) return undefined;
    const [hit] = await res.json();
    return hit ? { lat: Number(hit.lat), lng: Number(hit.lon) } : null;
  } catch (e) { return undefined; }
}

// Who can open the company's maps, and which of them (admins only). Admins open every map; everyone else only the maps
// listed for them in map_access.
//   GET    /members                     → {me, maps:[{key,name}], members:[{email, role, maps:[key]}]}
//   POST   /members  {email, role, maps?}  adds someone, or changes their role or maps → the list
//          maps: the keys they can open (at least one, except for admins, who always get all). Left out, a new person gets
//          every map and an existing one keeps theirs.
//   DELETE /members  {email}            takes their access away → the list
// Nobody can change or remove themselves, so the company always keeps the admin who is doing it.
async function members(req, env, me, myEmail) {
  if (me.role !== 'admin') return reply({ error: 'not an admin' }, 403);
  const { results: allMaps } = await env.DB.prepare('SELECT key, name FROM maps WHERE company_id = ? AND hidden_at IS NULL ORDER BY id')
    .bind(me.company_id).all();
  if (req.method !== 'GET') {
    let b = null;
    try { b = JSON.parse(await req.text()); } catch (e) { /* checked below */ }
    const email = typeof b?.email === 'string' ? b.email.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply({ error: 'bad email' }, 400);
    if (req.method === 'POST' && b.role === undefined && typeof b.alerts === 'boolean') {
      // Only the $1B email alerts on or off, for someone on this company (an admin may set their own too).
      const done = await env.DB.prepare(`UPDATE users SET email_alerts = ? WHERE email = ? AND id IN
        (SELECT user_id FROM memberships WHERE company_id = ?)`).bind(b.alerts ? 1 : 0, email, me.company_id).run();
      if (!done.meta.changes) return reply({ error: 'not found' }, 404);
    } else if (email === myEmail) return reply({ error: 'yourself' }, 400);
    else if (req.method === 'POST') {
      if (!['viewer', 'editor', 'admin'].includes(b.role)) return reply({ error: 'bad role' }, 400);
      const keys = allMaps.map(m => m.key);
      let want = null; // null: leave their maps as they are (everything, for someone new)
      if (b.role === 'admin') want = keys;
      else if (b.maps !== undefined) {
        if (!Array.isArray(b.maps) || !b.maps.length || b.maps.some(k => !keys.includes(k))) return reply({ error: 'bad maps' }, 400);
        want = [...new Set(b.maps)];
      }
      const stmts = [
        env.DB.prepare('INSERT INTO users (email) VALUES (?) ON CONFLICT (email) DO NOTHING').bind(email),
        env.DB.prepare(`INSERT INTO memberships (company_id, user_id, role) SELECT ?, id, ? FROM users WHERE email = ?
          ON CONFLICT (company_id, user_id) DO UPDATE SET role = excluded.role`).bind(me.company_id, b.role, email),
      ];
      if (want) {
        stmts.push(env.DB.prepare(`DELETE FROM map_access WHERE user_id = (SELECT id FROM users WHERE email = ?)
          AND map_id IN (SELECT id FROM maps WHERE company_id = ? AND hidden_at IS NULL)`).bind(email, me.company_id));
        for (const k of want) stmts.push(env.DB.prepare(`INSERT INTO map_access (user_id, map_id) SELECT u.id, mp.id FROM users u, maps mp
          WHERE u.email = ? AND mp.company_id = ? AND mp.key = ?`).bind(email, me.company_id, k));
      } else {
        stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO map_access (user_id, map_id) SELECT u.id, mp.id FROM users u, maps mp
          WHERE u.email = ? AND mp.company_id = ? AND NOT EXISTS (SELECT 1 FROM map_access a JOIN maps m2 ON m2.id = a.map_id
            WHERE a.user_id = u.id AND m2.company_id = mp.company_id)`).bind(email, me.company_id));
      }
      await env.DB.batch(stmts);
    } else if (req.method === 'DELETE') {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = (SELECT id FROM users WHERE email = ?)').bind(me.company_id, email),
        env.DB.prepare(`DELETE FROM map_access WHERE user_id = (SELECT id FROM users WHERE email = ?)
          AND map_id IN (SELECT id FROM maps WHERE company_id = ?)`).bind(email, me.company_id),
      ]);
    } else return reply({ error: 'bad request' }, 405);
  }
  const { results } = await env.DB.prepare(`SELECT u.email, u.email_alerts, u.last_seen, m.role, (SELECT group_concat(mp.key) FROM map_access a JOIN maps mp ON mp.id = a.map_id
      WHERE a.user_id = u.id AND mp.company_id = m.company_id) AS maps
    FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = ? ORDER BY u.email`).bind(me.company_id).all();
  const out = results.map(u => ({ email: u.email, role: u.role, alerts: !!u.email_alerts,
    maps: u.role === 'admin' ? allMaps.map(m => m.key) : allMaps.map(m => m.key).filter(k => (u.maps || '').split(',').includes(k)), last_seen: u.last_seen }));
  return reply({ me: myEmail, maps: allMaps, members: out });
}

// A project at or over the alert amount (BIG_USD, $1 billion unless an admin changed it), new or edited up to it, emails
// everyone who can open its map (admins and the people ticked for it) who hasn't turned alerts off, unless an admin has
// paused alerts. Once per project: alerted_at is set by whichever save gets there first, so a value that goes down and up
// again doesn't repeat it (nor does one raised past a threshold that was lifted later). Each email's result goes in alert_log.
// Sent with Cloudflare Email Service (the EMAIL binding), from ALERT_FROM's address, which needs texdirt.com set up under
// Email Sending. With no binding (the test copy) nothing is sent. Each email carries a signed unsubscribe link; the gear
// menu on the map turns alerts back on.
const BIG_USD = 1e9;
const ALERT_FROM = { email: 'alerts@texdirt.com', name: 'TexDirt Projects Map' };
const SITE = 'https://texdirt.com';
const h = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const money = v => v >= 1e9 ? '$' + (v / 1e9).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' billion' : '$' + (v / 1e6).toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' million';
async function unsubLink(env, userId, origin) { return `${origin}/unsubscribe?u=${userId}&t=${await sign('unsub:' + userId, env)}`; }
// One alert email to one person, as a Promise. `test` marks the sample an admin sends to check delivery.
async function sendAlert(env, user, pr, mapKey, origin, test) {
  const value = money(pr.value_usd);
  const facts = [['Value', value], ['Address', pr.address], ['Category', pr.category], ['Tier', pr.tier], ['Status', pr.status],
    ['General contractor', pr.general_contractor], ['Zone', pr.zone]].filter(f => f[1]);
  const open = `${SITE}/?sheet=${encodeURIComponent(mapKey)}`, stop = await unsubLink(env, user.id, origin);
  const lead = test ? 'This is a test of the big-project email. No project was added.' : `A project of ${value} was added to the map.`;
  return env.EMAIL.send({
    from: ALERT_FROM, to: user.email, subject: (test ? 'TEST: ' : '') + `New ${value} project: ${pr.name}`,
    text: `${lead}\n\n${pr.name}\n${facts.map(f => `${f[0]}: ${f[1]}`).join('\n')}\n\nOpen the map: ${open}\n\nTo stop these emails: ${stop}\n`,
    html: `<p>${h(lead)}</p><h2 style="margin:0 0 8px">${h(pr.name)}</h2>` +
      `<table cellpadding="3" style="border-collapse:collapse">${facts.map(f => `<tr><td style="color:#666">${h(f[0])}</td><td>${h(f[1])}</td></tr>`).join('')}</table>` +
      `<p><a href="${h(open)}">Open the map</a></p><p style="color:#888;font-size:12px">You get this because you can open this map. <a href="${h(stop)}">Stop these emails</a>.</p>`,
    headers: { 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  });
}
const logAlert = (env, companyId, pr, email, ok, err) => env.DB.prepare(
  'INSERT INTO alert_log (company_id, project_id, project_name, email, status, error) VALUES (?, ?, ?, ?, ?, ?)')
  .bind(companyId, pr.id ?? null, pr.name ?? null, email, ok ? 'sent' : 'failed', ok ? null : String(err?.message || err).slice(0, 300));
// oldValue: the project's value before this save (null for a new project).
async function alertBig(env, me, mapKey, pr, oldValue, origin = 'https://api.texdirt.com') {
  try {
    if (!env.EMAIL) return;
    const co = await env.DB.prepare('SELECT alert_usd, alerts_on FROM companies WHERE id = ?').bind(me.company_id).first();
    const limit = co?.alert_usd || BIG_USD;
    if (!co?.alerts_on || !(pr.value_usd >= limit) || oldValue >= limit) return;
    const claim = await env.DB.prepare(`UPDATE projects SET alerted_at = ${NOW} WHERE id = ? AND alerted_at IS NULL`).bind(pr.id).run();
    if (!claim.meta.changes) return;
    const { results: people } = await env.DB.prepare(`SELECT u.id, u.email FROM users u JOIN memberships m ON m.user_id = u.id
      WHERE m.company_id = ? AND u.email_alerts = 1 AND (m.role = 'admin' OR EXISTS
        (SELECT 1 FROM map_access a WHERE a.user_id = u.id AND a.map_id = ?)) LIMIT 40`).bind(me.company_id, me.map_id).all();
    const sent = await Promise.allSettled(people.map(u => sendAlert(env, u, pr, mapKey, origin, false)));
    if (people.length) await env.DB.batch(people.map((u, i) => logAlert(env, me.company_id, pr, u.email, sent[i].status === 'fulfilled', sent[i].reason)));
    if (people.length && sent.every(r => r.status === 'rejected')) { // nothing went out: let the next save try again
      console.error('alert email failed', sent[0].reason);
      await env.DB.prepare('UPDATE projects SET alerted_at = NULL WHERE id = ?').bind(pr.id).run();
    }
  } catch (e) { console.error('alertBig', e); }
}

// The admins' alert settings.
//   GET  /alerts → {alert_usd, alerts_on, can_send, log:[{at, project_name, email, status, error}]}   (latest 50)
//   POST /alerts {alert_usd?: whole dollars 1M–1T, alerts_on?: bool, test?: true}  → the same as GET
//        test sends a sample email to the admin who asked (to check delivery) and logs it; its error is returned as `test_error`.
async function alertSettings(req, env, me, myEmail) {
  if (me.role !== 'admin') return reply({ error: 'not an admin' }, 403);
  let testError = null;
  if (req.method === 'POST') {
    let b; try { b = JSON.parse(await req.text()); } catch (e) { b = null; }
    if (!b || typeof b !== 'object') return reply({ error: 'bad request' }, 400);
    if (b.alert_usd !== undefined && !(Number.isSafeInteger(b.alert_usd) && b.alert_usd >= 1e6 && b.alert_usd <= 1e12)) return reply({ error: 'bad amount' }, 400);
    if (b.alerts_on !== undefined && typeof b.alerts_on !== 'boolean') return reply({ error: 'bad request' }, 400);
    const was = await env.DB.prepare('SELECT alert_usd, alerts_on FROM companies WHERE id = ?').bind(me.company_id).first();
    if (b.alert_usd !== undefined) await env.DB.prepare('UPDATE companies SET alert_usd = ? WHERE id = ?').bind(b.alert_usd, me.company_id).run();
    if (b.alerts_on !== undefined) await env.DB.prepare('UPDATE companies SET alerts_on = ? WHERE id = ?').bind(b.alerts_on ? 1 : 0, me.company_id).run();
    // A new amount, or resuming, counts every project already over the amount as done, so alertMissed sends no backlog.
    if ((b.alert_usd !== undefined && b.alert_usd !== was.alert_usd) || (b.alerts_on === true && !was.alerts_on)) {
      await env.DB.prepare(`UPDATE projects SET alerted_at = ${NOW} WHERE company_id = ? AND alerted_at IS NULL AND deleted_at IS NULL
        AND value_usd >= ?`).bind(me.company_id, b.alert_usd ?? was.alert_usd).run();
    }
    if (b.test) {
      if (!env.EMAIL) testError = 'This copy of the API has no email connection.';
      else {
        const sample = { id: null, name: 'Sample Project (test)', value_usd: (await env.DB.prepare('SELECT alert_usd FROM companies WHERE id = ?').bind(me.company_id).first()).alert_usd,
          address: '100 Congress Ave, Austin, TX', category: 'Data Centers', tier: 'Tier 1', status: 'Planning' };
        try { await sendAlert(env, { id: me.user_id, email: myEmail }, sample, new URL(req.url).searchParams.get('map'), new URL(req.url).origin, true); await logAlert(env, me.company_id, sample, myEmail, true).run(); }
        catch (e) { testError = String(e?.message || e).slice(0, 300); await logAlert(env, me.company_id, sample, myEmail, false, e).run(); }
      }
    }
  } else if (req.method !== 'GET') return reply({ error: 'bad request' }, 405);
  const co = await env.DB.prepare('SELECT alert_usd, alerts_on FROM companies WHERE id = ?').bind(me.company_id).first();
  const { results: log } = await env.DB.prepare(`SELECT at, project_name, email, status, error FROM alert_log WHERE company_id = ? ORDER BY id DESC LIMIT 50`).bind(me.company_id).all();
  const out = { alert_usd: co.alert_usd, alerts_on: !!co.alerts_on, can_send: !!env.EMAIL, log };
  if (testError) out.test_error = testError;
  return reply(out);
}

// A person's own settings. POST /settings {alerts: true|false} → {alerts}
async function settings(req, env, me) {
  if (req.method !== 'POST') return reply({ error: 'bad request' }, 405);
  let body; try { body = JSON.parse(await req.text()); } catch (e) { body = null; }
  if (!body || typeof body.alerts !== 'boolean') return reply({ error: 'bad request' }, 400);
  await env.DB.prepare('UPDATE users SET email_alerts = ? WHERE id = ?').bind(body.alerts ? 1 : 0, me.user_id).run();
  return reply({ alerts: body.alerts });
}

// A person's stars, saved with their account. POST /stars {ids:[project id], on: true|false} → {ok:true}
// Ids that aren't projects on this map are ignored.
async function stars(req, env, me) {
  if (req.method !== 'POST') return reply({ error: 'bad request' }, 405);
  let b; try { b = JSON.parse(await req.text()); } catch (e) { b = null; }
  if (!b || typeof b.on !== 'boolean' || !Array.isArray(b.ids) || !b.ids.length || b.ids.length > 1000 ||
    !b.ids.every(id => Number.isSafeInteger(id) && id > 0)) return reply({ error: 'bad request' }, 400);
  const mine = `SELECT id FROM projects WHERE company_id = ? AND map_id = ? AND id IN (SELECT value FROM json_each(?))`;
  const args = [me.company_id, me.map_id, JSON.stringify(b.ids)];
  await (b.on
    ? env.DB.prepare(`INSERT OR IGNORE INTO stars (user_id, project_id) SELECT ?, id FROM (${mine} AND deleted_at IS NULL)`).bind(me.user_id, ...args)
    : env.DB.prepare(`DELETE FROM stars WHERE user_id = ? AND project_id IN (${mine})`).bind(me.user_id, ...args)).run();
  return reply({ ok: true });
}

// The link in an alert email. GET shows a button (so a mail scanner opening the link can't switch it off); the
// button, or a mail app's one-tap unsubscribe, POSTs here and turns that person's alerts off.
async function unsubscribe(req, env, url) {
  const id = url.searchParams.get('u') || '', t = url.searchParams.get('t') || '';
  const page = (msg, button) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TexDirt alerts</title>` +
    `<body style="font:16px system-ui,sans-serif;max-width:420px;margin:15vh auto;padding:0 16px;text-align:center"><p>${h(msg)}</p>${button ? '<form method="post"><button style="font:inherit;padding:8px 18px">Turn off these emails</button></form>' : ''}` +
    `<p style="color:#666;font-size:14px">You can turn them back on any time from the gear menu on the map.</p></body>`,
    { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  if (!/^\d{1,15}$/.test(id) || !env.PASS_SECRET || !same(unpad(t), unpad(await sign('unsub:' + id, env)))) return page('That link isn\'t valid.', false);
  if (req.method === 'POST') {
    await env.DB.prepare('UPDATE users SET email_alerts = 0 WHERE id = ?').bind(Number(id)).run();
    return page('Done: you won\'t get these emails any more.', false);
  }
  if (req.method !== 'GET') return page('That link isn\'t valid.', false);
  return page('Stop emails about new $1 billion projects?', true);
}

// The change history of this map's projects, newest first, for admins (the Admin page's History).
//   GET  /changes?before=<id>  → {changes:[{id, at, action, who, project_id, name, deleted, changes}], more}   (50 at a time)
//   POST /changes {restore: project_id} → puts a deleted project back (logged as 'restore', so the map's cached list rebuilds)
// who is the person's email, or null for the automatic map-position placing. changes is the saved JSON: the new fields
// for a create, [old, new] pairs for an update, null for a delete or restore.
async function changes(req, env, me, p) {
  if (me.role !== 'admin') return reply({ error: 'not an admin' }, 403);
  if (req.method === 'GET') {
    const before = /^\d{1,15}$/.test(p.get('before') || '') ? Number(p.get('before')) : 9e15;
    const { results } = await env.DB.prepare(`SELECT c.id, c.at, c.action, u.email AS who, c.project_id, pr.name,
        pr.deleted_at IS NOT NULL AS deleted, c.changes
      FROM project_changes c JOIN projects pr ON pr.id = c.project_id LEFT JOIN users u ON u.id = c.user_id
      WHERE pr.company_id = ? AND pr.map_id = ? AND c.id < ? ORDER BY c.id DESC LIMIT 51`)
      .bind(me.company_id, me.map_id, before).all();
    return reply({ changes: results.slice(0, 50), more: results.length > 50 });
  }
  if (req.method !== 'POST') return reply({ error: 'bad request' }, 405);
  let body; try { body = JSON.parse(await req.text()); } catch (e) { body = null; }
  if (!body || !Number.isSafeInteger(body.restore) || body.restore < 1) return reply({ error: 'bad request' }, 400);
  const [res] = await env.DB.batch([
    env.DB.prepare(`UPDATE projects SET deleted_at = NULL, deleted_by = NULL, updated_at = ${NOW}, updated_by = ?
      WHERE id = ? AND company_id = ? AND map_id = ? AND deleted_at IS NOT NULL`).bind(me.user_id, body.restore, me.company_id, me.map_id),
    env.DB.prepare(`INSERT INTO project_changes (project_id, company_id, user_id, action, changes)
      SELECT ?, ?, ?, 'restore', NULL WHERE changes() > 0`).bind(body.restore, me.company_id, me.user_id),
  ]);
  return res.meta.changes ? reply({ ok: true }) : reply({ error: 'not found' }, 404);
}

// The landing page's contact form messages, newest first (admins of the OWNER company only, last 100).
//   GET /messages → {messages:[{id, name, email, company, message, created_at}]}
async function messages(req, env, me) {
  if (me.role !== 'admin' || me.slug !== OWNER) return reply({ error: 'not an admin' }, 403);
  if (req.method !== 'GET') {
    let b; try { b = JSON.parse(await req.text()); } catch (e) { b = null; }
    if (!b || !Number.isSafeInteger(b.id) || b.id < 1) return reply({ error: 'bad request' }, 400);
    if (req.method === 'DELETE') await env.DB.prepare('DELETE FROM contact_requests WHERE id = ?').bind(b.id).run();
    else if (req.method === 'POST' && typeof b.handled === 'boolean') {
      await env.DB.prepare(`UPDATE contact_requests SET handled_at = ${b.handled ? "datetime('now')" : 'NULL'} WHERE id = ?`).bind(b.id).run();
    } else return reply({ error: 'bad request' }, 400);
  }
  const { results } = await env.DB.prepare('SELECT id, name, email, company, message, created_at, handled_at FROM contact_requests ORDER BY id DESC LIMIT 100').all();
  return reply({ messages: results });
}

// Projects on this map that have no map position yet, for admins (the Admin page's Positions tab).
//   GET  /positions → {waiting, failed, no_address, projects:[{id, name, address, state}]}  state: waiting | failed | no_address (first 200)
//   POST /positions {retry: project_id | 'failed'} → clears "couldn't place" so the next run of the placing tries again; same reply
// Placing itself is placeProjects, run every minute; a project it couldn't place keeps its address in geocode_failed.
async function positions(req, env, me) {
  if (me.role !== 'admin') return reply({ error: 'not an admin' }, 403);
  if (req.method === 'POST') {
    let b; try { b = JSON.parse(await req.text()); } catch (e) { b = null; }
    const one = Number.isSafeInteger(b?.retry) && b.retry > 0;
    if (!b || (!one && b.retry !== 'failed')) return reply({ error: 'bad request' }, 400);
    await env.DB.prepare(`UPDATE projects SET geocode_failed = NULL WHERE company_id = ? AND map_id = ? AND deleted_at IS NULL
      AND (lat IS NULL OR lng IS NULL) AND geocode_failed IS NOT NULL ${one ? 'AND id = ?' : ''}`)
      .bind(...[me.company_id, me.map_id].concat(one ? [b.retry] : [])).run();
  } else if (req.method !== 'GET') return reply({ error: 'bad request' }, 405);
  const { results } = await env.DB.prepare(`SELECT id, name, address, CASE WHEN trim(coalesce(address, '')) = '' THEN 'no_address'
      WHEN geocode_failed IS NOT NULL AND geocode_failed = address THEN 'failed' ELSE 'waiting' END AS state
    FROM projects WHERE company_id = ? AND map_id = ? AND deleted_at IS NULL AND (lat IS NULL OR lng IS NULL)
    ORDER BY state DESC, id LIMIT 1000`).bind(me.company_id, me.map_id).all();
  const n = st => results.filter(r => r.state === st).length;
  return reply({ waiting: n('waiting'), failed: n('failed'), no_address: n('no_address'), projects: results.slice(0, 200) });
}

// Keeps only known fields, checked: text ≤ 2000 chars (blank → null), value_usd a whole number, lat/lng on the globe.
// Returns the cleaned fields, or an error message string.
function clean(body) {
  const out = {};
  for (const k of FIELDS) {
    if (!(k in body)) continue;
    let v = body[k];
    if (v === '' || v === null) v = null;
    else if (TEXT.includes(k)) {
      if (typeof v !== 'string' || v.length > 2000) return 'bad ' + k;
      v = v.trim() || null;
    } else if (typeof v !== 'number' || !Number.isFinite(v) ||
      (k === 'value_usd' && !Number.isSafeInteger(v)) || (k === 'lat' && Math.abs(v) > 90) || (k === 'lng' && Math.abs(v) > 180)) {
      return 'bad ' + k;
    }
    out[k] = v;
  }
  return out;
}

// Public contact form. A hidden 'website' field catches bots (they fill it, we pretend it worked). At most 5 saved an hour
// from one address and 30 in all, so one sender can't block everyone else and a flood can't fill the database.
// The address is kept only as a keyed hash (sender).
// shortcut: senders using many addresses can still use up the 30; add Turnstile if that ever happens.
async function contact(req, env) {
  if (req.method !== 'POST') return reply({ error: 'not found' }, 404);
  let b = null;
  try { b = JSON.parse(await req.text()); } catch (e) {}
  if (!b || typeof b !== 'object' || Array.isArray(b)) return reply({ error: 'bad body' }, 400);
  if (b.website) return reply({ ok: true });
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const name = str(b.name, 100), email = str(b.email, 200), company = str(b.company, 150), message = str(b.message, 2000);
  if (!name) return reply({ error: 'Please enter your name.' }, 400);
  // No ? & % : the admin's reply link is a mailto:, where they would add a hidden copy or body text.
  if (!/^[^\s@?&%]+@[^\s@?&%]+\.[^\s@?&%]+$/.test(email)) return reply({ error: 'Please enter a valid email address.' }, 400);
  if (!message) return reply({ error: 'Please tell us what you need.' }, 400);
  const sender = await sign('ip:' + (req.headers.get('CF-Connecting-IP') || ''), env);
  // Counted and saved in one statement, so requests arriving together can't all slip under the limit.
  const saved = await env.DB.prepare(`INSERT INTO contact_requests (name, email, company, message, sender)
    SELECT ?, ?, ?, ?, ?
    WHERE (SELECT count(*) FROM contact_requests WHERE created_at > datetime('now', '-1 hour')) < 30
      AND (SELECT count(*) FROM contact_requests WHERE created_at > datetime('now', '-1 hour') AND sender = ?) < 5`)
    .bind(name, email, company, message, sender, sender).run();
  if (!saved.meta.changes) return reply({ error: 'Too many messages right now. Please try again later.' }, 429);
  return reply({ ok: true });
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400' };
// body: an object, or a Blob that is already JSON.
const reply = (body, status = 200) => new Response(body instanceof Blob ? body : JSON.stringify(body), { status, headers: {
  ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// Below is copied from worker/index.js (that file is pasted into the dashboard on its own, so it can't import this).
// shortcut: two copies of the sign-in code, merge them when the sheet Worker is retired.
async function verifiedEmail(token) {
  if (!token || token.split('.').length !== 3) return ''; // not a Google sign-in token: don't ask Google
  const res = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token));
  if (!res.ok) return '';
  const t = await res.json();
  const ok = t.aud === CLIENT_ID && String(t.email_verified) === 'true' &&
    ['accounts.google.com', 'https://accounts.google.com'].includes(t.iss) && Number(t.exp) * 1000 > Date.now();
  return ok ? String(t.email).trim().toLowerCase() : '';
}
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_');
const unpad = s => s.replace(/=+$/, '');
function same(a, b) {
  const x = enc.encode(a), y = enc.encode(b);
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
}
async function sign(body, env) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.PASS_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}
async function makePass(email, env) {
  const body = b64(enc.encode(JSON.stringify({ e: email, x: Math.floor(Date.now() / 1000) + PASS_DAYS * 86400 })));
  return body + '.' + await sign(body, env);
}
async function readPass(pass, env) {
  const [body, sig] = String(pass).split('.');
  if (!body || !sig || !env.PASS_SECRET || !same(unpad(sig), unpad(await sign(body, env)))) return null;
  try {
    const bytes = Uint8Array.from(atob(body.replace(/-/g, '+').replace(/_/g, '/')), ch => ch.charCodeAt(0));
    const c = JSON.parse(new TextDecoder().decode(bytes));
    return typeof c.e === 'string' && c.x * 1000 > Date.now() ? c : null;
  } catch (e) { return null; }
}
