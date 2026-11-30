// Paste into the sheet: Extensions → Apps Script. Two jobs:
// 1. A "Map" menu that fills Lat/Lng columns on the Master tab from the Address column.
// 2. doGet(): deployed as a web app, it hands the map the Master tab's PUBLIC_COLUMNS as JSON,
//    so the sheet itself can stay private. It answers only visitors signed in with an email on the Access tab.
const TAB = 'Master';

// Only these columns leave the sheet. Remove one here (e.g. 'Notes') to keep it off the map.
// After changing this file: Deploy → Manage deployments → Edit → Version: New version → Deploy.
const PUBLIC_COLUMNS = ['Name', 'Project Name', 'Record Type', 'Category', 'Tier / Priority', 'Tier',
  'Status', 'Zone', 'Address', 'Start Date', 'End Date', 'General Contractor', 'Project Value',
  'Notes', 'Icon', 'Lat', 'Lng'];

// Who may see the map: visitors sign in with Google on the map page, which sends their sign-in token
// (?token=). Only emails listed in column A of the Access tab get data. No Access tab = nobody.
// A Google sign-in lasts an hour, so after one the map gets its own 7-day pass (?pass=) and uses that instead.
// The Access tab is still checked on every visit, so removing an email cuts that person off at once.
// CLIENT_ID is the OAuth client ID from Google Cloud; it must match CLIENT_ID in index.html.
const CLIENT_ID = '208947719457-p29rh0prd0g1ktbjf0obi44l45vke2re.apps.googleusercontent.com';
const ACCESS_TAB = 'Access';

