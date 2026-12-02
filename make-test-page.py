# Builds test.html: the map page (index.html) reading and writing projects through the D1 test API instead of the
# sheets. Rerun after changing index.html: python3 make-test-page.py. Each swap must match exactly once, or it stops.
import re
s = open('index.html').read()
# The names this adds must be new: the page's scripts share one scope, so a repeat stops the whole page.
for name in ['API', 'COMPANY', 'apiUrl', 'apiGet', 'API_COLS', 'apiMoney', 'apiReply', 'API_ERRORS', 'apiNames', 'apiMaps']:
    assert not re.search(r'\b(const|let|var|function)\s+' + name + r'\b', s), name + ' is already used in index.html'
def swap(old, new):
    global s
    assert s.count(old) == 1, 'index.html changed, fix make-test-page.py: ' + old[:70]
    s = s.replace(old, new)

swap('<title>Projects Map</title>', '<title>TEST Projects Map</title>')
# The database calls the Austin sheet's map "texas" (the live map still says austin); old ?sheet=austin links still work.
swap("  ['austin', 'Austin Metro',", "  ['texas', 'Texas',")
swap("const sheet = SHEETS.find(s => s[0] === params.get('sheet')) || SHEETS[0];",
     "const sheet = SHEETS.find(s => s[0] === (params.get('sheet') === 'austin' ? 'texas' : params.get('sheet'))) || SHEETS[0];")
swap('document.title = `${sheet[1]} Projects Map`;', 'document.title = `TEST ${sheet[1]} Projects Map`;')
# Own storage, so the test page can't sign you out of the live map or overwrite its saved copy (same site).
swap("<script>\n// Not inside other sites' pages", """<script>
// TEST COPY (made by make-test-page.py): every saved key is prefixed "test:" so it never touches the live map's.
const localStorage = { getItem: k => window.localStorage.getItem('test:' + k),
  setItem: (k, v) => window.localStorage.setItem('test:' + k, v), removeItem: k => window.localStorage.removeItem('test:' + k) };
// Not inside other sites' pages""")
swap("const forgetSaved = () => Object.keys(localStorage).filter(k => /^(data|pass|changes|view)_/.test(k)).forEach(k => localStorage.removeItem(k));",
     "const forgetSaved = () => Object.keys(window.localStorage).filter(k => /^test:(data|pass|changes|view)(_|$)/.test(k)).forEach(k => window.localStorage.removeItem(k));")
