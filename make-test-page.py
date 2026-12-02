# Builds test.html: the map page (index.html) reading and writing projects through the D1 test API instead of the
# sheets. Rerun after changing index.html: python3 make-test-page.py. Each swap must match exactly once, or it stops.
import re
s = open('index.html').read()
# The names this adds must be new: the page's scripts share one scope, so a repeat stops the whole page.
for name in ['API', 'COMPANY', 'apiUrl', 'apiGet', 'API_COLS', 'apiMoney', 'apiReply', 'API_ERRORS']:
    assert not re.search(r'\b(const|let|var|function)\s+' + name + r'\b', s), name + ' is already used in index.html'
def swap(old, new):
    global s
    assert s.count(old) == 1, 'index.html changed, fix make-test-page.py: ' + old[:70]
    s = s.replace(old, new)

swap('<title>Projects Map</title>', '<title>TEST Projects Map</title>')
swap('document.title = `${sheet[1]} Projects Map`;', 'document.title = `TEST ${sheet[1]} Projects Map`;')
# Own storage, so the test page can't sign you out of the live map or overwrite its saved copy (same site).
swap("<script>\n// Not inside other sites' pages", """<script>
// TEST COPY (made by make-test-page.py): every saved key is prefixed "test:" so it never touches the live map's.
const localStorage = { getItem: k => window.localStorage.getItem('test:' + k),
  setItem: (k, v) => window.localStorage.setItem('test:' + k, v), removeItem: k => window.localStorage.removeItem('test:' + k) };
// Not inside other sites' pages""")
swap("const forgetSaved = () => Object.keys(localStorage).filter(k => /^(data|pass|changes|view)_/.test(k)).forEach(k => localStorage.removeItem(k));",
     "const forgetSaved = () => Object.keys(window.localStorage).filter(k => /^test:(data|pass|changes|view)_/.test(k)).forEach(k => window.localStorage.removeItem(k));")
# Not registering the offline helper: it would cache this page as the live map's offline copy.
swap("if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});\n", '')

# Reading: the API's projects, turned into the sheet-shaped rows the rest of the page already uses.
swap("const early = credential() && fetch(dataUrl(credential()));", """// ?api= points at a local copy of the API (npx wrangler dev in api/), honored only on this computer.
const API = (local && params.get('api')) || 'https://test-api.texdirt.com', COMPANY = 'demo';
const apiUrl = (path = '') => `${API}/projects${path}?company=${COMPANY}&map=${sheet[0]}`;
const apiGet = ([, value]) => fetch(apiUrl(), { headers: { Authorization: 'Bearer ' + value } });
const early = credential() && apiGet(credential());
// API column → the sheet column name the page shows.
const API_COLS = { name: 'Name', record_type: 'Record Type', category: 'Category', tier: 'Tier / Priority', status: 'Status',
  zone: 'Zone', address: 'Address', start_date: 'Start Date', end_date: 'End Date', general_contractor: 'General Contractor',
  value_usd: 'Project Value', notes: 'Notes', lat: 'Lat', lng: 'Lng' };
const apiMoney = n => n == null ? '' : '$' + n.toLocaleString('en-US');
const apiReply = d => ({ updated: Date.now(), canEdit: d.role !== 'viewer', rows: d.projects.map(p => {
  const r = { id: p.id };
  for (const k in API_COLS) r[API_COLS[k]] = k === 'value_usd' ? apiMoney(p[k]) : p[k] ?? '';
  return r;
}) });""")
swap("if (!req) req = fetch(dataUrl(credential() || ['token', await signIn(message)]));",
     "if (!req) req = apiGet(credential() || ['token', await signIn(message)]);")
swap("  if (!res.ok) throw new Error(res.status);\n  const data = await res.json();",
     "  const data = await res.json().catch(() => { throw new Error(res.status); }); // errors come back as JSON too")
swap("  return data;\n}\n", "  return apiReply(data);\n}\n")

# Edits and deletes: PATCH / DELETE /projects/<id>, then reload from the API.
swap("""async function change(body, it) {
  const out = await post({ ...body, match: { name: it.r['Name'] || '', address: it.r['Address'] || '' } });
  use(out.rows ? out : await getData('Please sign in again.'), true); // the web app sends the fresh rows back
}""", """const API_ERRORS = { 'signin': CHANGE_ERRORS.signin, 'read only': CHANGE_ERRORS['not an editor'],
  'not found': 'This project was deleted since the map loaded. Reload the page.', 'name required': 'A project needs a name.' };
async function change(body, it) {
  const cred = credential();
  if (!cred) throw new Error(CHANGE_ERRORS.signin);
  const fields = {}, back = Object.fromEntries(Object.entries(API_COLS).map(([k, f]) => [f, k]));
  for (const [f, v] of Object.entries(body.values || {})) {
    if (f !== 'Project Value') { fields[back[f]] = v; continue; }
    const n = v.replace(/[$,\\s]/g, '');
    if (n && !/^\\d+$/.test(n)) throw new Error('Project Value must be a whole dollar amount, like $64,000,000.');
    fields.value_usd = n ? Number(n) : null;
  }
  if (fields.address) { // a new address moves the pin, when OpenStreetMap can place it
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=us&q=${encodeURIComponent(fields.address)}`);
      const [hit] = await res.json();
      if (hit) { fields.lat = Number(hit.lat); fields.lng = Number(hit.lon); }
    } catch (e) { /* keep the old position */ }
  }
  let out;
  try {
    const del = body.action === 'delete';
    const res = await fetch(apiUrl('/' + it.r.id), { method: del ? 'DELETE' : 'PATCH',
      headers: { Authorization: 'Bearer ' + cred[1], 'Content-Type': 'application/json' }, body: del ? undefined : JSON.stringify(fields) });
    out = await res.json();
  } catch (e) { throw new Error("Couldn't reach the database. Check your connection and try again."); }
  if (out.error) throw new Error(API_ERRORS[out.error] || `Couldn't save (${out.error}).`);
  use(await getData('Please sign in again.'), true);
}""")
swap("flash('Saved to the sheet.')", "flash('Saved.')")
swap("The row is moved to the sheet's Deleted tab.", "It can be restored from the database's change log.")

open('test.html', 'w').write(s)
print('test.html written')