function doGet(e) {
  const p = (e && e.parameter) || {};
  const pass = p.pass ? readPass(p.pass) : null;
  const email = pass ? pass.e : verifiedEmail(p.token);
  const denied = !email ? { error: 'signin' }
    : !allowedEmails().has(email) ? { error: 'not allowed', email } : null;
  let json = denied ? JSON.stringify(denied) : cachedRowsJson();
  // Per-visitor extras are spliced in at the front of the rows JSON (an object, "{...}") rather than re-parsing it:
  // a new pass after a Google sign-in (and once a day after that, so regular visitors stay signed in), and
  // canEdit for the sheet's editors, so the map shows them Edit and Delete.
  if (!denied && json[0] === '{') {
    const extra = {};
    if (!pass || pass.x * 1000 - Date.now() < (PASS_DAYS - 1) * 86400000) extra.pass = makePass(email);
    if (isEditor(email, true)) extra.canEdit = true;
    if (isAdmin(email, true)) extra.canAdmin = true;
    const head = JSON.stringify(extra).slice(1, -1);
    if (head) json = '{' + head + ',' + json.slice(1);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

// Edits from the map: only for people on the Access tab who are also editors of this spreadsheet (checked here on
// every request, whatever the map shows). Body (JSON): { pass | token, action: 'edit' | 'delete',
// match: { name, address } as the map last saw the row, values: { column: text } for edit }, or for the Admin page
// action: 'users' | 'adduser' | 'removeuser' | 'editor' | 'admin' with { email, editor | admin: true/false }, or
// 'adminmode' with { only: true/false }, or 'fill' to run Fill coordinates (see userChange). Those need an admin, not an editor (see adminList).
// Deleted rows are copied to a "Deleted" tab first, so they can be put back by hand.
const EDITABLE = PUBLIC_COLUMNS.filter(c => c !== 'Lat' && c !== 'Lng');
const DELETED_TAB = 'Deleted';
function doPost(e) {
  let out;
  try { out = applyChange(JSON.parse(e.postData.contents)); } catch (err) { out = { error: 'bad request' }; }
  let text = JSON.stringify(out);
  if (out.ok) {
    // The new rows go to the Worker now, and straight back to this editor, whose next Worker read could be a minute stale.
    try { pushToMap(); } catch (err) { /* DIRTY stays set, so the next check retries */ }
    if (!out.users) text = '{"ok":true,"canEdit":true,' + (out.canAdmin ? '"canAdmin":true,' : '') + cachedRowsJson().slice(1);
  }
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
}
function applyChange(b) {
  const pass = b.pass ? readPass(b.pass) : null;
  const email = pass ? pass.e : verifiedEmail(b.token);
  if (!email) return { error: 'signin' };
  if (!allowedEmails().has(email)) return { error: 'not an editor' };
  if (['users', 'adduser', 'removeuser', 'editor', 'admin', 'adminmode', 'fill'].includes(b.action)) {
    return isAdmin(email) ? userChange(b, email) : { error: 'not an admin' };
  }
  if (!isEditor(email)) return { error: 'not an editor' };
  if (!b.match || typeof b.match.name !== 'string' || typeof b.match.address !== 'string') return { error: 'bad request' };

  const lock = LockService.getScriptLock();
  lock.waitLock(20000); // one change at a time, so rows can't shift between finding one and writing it
  try {
    const ss = SpreadsheetApp.getActive(), sheet = ss.getSheetByName(TAB);
    const shown = sheet.getDataRange().getDisplayValues();
    const header = shown[0].map(h => String(h).trim());
    // The map calls the name column "Name" and the tier "Tier / Priority" whatever the sheet calls them.
    const col = c => { const i = header.indexOf(c); return i >= 0 ? i
      : header.indexOf({ 'Name': 'Project Name', 'Tier / Priority': 'Tier' }[c]); };
    const nameCol = col('Name'), addrCol = header.indexOf('Address');
    const clean = v => String(v).trim().replace(/^'/, '');
    const hits = [];
    for (let r = 1; r < shown.length; r++) {
      if (clean(nameCol >= 0 ? shown[r][nameCol] : '') === clean(b.match.name) &&
        clean(addrCol >= 0 ? shown[r][addrCol] : '') === clean(b.match.address)) hits.push(r + 1);
    }
    if (hits.length !== 1) return { error: hits.length ? 'duplicate' : 'changed' };
    const row = hits[0];
    if (sheet.getRange(row, 1, 1, header.length).getFormulas()[0].some(Boolean)) return { error: 'formula' };

    if (b.action === 'delete') {
      let bin = ss.getSheetByName(DELETED_TAB);
      if (!bin) { bin = ss.insertSheet(DELETED_TAB); bin.appendRow(header.concat('Deleted by', 'Deleted at')); }
      bin.appendRow(sheet.getRange(row, 1, 1, header.length).getValues()[0].concat(email, new Date()));
      sheet.deleteRow(row);
    } else if (b.action === 'edit' && b.values && typeof b.values === 'object') {
      for (const [c, v] of Object.entries(b.values)) {
        const i = col(c);
        if (!EDITABLE.includes(c) || i < 0 || typeof v !== 'string' || v.length > 5000) continue;
        sheet.getRange(row, i + 1).setValue(v);
        if (c === 'Address') placeRow(sheet, header, row, v);
      }
    } else return { error: 'bad request' };
    clearMapCache(); // script writes don't fire onEdit
    return { ok: true, canAdmin: isAdmin(email, true) };
  } finally {
    lock.releaseLock();
  }
}
// The map's Admin page (admins only, see adminList): lists the Access tab, adds or removes people, makes them sheet
// editors or not, and sets who counts as an admin. shortcut: any editor can grant edit rights here, even if the owner turned off "Editors can change
// permissions" in Share settings (any admin, likewise); checking that needs the Drive scope (a new consent box), add it if that setting is used.
const EMAIL = /^[^\s@,;=+-][^\s@,;]*@[^\s@,;]+\.[^\s@,;]+$/; // no leading = + -: the sheet would take it as a formula
function userChange(b, me) {
  if (b.action === 'fill') return { ...userChange({ action: 'users' }, me), ok: true, filled: fillCoordinates() };
  const ss = SpreadsheetApp.getActive(), owner = (ss.getOwner()?.getEmail() || '').toLowerCase();
  if (b.action !== 'users') {
    const who = b.action === 'adminmode' ? me : String(b.email || '').trim().toLowerCase();
    if (!EMAIL.test(who) || who.length > 254) return { error: 'bad email' };
    if (who === me && b.action !== 'adduser' && b.action !== 'adminmode') return { error: 'self' }; // nobody locks themselves out
    if (who === owner && b.action !== 'adduser' && b.action !== 'adminmode') return { error: 'owner' };
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      const tab = ss.getSheetByName(ACCESS_TAB); // exists: the caller passed the Access check
      if (b.action === 'adduser') {
        if (b.editor && who !== me) try { ss.addEditor(who); } catch (err) { return { error: 'not google' }; } // own editing: 'self' rule
        if (!allowedEmails().has(who)) tab.appendRow([who]);
      } else if (b.action === 'removeuser') {
        const col = tab.getRange(1, 1, tab.getLastRow(), 1).getDisplayValues();
        for (let r = col.length; r >= 1; r--) if (col[r - 1][0].trim().toLowerCase() === who) tab.deleteRow(r);
        if (editorList().includes(who)) ss.removeEditor(who);
      } else if (b.action === 'admin') {
        markAdmin(tab, who, !!b.admin);
      } else if (b.action === 'adminmode') {
        if (b.only && me !== owner) markAdmin(tab, me, true); // so whoever turns it on is still an admin
        PropertiesService.getScriptProperties().setProperty('ADMINS_ONLY', b.only ? '1' : '');
      } else if (b.editor) {
        try { ss.addEditor(who); } catch (err) { return { error: 'not google' }; }
      } else ss.removeEditor(who);
      CacheService.getScriptCache().remove('editors');
      clearMapCache(); // the Worker needs the new Access and editor lists
    } finally {
      lock.releaseLock();
    }
  }
  const editors = editorList(), admins = adminList(editors), ticked = markedAdmins();
  return { ok: b.action !== 'users', url: ss.getUrl(), me, adminsOnly: adminsOnly(),
    users: [...allowedEmails()].sort().map(e => ({ email: e, editor: editors.includes(e), owner: e === owner,
      admin: admins.includes(e), ticked: ticked.has(e) })) };
}
// Who may open the Admin page: the owner, plus every sheet editor, or (once "Only people ticked Admin" is chosen on
// the Admin page, script property ADMINS_ONLY) only people with "admin" in column B of the Access tab. Any sheet editor
// can type that in the sheet, so the owner should protect the Access tab (Data → Protect sheets and ranges) in that mode.
const adminsOnly = () => !!PropertiesService.getScriptProperties().getProperty('ADMINS_ONLY');
function adminList(editors) {
  const owner = (SpreadsheetApp.getActive().getOwner()?.getEmail() || '').toLowerCase(); // none on a shared drive
  return adminsOnly() ? [owner, ...markedAdmins()].filter(Boolean) : editors;
}
function isAdmin(email, cached) { return adminList(editorEmails(cached)).includes(email); }
function markedAdmins() {
  const tab = SpreadsheetApp.getActive().getSheetByName(ACCESS_TAB);
  if (!tab || tab.getLastRow() < 1) return new Set();
  return new Set(tab.getRange(1, 1, tab.getLastRow(), 2).getDisplayValues()
    .filter(([e, a]) => e.includes('@') && a.trim().toLowerCase() === 'admin').map(([e]) => e.trim().toLowerCase())); // not any note in B
}
function markAdmin(tab, email, on) {
  const col = tab.getRange(1, 1, tab.getLastRow(), 1).getDisplayValues();
  for (let r = 1; r <= col.length; r++) if (col[r - 1][0].trim().toLowerCase() === email) tab.getRange(r, 2).setValue(on ? 'admin' : '');
}

// After the map changes an address: new Lat/Lng right away (or "not found", like Fill coordinates).
function placeRow(sheet, header, row, address) {
  const latCol = header.indexOf('Lat');
  if (latCol < 0 || header[latCol + 1] !== 'Lng') return;
  const ll = /^\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/.exec(address);
  let coords = ['', '']; // blank address, or geocoding failed (e.g. quota): Fill coordinates retries blanks
  if (ll) coords = [Number(ll[1]), Number(ll[2])];
  else if (address.trim()) try {
    const hit = geocodeWithRetry(Maps.newGeocoder().setRegion('us'), address);
    coords = hit ? [hit.geometry.location.lat, hit.geometry.location.lng] : ['not found', ''];
  } catch (e) { /* leave blank */ }
  sheet.getRange(row, latCol + 1, 1, 2).setValues([coords]);
}

// Owner or editor of this spreadsheet (viewers and commenters aren't).
// `cached`: page loads reuse the list for CACHE_SECONDS, since asking Drive is slow. It only decides whether the map
// shows Edit; doPost asks Drive every time, so a removed editor can't change anything.
function isEditor(email, cached) { return editorEmails(cached).includes(email); }
function editorEmails(cached) {
  const cache = cached && CacheService.getScriptCache();
  let list = cache && cache.get('editors');
  if (!list) {
    list = editorList().join('\n');
    if (cache) cache.put('editors', list, CACHE_SECONDS);
  }
  return list.split('\n');
}
function editorList() {
  const ss = SpreadsheetApp.getActive();
  return [ss.getOwner(), ...ss.getEditors()].filter(Boolean).map(u => u.getEmail().toLowerCase());
}

// Pass = base64(JSON {e: email, x: expiry in seconds}) + "." + HMAC signature, made with a secret only this
// script knows, so nobody can make or alter one. Returns { e, x } for a genuine unexpired pass, else null.
const PASS_DAYS = 7;
function makePass(email) {
  const body = Utilities.base64EncodeWebSafe(JSON.stringify({ e: email, x: Math.floor(Date.now() / 1000) + PASS_DAYS * 86400 }));
  return body + '.' + passSignature(body);
}
function readPass(pass) {
  let [body, sig] = String(pass).split('.');
  if (!body || !sig) return null;
  const want = passSignature(body).replace(/=+$/, '');
  sig = sig.replace(/=+$/, ''); // the Worker may pad differently
  let diff = sig.length ^ want.length; // compare every character, so timing doesn't reveal how much matched
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff) return null;
  try {
    const c = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(body)).getDataAsString());
    return typeof c.e === 'string' && c.x * 1000 > Date.now() ? c : null;
  } catch (err) { return null; }
}
function passSignature(body) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, passSecret()));
}
// Made on first use and kept in this script's properties. Deleting PASS_SECRET (Project Settings → Script
// properties) cancels every pass; to cut one person off, remove them from the Access tab instead.
function passSecret() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty('PASS_SECRET');
  if (!secret) {
    // shortcut: two first visits at the same moment can each make a secret; the loser just signs in again.
    secret = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('PASS_SECRET', secret);
  }
  return secret;
}