# One sign-in for every map: the API's pass belongs to the person, not the map (access is per company).
swap("const PASS = `pass_${sheet[0]}`;", "const PASS = 'pass';")
swap("const passOk = p => p && passClaims(p).x * 1000 > Date.now() + 60000;\n", """const passOk = p => p && passClaims(p).x * 1000 > Date.now() + 60000;
// Picks up a pass saved per map before there was one for all, so nobody has to sign in again.
if (!passOk(localStorage.getItem(PASS))) {
  const old = Object.keys(window.localStorage).filter(k => k.startsWith('test:pass_')).map(k => window.localStorage.getItem(k)).find(passOk);
  if (old) localStorage.setItem(PASS, old);
}
""")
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
// Whole dollars → the sheets' style: 165000000000 → "165B", 999300000 → "999.3M", 500000 → "0.5M", 253 → "253".
const apiMoney = n => n == null ? '' : n >= 1e9 ? +(n / 1e9).toPrecision(12) + 'B' : n >= 1e4 ? +(n / 1e6).toPrecision(12) + 'M' : String(n);
// Map names come from the database's maps table, so renaming one there renames it here. Kept on this device so the
// next visit starts with them; each load refreshes them. Maps the database has that aren't in SHEETS are left out.
const apiNames = names => { for (const s of SHEETS) if (names[s[0]]) s[1] = names[s[0]]; };
try { apiNames(JSON.parse(localStorage.getItem('mapNames')) || {}); } catch (e) { /* none saved yet */ }
function apiMaps(maps) {
  const names = Object.fromEntries(maps.map(m => [m.key, m.name]));
  localStorage.setItem('mapNames', JSON.stringify(names));
  if (SHEETS.every(s => !names[s[0]] || names[s[0]] === s[1])) return;
  apiNames(names); // the switcher, title and phone button were drawn with the old names
  $('sheet').innerHTML = SHEETS.map(s => `<option value="${s[0]}"${s === sheet ? ' selected' : ''}>${esc(s[1])}</option>`).join('');
  document.title = `TEST ${sheet[1]} Projects Map`;
  labelToggle(panel.classList.contains('open'));
}
const apiReply = d => (d.maps && apiMaps(d.maps), { updated: Date.now(), canEdit: d.role !== 'viewer', rows: d.projects.map(p => {
  const r = { id: p.id, updated_at: p.updated_at }; // the version edits and deletes send back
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
  'not found': 'This project was deleted since the map loaded. Reload the page.',
  'changed': "Someone else saved this project after you opened it, so your change wasn't saved. Reload the page to see theirs, then make yours again.", 'name required': 'A project needs a name.' };
async function change(body, it) {
  const cred = credential();
  if (!cred) throw new Error(CHANGE_ERRORS.signin);
  const fields = {}, back = Object.fromEntries(Object.entries(API_COLS).map(([k, f]) => [f, k]));
  for (const [f, v] of Object.entries(body.values || {})) {
    if (f !== 'Project Value') { fields[back[f]] = v; continue; }
    const m = /^(\\d+(?:\\.\\d+)?)([KMB]?)$/i.exec(v.replace(/[$,\\s]/g, '')); // "64M", "1.2B", "$64,000,000"
    if (v.trim() && !m) throw new Error('Project Value must be an amount like 64M, 1.2B or 64,000,000.');
    fields.value_usd = m ? Math.round(m[1] * ({ K: 1e3, M: 1e6, B: 1e9 }[m[2].toUpperCase()] || 1)) : null;
  }
  if (fields.address) { // a new address moves the pin, when OpenStreetMap can place it
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=us&q=${encodeURIComponent(fields.address)}`);
      const [hit] = await res.json();
      if (hit) { fields.lat = Number(hit.lat); fields.lng = Number(hit.lon); }
    } catch (e) { /* keep the old position */ }
  }
  const isNew = !it.r.id;
  if (isNew && !(fields.lat && fields.lng)) throw new Error(fields.address
    ? "OpenStreetMap couldn't find that address. Check it, or add the city and state."
    : 'Add an address, so the project can go on the map.');
  let out;
  try {
    const del = body.action === 'delete';
    const res = await fetch(apiUrl(isNew ? '' : '/' + it.r.id), { method: del ? 'DELETE' : isNew ? 'POST' : 'PATCH',
      headers: { Authorization: 'Bearer ' + cred[1], 'Content-Type': 'application/json' }, body: JSON.stringify({ ...(del ? {} : fields), updated_at: it.r.updated_at }) });
    out = await res.json();
  } catch (e) { throw new Error("Couldn't reach the database. Check your connection and try again."); }
  if (out.error) throw new Error(API_ERRORS[out.error] || `Couldn't save (${out.error}).`);
  use(await getData('Please sign in again.'), true);
  if (!isNew) return;
  const made = items.find(x => x.key === it.key);
  if (!made) return closeDetail();
  const box = $('tiers').querySelector(`input[value="${made.layer}"]`); // so the new project shows even if its tier was off
  if (box && !box.checked) { box.checked = true; render(); }
  openDetail(made);
}""")
swap("flash('Saved to the sheet.')", "flash('Saved.')")
swap("The row is moved to the sheet's Deleted tab.", "It can be restored from the database's change log.")

# Add project (editors and admins): the Edit form, empty, under the filters. Saving POSTs it, then opens it.
swap("  <div id=\"count\" aria-live=\"polite\"></div>",
     "  <div id=\"addrow\" hidden><button type=\"button\" id=\"addbtn\">+ Add project</button></div>\n  <div id=\"count\" aria-live=\"polite\"></div>")
swap("  #all button:focus-visible { outline: 2px solid #0288D1; outline-offset: 2px; border-radius: 4px; }\n",
     "  #all button:focus-visible { outline: 2px solid #0288D1; outline-offset: 2px; border-radius: 4px; }\n"
     "  #addrow { padding: 4px 0 2px; }\n"
     "  #addbtn { font: inherit; font-size: 13px; font-weight: 600; color: #0277BD; background: none; border: 0; padding: 2px 0; cursor: pointer; }\n"
     "  #addbtn:hover { text-decoration: underline; }\n"
     "  #addbtn:focus-visible { outline: 2px solid #0288D1; outline-offset: 2px; border-radius: 4px; }\n"
     "  @media (pointer: coarse) { #addbtn { font-size: 15px; padding: 8px 0; } }\n")
swap("  html.dark #all button,\n", "  html.dark #all button,\n  html.dark #addbtn,\n")
swap("  html.dark #all button:focus-visible,\n", "  html.dark #all button:focus-visible,\n  html.dark #addbtn:focus-visible,\n")
swap("  canEdit = !!reply?.canEdit;\n", "  canEdit = !!reply?.canEdit;\n  $('addrow').hidden = !canEdit;\n")
swap("function stopEditing() {\n  if (!shownItem) return;", """document.getElementById('addbtn').onclick = () => { // $ isn't defined yet at this point in the page
  if (editing && !confirm('Discard the changes you were making?')) return;
  if (!detail.hidden) closeDetail();
  returnFocus = $('addbtn');
  detail.hidden = false;
  if (!narrow.matches) { if (panel.classList.contains('shut')) setShut(false); panel.inert = true; }
  editForm({ r: Object.fromEntries(['Name', ...FIELDS].map(f => [f, ''])), key: null });
  $('dname').textContent = 'Add project';
};
function stopEditing() {
  if (!shownItem) return closeDetail(); // cancelling Add project""")
open('test.html', 'w').write(s)
print('test.html written')
