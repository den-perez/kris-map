// Cloudflare Worker that serves the map's data in well under a second, from a copy each sheet's Apps Script pushes
// here (Apps Script itself takes 5-20 s to answer). The sheet stays the source of truth; edits still go to Apps Script.
//   GET  /?sheet=<key>&pass=…  or  &token=<Google sign-in>  → the rows, for people on that sheet's Access tab
//   POST /push?sheet=<key>   Authorization: Bearer <PASS_SECRET>
//        body: {"access":[emails],"editors":[emails],"admins":[emails]} + "\n" + {"updated":…,"rows":[…]}
// Settings: PASS_SECRET (a secret) must equal PASS_SECRET in every sheet's script properties, so a pass made here
// also works for edits there. DATA is a KV namespace; the free plan allows 1,000 writes a day, so sheets push at
// most once a minute, and every 5 minutes after a busy day's first 400 (see pushIfChanged in apps-script.gs).
const CLIENT_ID = '208947719457-p29rh0prd0g1ktbjf0obi44l45vke2re.apps.googleusercontent.com';
const PASS_DAYS = 7;
const SHEET = /^[a-z0-9-]{1,32}$/;
const enc = new TextEncoder();

export default {
  async fetch(req, env) {
    const url = new URL(req.url), sheet = url.searchParams.get('sheet') || '';
    if (!SHEET.test(sheet)) return reply('{"error":"no sheet"}', 404);
    if (req.method === 'POST' && url.pathname === '/push') return push(req, env, sheet);
    if (req.method !== 'GET') return reply('{"error":"bad request"}', 405);

    // Sign-in first, so junk requests are turned away before the (large) stored copy is read.
    const p = url.searchParams;
    const pass = p.get('pass') ? await readPass(p.get('pass'), env) : null;
    const email = pass ? pass.e : await verifiedEmail(p.get('token'));
    if (!email) return reply('{"error":"signin"}');
    const stored = await env.DATA.get('sheet:' + sheet);
    if (!stored) return reply('{"error":"no data"}', 503); // this sheet hasn't pushed yet
    const cut = stored.indexOf('\n'); // JSON never contains a raw newline, so this splits head from rows
    const { access, editors, admins = [] } = JSON.parse(stored.slice(0, cut));
    if (!access.includes(email)) return reply(JSON.stringify({ error: 'not allowed', email }));

    // Same extras as the web app: a new pass (after a Google sign-in, then daily), canEdit for sheet editors and
    // canAdmin for whoever may open the Admin page (the sheet works that out and pushes the list).
    // Spliced onto the stored rows rather than parsing them: a big sheet would blow the free plan's CPU limit.
    const extra = {};
    if (!pass || pass.x * 1000 - Date.now() < (PASS_DAYS - 1) * 86400000) extra.pass = await makePass(email, env);
    if (editors.includes(email)) extra.canEdit = true;
    if (admins.includes(email)) extra.canAdmin = true;
    const head = JSON.stringify(extra).slice(1, -1), rows = stored.slice(cut + 1);
    return reply(head ? '{' + head + ',' + rows.slice(1) : rows);
  },
};

const reply = (body, status = 200) => new Response(body, { status, headers: {
  'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } });

async function push(req, env, sheet) {
  if (!env.PASS_SECRET || !same(req.headers.get('Authorization') || '', 'Bearer ' + env.PASS_SECRET)) {
    return reply('{"error":"not allowed"}', 403);
  }
  const body = await req.text(), cut = body.indexOf('\n');
  let head;
  try { head = JSON.parse(body.slice(0, cut)); } catch (e) { /* checked below */ }
  if (cut < 0 || !Array.isArray(head?.access) || !Array.isArray(head?.editors) ||
    (head.admins !== undefined && !Array.isArray(head.admins)) || !body.startsWith('{"updated":', cut + 1)) {
    return reply('{"error":"bad push"}', 400);
  }
  await env.DATA.put('sheet:' + sheet, body);
  return reply('{"ok":true}');
}

// Asks Google whether the sign-in token is genuine, unexpired and made for this map; returns its email or ''.
async function verifiedEmail(token) {
  if (!token || token.split('.').length !== 3) return ''; // not a Google sign-in token: don't ask Google
  const res = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token));
  if (!res.ok) return '';
  const t = await res.json();
  const ok = t.aud === CLIENT_ID && String(t.email_verified) === 'true' &&
    ['accounts.google.com', 'https://accounts.google.com'].includes(t.iss) && Number(t.exp) * 1000 > Date.now();
  return ok ? String(t.email).trim().toLowerCase() : '';
}

// Passes match apps-script.gs: base64url(JSON {e: email, x: expiry seconds}) + "." + base64url(HMAC-SHA256).
// Padding is ignored when comparing, in case the two sides pad differently.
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