// Asks Google whether the token is genuine, unexpired and made for this map; returns its email or ''.
function verifiedEmail(token) {
  if (!token || String(token).split('.').length !== 3) return ''; // not a Google sign-in: don't spend quota asking
  const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token),
    { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return '';
  const t = JSON.parse(res.getContentText());
  const ok = t.aud === CLIENT_ID && String(t.email_verified) === 'true' &&
    ['accounts.google.com', 'https://accounts.google.com'].includes(t.iss) && Number(t.exp) * 1000 > Date.now();
  return ok ? String(t.email).trim().toLowerCase() : '';
}

// Column A of the Access tab, one email per row; a header like "Email" is skipped (no @).
function allowedEmails() {
  const tab = SpreadsheetApp.getActive().getSheetByName(ACCESS_TAB);
  if (!tab || tab.getLastRow() < 1) return new Set();
  return new Set(tab.getRange(1, 1, tab.getLastRow(), 1).getDisplayValues()
    .map(([v]) => v.trim().toLowerCase()).filter(v => v.includes('@')));
}

// The map's data is kept in Apps Script's cache so most page loads skip reading the sheet.
// Editing Master clears it (onEdit below); otherwise it refreshes after CACHE_SECONDS.
const CACHE_SECONDS = 600;
const CACHE_CHUNK = 45000; // a cached value can be at most 100 KB; characters can take 2 bytes

function cachedRowsJson() {
  const cache = CacheService.getScriptCache();
  const head = cache.get('rows'); // "<version>:<pieces>"
  if (head) {
    const [ver, n] = head.split(':');
    const keys = Array.from({ length: Number(n) }, (_, i) => `rows_${ver}_${i}`);
    const parts = cache.getAll(keys);
    if (keys.every(k => k in parts)) return keys.map(k => parts[k]).join('');
  }
  // `updated` is when the sheet was read, so the map can say how fresh the cached copy is.
  const json = JSON.stringify({ updated: Date.now(), rows: readRows() });
  const ver = Date.now().toString(36);
  const put = {};
  for (let i = 0; i * CACHE_CHUNK < json.length; i++) put[`rows_${ver}_${i}`] = json.slice(i * CACHE_CHUNK, (i + 1) * CACHE_CHUNK);
  try {
    cache.putAll(put, CACHE_SECONDS);
    cache.put('rows', `${ver}:${Object.keys(put).length}`, CACHE_SECONDS); // written last, so readers never see half a version
  } catch (e) { /* too big for the cache: serve it uncached */ }
  return json;
}

function clearMapCache() {
  CacheService.getScriptCache().remove('rows');
  PropertiesService.getScriptProperties().setProperty('DIRTY', String(Date.now())); // the Worker needs a new copy
}

// Simple trigger: any hand edit on Master or Access makes the next map load read the sheet fresh.
function onEdit(e) {
  if (e && [TAB, ACCESS_TAB].includes(e.range.getSheet().getName())) clearMapCache();
}

// The fast map: a Cloudflare Worker (worker/index.js) keeps a copy of this sheet's map columns and Access list and
// answers the map in well under a second. Script properties: WORKER_URL (https://….workers.dev), SHEET_KEY (this
// sheet's key in index.html's SHEETS, e.g. austin) and PASS_SECRET (the same value as the Worker's).
function pushToMap() {
  const props = PropertiesService.getScriptProperties();
  const worker = props.getProperty('WORKER_URL'), key = props.getProperty('SHEET_KEY');
  if (!worker || !key) return false;
  const dirty = props.getProperty('DIRTY');
  const editors = editorList();
  const body = JSON.stringify({ access: [...allowedEmails()], editors, admins: adminList(editors) }) + '\n' + cachedRowsJson();
  const res = UrlFetchApp.fetch(worker.replace(/\/+$/, '') + '/push?sheet=' + encodeURIComponent(key), {
    method: 'post', contentType: 'text/plain; charset=utf-8', payload: body, muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + passSecret() },
  });
  if (res.getResponseCode() !== 200) throw new Error(`Map push failed (${res.getResponseCode()}): ${res.getContentText().slice(0, 200)}`);
  props.setProperty('PUSHED_AT', String(Date.now()));
  const today = new Date().toISOString().slice(0, 10); // UTC, the day Cloudflare's write limit resets on
  props.setProperty('PUSH_COUNT', String(props.getProperty('PUSH_DAY') === today ? Number(props.getProperty('PUSH_COUNT')) + 1 : 1));
  props.setProperty('PUSH_DAY', today);
  if (props.getProperty('DIRTY') === dirty) props.deleteProperty('DIRTY'); // an edit made during the push stays pending
  return true;
}
// Every minute: pushes after edits, and hourly anyway for changes no trigger sees (sharing, other scripts).
// The Worker's free plan allows 1,000 writes a day for both sheets, so after PUSH_LIMIT pushes in a (UTC) day this
// sheet waits 5 minutes between pushes; even edits all day then stay under the limit.
const PUSH_LIMIT = 400;
function pushIfChanged() {
  const props = PropertiesService.getScriptProperties();
  const since = Date.now() - Number(props.getProperty('PUSHED_AT') || 0);
  const busy = props.getProperty('PUSH_DAY') === new Date().toISOString().slice(0, 10) && Number(props.getProperty('PUSH_COUNT')) >= PUSH_LIMIT;
  if ((props.getProperty('DIRTY') && (!busy || since > 5 * 60000)) || since > 3600000) pushToMap();
}
function connectMap() {
  const ui = SpreadsheetApp.getUi();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'pushIfChanged').forEach(t => ScriptApp.deleteTrigger(t));
  if (!pushToMap()) return ui.alert('Add WORKER_URL and SHEET_KEY in Project Settings → Script properties first.');
  ScriptApp.newTrigger('pushIfChanged').timeBased().everyMinutes(1).create();
  ui.alert('Connected. The map now loads from the Worker; sheet edits reach it in about a minute, map edits at once.');
}

function readRows() {
  const range = SpreadsheetApp.getActive().getSheetByName(TAB).getDataRange();
  const shown = range.getDisplayValues(); // text as it appears in the sheet ("Nov 2026", "20B")
  const raw = range.getValues();          // full-precision numbers for Lat/Lng
  const cols = shown[0].map((h, i) => [String(h).trim(), i]).filter(([h]) => PUBLIC_COLUMNS.includes(h));
  const rows = [];
  for (let r = 1; r < shown.length; r++) {
    const row = {};
    for (const [h, i] of cols) row[h] = (h === 'Lat' || h === 'Lng') ? raw[r][i] : shown[r][i];
    if (Object.values(row).some(v => v !== '')) rows.push(row);
  }
  return rows;
}
const TIME_LIMIT_MS = 5 * 60 * 1000; // Apps Script stops at 6 min; leave room to save.

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Map')
    .addItem('Fill coordinates', 'fillCoordinates')
    .addItem('Auto-fill every hour', 'installHourlyTrigger')
    .addItem('Import coordinates', 'importCoordinates')
    .addItem('Connect to the fast map', 'connectMap')
    .addToUi();
}

// Copies Lat/Lng from an imported tab whose first columns are Address, Lat, Lng (e.g. a CSV
// added with File → Import → Insert new sheet) into Master rows with the same Address and no Lat yet.
// Both rewrite the whole Lat/Lng column from a copy read at the start, so map edits and they wait for each other (one
// script lock): otherwise a row deleted from the map mid-run would shift every coordinate below it onto the wrong row.
// The menu, the hourly trigger and the map's Admin page all call these two names.
function locked(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function importCoordinates() { return locked(importRows); }
function fillCoordinates() { return locked(fillRows); }

function importRows() {
  const ss = SpreadsheetApp.getActive();
  const source = ss.getSheets().find(s => s.getName() !== TAB && s.getLastRow() > 1 &&
    s.getRange(1, 1, 1, 3).getDisplayValues()[0].join('|') === 'Address|Lat|Lng');
  if (!source) throw new Error('No tab with Address, Lat, Lng headers found. Import the CSV as a new sheet first.');

  const found = new Map();
  for (const [a, lat, lng] of source.getRange(2, 1, source.getLastRow() - 1, 3).getValues()) {
    if (typeof lat === 'number' && typeof lng === 'number') found.set(String(a).trim(), [lat, lng]);
  }

  const sheet = ss.getSheetByName(TAB);
  const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const addrCol = header.indexOf('Address'), latCol = header.indexOf('Lat');
  if (addrCol < 0 || latCol < 0 || header[latCol + 1] !== 'Lng') throw new Error('Master needs Address, Lat and Lng columns.');
  const n = sheet.getLastRow() - 1;
  const addresses = sheet.getRange(2, addrCol + 1, n, 1).getValues();
  const coordsRange = sheet.getRange(2, latCol + 1, n, 2);
  const coords = coordsRange.getValues();
  let filled = 0;
  for (let i = 0; i < n; i++) {
    const hit = coords[i][0] === '' && found.get(String(addresses[i][0]).trim());
    if (hit) { coords[i] = hit; filled++; }
  }
  coordsRange.setValues(coords);
  clearMapCache(); // script writes don't fire onEdit
  ss.toast(`Filled ${filled} rows from "${source.getName()}". You can delete that tab now.`, 'Map', 30);
}

function fillRows() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(TAB);
  const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const addrCol = header.indexOf('Address');
  if (addrCol < 0) throw new Error('No "Address" column on ' + TAB);

  let latCol = header.indexOf('Lat');
  if (latCol < 0 || header[latCol + 1] !== 'Lng') {
    latCol = header.length;
    sheet.getRange(1, latCol + 1, 1, 2).setValues([['Lat', 'Lng']]);
  }
  const n = sheet.getLastRow() - 1;
  if (n < 1) return 'No rows to fill.';

  const addresses = sheet.getRange(2, addrCol + 1, n, 1).getValues();
  const coordsRange = sheet.getRange(2, latCol + 1, n, 2);
  const coords = coordsRange.getValues();
  const geocoder = Maps.newGeocoder().setRegion('us');
  const start = Date.now();
  let filled = 0, notFound = 0, left = 0, stopped = '';

  try {
    for (let i = 0; i < n; i++) {
      const address = String(addresses[i][0]).trim();
      if (!address || coords[i][0] !== '') continue; // only blank rows; clear a cell to redo it
      const ll = /^\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/.exec(address); // Address already "lat, lng"
      if (ll) { coords[i] = [Number(ll[1]), Number(ll[2])]; filled++; continue; }
      if (stopped || Date.now() - start > TIME_LIMIT_MS) { left++; continue; }
      try {
        const hit = geocodeWithRetry(geocoder, address);
        if (hit) { coords[i] = [hit.geometry.location.lat, hit.geometry.location.lng]; filled++; }
        else { coords[i] = ['not found', '']; notFound++; }
      } catch (e) {
        stopped = e.message; // e.g. daily quota used up: keep what we have, count the rest as left
        left++;
      }
      Utilities.sleep(GEOCODE_PAUSE_MS);
    }
  } finally {
    coordsRange.setValues(coords); // save progress even if something above throws
    clearMapCache(); // script writes don't fire onEdit
  }
  const msg = `Filled ${filled}. Not found: ${notFound}.` + (left ? ` ${left} left, run it again${stopped ? ' later' : ''}.` : '') +
    (stopped ? ` Stopped: ${stopped}` : '');
  try { SpreadsheetApp.getActive().toast(msg, 'Map', 30); } catch (e) { /* run from the map's Admin page: no sheet open */ }
  return msg;
}

const GEOCODE_PAUSE_MS = 500;

function geocodeWithRetry(geocoder, address) {
  for (let attempt = 1; ; attempt++) {
    try {
      return geocoder.geocode(address).results[0];
    } catch (e) {
      if (attempt >= 4 || !/short time/i.test(e.message)) throw e;
      Utilities.sleep(2000 * attempt); // Google asked us to slow down: back off and retry
    }
  }
}

function installHourlyTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'fillCoordinates')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('fillCoordinates').timeBased().everyHours(1).create();
  SpreadsheetApp.getActive().toast('New rows will get coordinates within an hour.', 'Map', 10);
}
