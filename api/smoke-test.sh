#!/bin/sh
# Runs the API locally on a throwaway D1 copy (nothing on Cloudflare is touched) and checks each route.
set -e
cd "$(dirname "$0")"
T=$(mktemp -d); PORT=8798; U="http://localhost:$PORT/projects?company=texdirt&map=us"
# Stop wrangler itself, not just the npx in front of it: a server left running would answer the next run's checks.
trap 'kill $DEV 2>/dev/null; pkill -f -- "--persist-to $T" 2>/dev/null; rm -rf "$T"' EXIT
npx wrangler d1 execute projects-map --local --persist-to "$T" --file schema.sql >/dev/null
npx wrangler d1 execute projects-map --local --persist-to "$T" --command "
  INSERT INTO companies (id, name, slug) VALUES (1, 'TexDirt', 'texdirt'), (2, 'Other', 'other');
  INSERT INTO maps (id, company_id, key, name) VALUES (1, 1, 'us', 'US'), (2, 1, 'texas', 'Texas'), (3, 2, 'us', 'US');
  INSERT INTO users (id, email) VALUES (1, 'ed@x.com'), (2, 'vi@x.com'), (3, 'ad@x.com'), (4, 'ad2@x.com');
  INSERT INTO memberships (company_id, user_id, role) VALUES (1, 1, 'editor'), (1, 2, 'viewer'), (1, 3, 'admin'), (2, 4, 'admin');
  INSERT INTO map_access (user_id, map_id) VALUES (1, 1), (1, 2), (2, 1), (2, 2);
  INSERT INTO projects (company_id, map_id, name) VALUES (1, 2, 'Texas only');" >/dev/null
printf 'PASS_SECRET=localtest\n' > "$T/vars"
npx wrangler dev --local --persist-to "$T" --env-file "$T/vars" --port $PORT --test-scheduled >"$T/log" 2>&1 & DEV=$!
for i in $(seq 1 40); do curl -s "localhost:$PORT" >/dev/null && break; sleep 1; done
pass() { node -e 'const c=require("crypto"),b=s=>Buffer.from(s).toString("base64url");
  const body=b(JSON.stringify({e:process.argv[1],x:Math.floor(Date.now()/1000)+86400}));
  console.log(body+"."+c.createHmac("sha256","localtest").update(body).digest("base64url"))' "$1"; }
ED="Authorization: Bearer $(pass ed@x.com)"; VI="Authorization: Bearer $(pass vi@x.com)"; AD="Authorization: Bearer $(pass ad@x.com)"
fail=0
check() { [ $# -eq 3 ] || { echo "FAIL $1: check got $# arguments"; fail=1; return; }; case "$2" in *"$3"*) echo "ok   $1";; *) echo "FAIL $1: $2"; fail=1;; esac; }
check "no sign-in"        "$(curl -s "$U")" '"error":"signin"'
check "forged pass"       "$(curl -s -H 'Authorization: Bearer e30.abc' "$U")" '"error":"signin"'
check "not a member"      "$(curl -s -H "Authorization: Bearer $(pass no@x.com)" "$U")" '"not allowed"'
check "create"            "$(curl -s -H "$ED" -X POST -d '{"name":" School ","value_usd":5,"lat":30.2,"evil":1}' "$U")" '"id":2,"name":"School"'
check "create needs name" "$(curl -s -H "$ED" -X POST -d '{"status":"x"}' "$U")" 'name required'
check "bad lat"           "$(curl -s -H "$ED" -X POST -d '{"name":"a","lat":99}' "$U")" 'bad lat'
check "viewer can read"   "$(curl -s -H "$VI" "$U")" '"role":"viewer","maps":[{"key":"us","name":"US"},{"key":"texas","name":"Texas"}]'
check "viewer can't edit" "$(curl -s -H "$VI" -X PATCH -d '{"status":"x"}' "localhost:$PORT/projects/2?company=texdirt&map=us")" 'read only'
P2="localhost:$PORT/projects/2?company=texdirt&map=us"
v() { curl -s -H "$ED" "$U" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).projects.find(p=>p.id===2).updated_at))'; }
V1=$(v)
# Bodies are built with printf: a {…,…} written inline inside $( ) gets brace-expanded by the shell.
body() { printf '{"status":"%s","updated_at":"%s"}' "$1" "$2"; }
check "update needs version" "$(curl -s -H "$ED" -X PATCH -d '{"status":"x"}' "$P2")" 'updated_at required'
check "update"            "$(curl -s -H "$ED" -X PATCH -d "$(body Active "$V1")" "$P2")" '"status":"Active"'
check "stale update"      "$(curl -s -H "$ED" -X PATCH -d "$(body Lost "$V1")" "$P2")" '"error":"changed","project":{"id":2'
check "stale kept theirs" "$(curl -s -H "$ED" "$U")" '"status":"Active"'
check "other map's row"   "$(curl -s -H "$ED" -X PATCH -d "$(body x x)" "localhost:$PORT/projects/1?company=texdirt&map=us")" 'not found'
check "stale delete"      "$(curl -s -H "$ED" -X DELETE -d "$(printf '{"updated_at":"%s"}' "$V1")" "$P2")" '"error":"changed"'
check "delete"            "$(curl -s -H "$ED" -X DELETE -d "$(printf '{"updated_at":"%s"}' "$(v)")" "$P2")" '"ok":true'
check "deleted is hidden" "$(curl -s -H "$ED" "$U")" '"projects":[]'
check "change log"        "$(npx wrangler d1 execute projects-map --local --persist-to "$T" --json --command \
  "SELECT group_concat(action) AS a, max(changes) AS c FROM project_changes WHERE project_id = 2" 2>/dev/null)" \
  '"a": "create,update,delete"' # a refused save leaves no entry
M="localhost:$PORT/members?company=texdirt&map=us"
nols() { sed -E 's/,"last_seen":("[^"]*"|null)//g'; } # last_seen changes with the clock
member() { printf '{"email":"%s","role":"%s"}' "$1" "$2"; }
check "editor can't admin"  "$(curl -s -H "$ED" "$M")" 'not an admin'
check "admin lists people"  "$(curl -s -H "$AD" "$M" | nols)" '"members":[{"email":"ad@x.com","role":"admin","alerts":true,"maps":["us","texas"]},{"email":"ed@x.com","role":"editor","alerts":true,"maps":["us","texas"]},{"email":"vi@x.com","role":"viewer","alerts":true,"maps":["us","texas"]}]'
check "admin lists the maps" "$(curl -s -H "$AD" "$M")" '"maps":[{"key":"us","name":"US"},{"key":"texas","name":"Texas"}],"members"'
check "admin opens every map" "$(curl -s -H "$AD" "localhost:$PORT/projects?company=texdirt&map=texas")" '"role":"admin"'
check "add someone"         "$(curl -s -H "$AD" -X POST -d "$(member ' New@X.com ' viewer)" "$M" | nols)" '{"email":"new@x.com","role":"viewer","alerts":true,"maps":["us","texas"]}'
check "newcomer can read"   "$(curl -s -H "Authorization: Bearer $(pass new@x.com)" "$U")" '"role":"viewer"'
check "change role"         "$(curl -s -H "$AD" -X POST -d "$(member new@x.com editor)" "$M" | nols)" '{"email":"new@x.com","role":"editor","alerts":true,"maps":["us","texas"]}'
withmaps() { printf '{"email":"%s","role":"%s","maps":%s}' "$1" "$2" "$3"; }
NEW="Authorization: Bearer $(pass new@x.com)"; UT="localhost:$PORT/projects?company=texdirt&map=texas"
check "limit to one map"    "$(curl -s -H "$AD" -X POST -d "$(withmaps new@x.com viewer '["texas"]')" "$M" | nols)" '{"email":"new@x.com","role":"viewer","alerts":true,"maps":["texas"]}'
check "that map opens"      "$(curl -s -H "$NEW" "$UT")" '"role":"viewer","maps":[{"key":"texas","name":"Texas"}]'
check "the other doesn't"   "$(curl -s -H "$NEW" "$U")" '"error":"not allowed","email":"new@x.com","maps":[{"key":"texas","name":"Texas"}]'
check "needs a map"         "$(curl -s -H "$AD" -X POST -d "$(withmaps new@x.com viewer '[]')" "$M")" 'bad maps'
check "unknown map"         "$(curl -s -H "$AD" -X POST -d "$(withmaps new@x.com viewer '["mars"]')" "$M")" 'bad maps'
check "other company's map" "$(curl -s -H "$AD" -X POST -d "$(withmaps new@x.com viewer '["us","texas","x"]')" "$M")" 'bad maps'
check "role change keeps maps" "$(curl -s -H "$AD" -X POST -d "$(member new@x.com editor)" "$M" | nols)" '{"email":"new@x.com","role":"editor","alerts":true,"maps":["texas"]}'
check "admin gets every map" "$(curl -s -H "$AD" -X POST -d "$(withmaps new@x.com admin '["texas"]')" "$M" | nols)" '{"email":"new@x.com","role":"admin","alerts":true,"maps":["us","texas"]}'
check "demoted keeps both"  "$(curl -s -H "$AD" -X POST -d "$(member new@x.com editor)" "$M" | nols)" '{"email":"new@x.com","role":"editor","alerts":true,"maps":["us","texas"]}'
check "bad role"            "$(curl -s -H "$AD" -X POST -d "$(member new@x.com owner)" "$M")" 'bad role'
check "bad email"           "$(curl -s -H "$AD" -X POST -d "$(member nope viewer)" "$M")" 'bad email'
check "not yourself"        "$(curl -s -H "$AD" -X POST -d "$(member AD@x.com viewer)" "$M")" '"error":"yourself"'
check "remove"              "$(curl -s -H "$AD" -X DELETE -d "$(member new@x.com '')" "$M" | nols)" '"members":[{"email":"ad@x.com","role":"admin","alerts":true,"maps":["us","texas"]},{"email":"ed@x.com","role":"editor","alerts":true,"maps":["us","texas"]},{"email":"vi@x.com","role":"viewer","alerts":true,"maps":["us","texas"]}]'
check "removed is out"      "$(curl -s -H "Authorization: Bearer $(pass new@x.com)" "$U")" '"error":"not allowed","email":"new@x.com","maps":[]'
check "removal clears maps" "$(npx wrangler d1 execute projects-map --local --persist-to "$T" --command "SELECT count(*) AS n FROM map_access a JOIN users u ON u.id = a.user_id WHERE u.email = 'new@x.com'" --json)" '"n": 0'
H="localhost:$PORT/changes?company=texdirt&map=us"
check "history: editor refused" "$(curl -s -H "$ED" "$H")" 'not an admin'
check "history lists changes"   "$(curl -s -H "$AD" "$H")" '"action":"delete","who":"ed@x.com","project_id":2,"name":"School","deleted":1'
check "history: this map only"  "$(curl -s -H "$AD" "$H")" '"more":false'
check "history: texas row not in us" "$(curl -s -H "$AD" "$H" | grep -c 'Texas only')" '0'
check "history pages"           "$(curl -s -H "$AD" "$H&before=1")" '"changes":[]'
check "restore: editor refused" "$(curl -s -H "$ED" -X POST -d '{"restore":2}' "$H")" 'not an admin'
check "restore: other map"      "$(curl -s -H "$AD" -X POST -d '{"restore":1}' "$H")" 'not found'
check "restore"                 "$(curl -s -H "$AD" -X POST -d '{"restore":2}' "$H")" '"ok":true'
check "restored is back"        "$(curl -s -H "$ED" "$U")" '"name":"School"'
check "restore logged"          "$(curl -s -H "$AD" "$H")" '"action":"restore","who":"ad@x.com"'
check "restore twice"           "$(curl -s -H "$AD" -X POST -d '{"restore":2}' "$H")" 'not found'
check "restore bad body"        "$(curl -s -H "$AD" -X POST -d '{"restore":"x"}' "$H")" 'bad request'
# Manage Access: alerts on/off per person
check "list shows alerts"    "$(curl -s -H "$AD" "$M")" '"email":"vi@x.com","role":"viewer","alerts":true'
check "admin turns one off"  "$(curl -s -H "$AD" -X POST -d '{"email":"vi@x.com","alerts":false}' "$M")" '"email":"vi@x.com","role":"viewer","alerts":false'
check "off keeps role+maps"  "$(curl -s -H "$AD" "$M")" '"email":"vi@x.com","role":"viewer","alerts":false,"maps":["us","texas"]'
check "admin sets own"       "$(curl -s -H "$AD" -X POST -d '{"email":"ad@x.com","alerts":false}' "$M")" '"email":"ad@x.com","role":"admin","alerts":false'
check "alerts for non-member" "$(curl -s -H "$AD" -X POST -d '{"email":"zz@x.com","alerts":false}' "$M")" '"error":"not found"'
check "alerts: other company" "$(curl -s -H "$AD" -X POST -d '{"email":"ad2@x.com","alerts":false}' "$M")" '"error":"not found"'
check "editor can't set"     "$(curl -s -H "$ED" -X POST -d '{"email":"vi@x.com","alerts":true}' "$M")" 'not an admin'
curl -s -H "$AD" -X POST -d '{"email":"vi@x.com","alerts":true}' "$M" >/dev/null
curl -s -H "$AD" -X POST -d '{"email":"ad@x.com","alerts":true}' "$M" >/dev/null
# $1B alerts: sent through the local simulation of the EMAIL binding, which logs each message
check "small project: no email" "$(curl -s -H "$ED" -X POST -d '{"name":"Small","value_usd":999999999}' "$U" >/dev/null; sleep 2; grep -c 'To: ' "$T/log" || true)" '0'
BIGP=$(curl -s -H "$ED" -X POST -d '{"name":"Giga <b>Plant</b>","value_usd":1000000000,"address":"1 Main St"}' "$U")
check "big project created" "$BIGP" '"name":"Giga <b>Plant</b>"'
sleep 3
check "email to admin"   "$(grep -c 'To: ad@x.com' "$T/log" || true)" '1'
check "email to editor"  "$(grep -c 'To: ed@x.com' "$T/log" || true)" '1'
check "email to viewer"  "$(grep -c 'To: vi@x.com' "$T/log" || true)" '1'
check "not to others"    "$(grep -c 'To: ad2@x.com' "$T/log" || true)" '0'
BID=$(echo "$BIGP" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).project.id))')
SMALL=$(curl -s -H "$ED" "$U" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const p=JSON.parse(s).projects.find(x=>x.name==="Small");console.log(p.id+" "+p.updated_at)})')
SID=${SMALL%% *}; SUP=${SMALL#* }
check "edit up to \$1B"  "$(curl -s -H "$ED" -X PATCH -d "$(printf '{"value_usd":2500000000,"updated_at":"%s"}' "$SUP")" "localhost:$PORT/projects/$SID?company=texdirt&map=us")" '"value_usd":2500000000'
sleep 3
check "edit sent emails" "$(grep -c 'To: vi@x.com' "$T/log" || true)" '2'
V2=$(curl -s -H "$ED" "$U" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).projects.find(x=>x.name==="Small").updated_at))')
curl -s -H "$ED" -X PATCH -d "$(printf '{"value_usd":900000000,"updated_at":"%s"}' "$V2")" "localhost:$PORT/projects/$SID?company=texdirt&map=us" >/dev/null
V3=$(curl -s -H "$ED" "$U" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).projects.find(x=>x.name==="Small").updated_at))')
curl -s -H "$ED" -X PATCH -d "$(printf '{"value_usd":3000000000,"updated_at":"%s"}' "$V3")" "localhost:$PORT/projects/$SID?company=texdirt&map=us" >/dev/null
sleep 3
check "never twice"      "$(grep -c 'To: vi@x.com' "$T/log" || true)" '2'
check "alerts default on" "$(curl -s -H "$VI" "$U")" '"alerts":true'
S="localhost:$PORT/settings?company=texdirt&map=us"
check "alerts off"       "$(curl -s -H "$VI" -X POST -d '{"alerts":false}' "$S")" '{"alerts":false}'
check "alerts show off"  "$(curl -s -H "$VI" "$U")" '"alerts":false'
check "settings bad body" "$(curl -s -H "$VI" -X POST -d '{"alerts":"x"}' "$S")" 'bad request'
curl -s -H "$ED" -X POST -d '{"name":"Third","value_usd":4000000000}' "$U" >/dev/null; sleep 3
check "opted out gets none" "$(grep -c 'To: vi@x.com' "$T/log" || true)" '2'
check "alerts on again"  "$(curl -s -H "$VI" -X POST -d '{"alerts":true}' "$S")" '{"alerts":true}'
UT=$(node -e 'const c=require("crypto");console.log(c.createHmac("sha256","localtest").update("unsub:2").digest("base64url"))')
UL="localhost:$PORT/unsubscribe?u=2&t=$UT"
check "unsub page"       "$(curl -s "$UL")" 'Turn off these emails'
check "GET changes nothing" "$(curl -s -H "$VI" "$U")" '"alerts":true'
check "unsub POST"       "$(curl -s -X POST -d 'List-Unsubscribe=One-Click' "$UL")" 'Done'
check "unsub turned off" "$(curl -s -H "$VI" "$U")" '"alerts":false'
check "unsub bad token"  "$(curl -s -X POST "localhost:$PORT/unsubscribe?u=3&t=$UT")" 'valid.'
# Alerts tab: amount, pause, log, test email
A="localhost:$PORT/alerts?company=texdirt&map=us"
count() { grep -c 'To: ad@x.com' "$T/log" || true; }
check "alerts: editor refused" "$(curl -s -H "$ED" "$A")" 'not an admin'
check "alerts: defaults"     "$(curl -s -H "$AD" "$A")" '"alert_usd":1000000000,"alerts_on":true,"can_send":true'
check "alerts: log has sends" "$(curl -s -H "$AD" "$A")" '"project_name":"Giga <b>Plant</b>","email":"ad@x.com","status":"sent","error":null'
check "alerts: amount too small" "$(curl -s -H "$AD" -X POST -d '{"alert_usd":5}' "$A")" 'bad amount'
check "alerts: amount not a number" "$(curl -s -H "$AD" -X POST -d '{"alert_usd":"x"}' "$A")" 'bad amount'
N0=$(count)
check "alerts: raise amount" "$(curl -s -H "$AD" -X POST -d '{"alert_usd":5000000000}' "$A")" '"alert_usd":5000000000'
curl -s -H "$ED" -X POST -d '{"name":"Mid","value_usd":3000000000}' "$U" >/dev/null; sleep 3
check "below new amount: none" "$(count)" "$N0"
curl -s -H "$ED" -X POST -d '{"name":"Huge","value_usd":6000000000}' "$U" >/dev/null; sleep 3
check "above new amount: sent" "$(count)" "$((N0 + 1))"
check "alerts: pause"        "$(curl -s -H "$AD" -X POST -d '{"alerts_on":false}' "$A")" '"alerts_on":false'
curl -s -H "$ED" -X POST -d '{"name":"WhilePaused","value_usd":9000000000}' "$U" >/dev/null; sleep 3
check "paused: none"         "$(count)" "$((N0 + 1))"
check "alerts: resume"       "$(curl -s -H "$AD" -X POST -d '{"alerts_on":true,"alert_usd":1000000000}' "$A")" '"alerts_on":true'
check "alerts: test email"   "$(curl -s -H "$AD" -X POST -d '{"test":true}' "$A")" '"project_name":"Sample Project (test)","email":"ad@x.com","status":"sent"'
sleep 2; check "test email arrives"   "$(count)" "$((N0 + 2))"
check "alerts: other company's log" "$(curl -s -H "Authorization: Bearer $(pass ad2@x.com)" "localhost:$PORT/alerts?company=other&map=us")" '"log":[]'
# Projects put straight into the database (a SQL import, the D1 console) get their email from the every-minute job
db() { npx wrangler d1 execute projects-map --local --persist-to "$T" --command "$1" --json; }
tick() { curl -s "localhost:$PORT/__scheduled?cron=*+*+*+*+*" >/dev/null; sleep 3; }
N1=$(count)
db "INSERT INTO projects (company_id, map_id, name, value_usd) VALUES (1, 1, 'Imported Big', 2000000000),
  (1, 1, 'Imported Small', 5000000), (1, 1, 'Imported Old', 3000000000), (1, 1, 'Imported Gone', 3000000000);
  UPDATE projects SET created_at = datetime('now', '-3 days') WHERE name = 'Imported Old';
  UPDATE projects SET deleted_at = datetime('now') WHERE name = 'Imported Gone';" >/dev/null
tick
check "import: big one emailed"   "$(count)" "$((N1 + 1))"
check "import: logged"            "$(curl -s -H "$AD" "$A")" '"project_name":"Imported Big","email":"ad@x.com","status":"sent"'
check "import: marked done"       "$(db "SELECT count(*) AS n FROM projects WHERE name = 'Imported Big' AND alerted_at IS NOT NULL")" '"n": 1'
tick
check "import: never twice"       "$(count)" "$((N1 + 1))"
check "import: small, old, deleted left alone" "$(db "SELECT count(*) AS n FROM alert_log WHERE project_name IN ('Imported Small', 'Imported Old', 'Imported Gone')")" '"n": 0'
check "import: earlier paused ones not sent" "$(db "SELECT count(*) AS n FROM alert_log WHERE project_name IN ('Mid', 'WhilePaused')")" '"n": 0'
curl -s -H "$AD" -X POST -d '{"alerts_on":false}' "$A" >/dev/null
db "INSERT INTO projects (company_id, map_id, name, value_usd) VALUES (1, 1, 'Imported While Paused', 2000000000)" >/dev/null
tick
check "import while paused: none" "$(count)" "$((N1 + 1))"
curl -s -H "$AD" -X POST -d '{"alerts_on":true}' "$A" >/dev/null
tick
check "resume: no backlog"        "$(count)" "$((N1 + 1))"
db "INSERT INTO projects (company_id, map_id, name, value_usd) VALUES (1, 1, 'Imported Under', 500000000)" >/dev/null
curl -s -H "$AD" -X POST -d '{"alert_usd":100000000}' "$A" >/dev/null
tick
check "lower amount: no backlog"  "$(count)" "$((N1 + 1))"
curl -s -H "$AD" -X POST -d '{"alert_usd":1000000000}' "$A" >/dev/null
db "INSERT INTO projects (company_id, map_id, name, value_usd) VALUES (1, 2, 'Imported Texas', 7000000000)" >/dev/null
tick
check "import after all that"     "$(count)" "$((N1 + 2))"
mapsin() { grep -A3 "project: $1\$" "$T/log" | sed -n 's/^Text: //p' | xargs cat | grep -o 'sheet=[a-z]*' | sort -u | tr '\n' ,; }
check "import: right map in link" "[$(mapsin 'Imported Texas')]" '[sheet=texas,]'
# A hidden map (maps.hidden_at) doesn't show anywhere, but its projects and people's access to it are kept
ntx() { db "SELECT count(*) AS n FROM projects WHERE map_id = 2" | grep -o '"n": [0-9]*' | grep -o '[0-9]*$'; }
NTX=$(ntx)
db "UPDATE maps SET hidden_at = datetime('now') WHERE id = 2" >/dev/null
TX="localhost:$PORT/projects?company=texdirt&map=texas"
check "hidden: won't open"         "$(curl -s -H "$ED" "$TX")" '"error":"not allowed","email":"ed@x.com","maps":[{"key":"us","name":"US"}]'
check "hidden: not even for admin" "$(curl -s -H "$AD" "$TX")" '"error":"not allowed"'
check "hidden: not in switcher"    "$(curl -s -H "$VI" "$U")" '"maps":[{"key":"us","name":"US"}],'
check "hidden: not in Manage Access" "$(curl -s -H "$AD" "$M")" '"maps":[{"key":"us","name":"US"}],"members"'
curl -s -H "$AD" -X POST -d "$(withmaps ed@x.com editor '["us"]')" "$M" >/dev/null
check "hidden: ticking keeps access" "$(db "SELECT count(*) AS n FROM map_access WHERE user_id = 1 AND map_id = 2")" '"n": 1'
N2=$(count)
db "INSERT INTO projects (company_id, map_id, name, value_usd) VALUES (1, 2, 'Hidden Big', 8000000000)" >/dev/null
tick
check "hidden: no email"           "$(count)" "$N2"
check "hidden: projects kept"      "[$(ntx)]" "[$((NTX + 1))]"
db "UPDATE maps SET hidden_at = NULL WHERE id = 2" >/dev/null
check "unhidden: opens again"      "$(curl -s -H "$ED" "$TX")" '"role":"editor","maps":[{"key":"us","name":"US"},{"key":"texas","name":"Texas"}]'
check "preflight"         "$(curl -s -i -X OPTIONS "$U" | tr -d '\r')" 'Access-Control-Allow-Methods: GET, POST, PATCH, DELETE'
C="localhost:$PORT/contact"
check "contact saves"       "$(curl -s -X POST -d '{"name":"Pat","email":"pat@x.com","message":"Hi"}' "$C")" '{"ok":true}'
check "contact bad email"   "$(curl -s -X POST -d '{"name":"Pat","email":"nope","message":"Hi"}' "$C")" 'valid email'
check "contact needs text"  "$(curl -s -X POST -d '{"name":"Pat","email":"pat@x.com","message":" "}' "$C")" 'what you need'
check "contact bot field"   "$(curl -s -X POST -d '{"name":"Bot","email":"b@x.com","message":"x","website":"spam"}' "$C")" '{"ok":true}'
check "contact stored once" "$(npx wrangler d1 execute projects-map --local --persist-to "$T" --command 'SELECT count(*) AS n FROM contact_requests' --json)" '"n": 1'
MSG="localhost:$PORT/messages?company=texdirt&map=us"
check "editor can't read messages" "$(curl -s -H "$ED" "$MSG")" 'not an admin'
check "admin reads messages"       "$(curl -s -H "$AD" "$MSG")" '"name":"Pat"'
check "other company's admin can't read messages" "$(curl -s -H "Authorization: Bearer $(pass ad2@x.com)" "localhost:$PORT/messages?company=other&map=us")" 'not an admin'
# Messages: handled / reopen / delete
check "message handled"      "$(curl -s -H "$AD" -X POST -d '{"id":1,"handled":true}' "$MSG")" '"name":"Pat"'
check "handled has a time"   "$(curl -s -H "$AD" "$MSG")" '"handled_at":"20'
check "message reopened"     "$(curl -s -H "$AD" -X POST -d '{"id":1,"handled":false}' "$MSG")" '"handled_at":null'
check "editor can't handle"  "$(curl -s -H "$ED" -X POST -d '{"id":1,"handled":true}' "$MSG")" 'not an admin'
check "handled: bad body"    "$(curl -s -H "$AD" -X POST -d '{"id":"x","handled":true}' "$MSG")" 'bad request'
check "message deleted"      "$(curl -s -H "$AD" -X DELETE -d '{"id":1}' "$MSG")" '"messages":[]'
# Positions: projects with no map position
PO="localhost:$PORT/positions?company=texdirt&map=us"
check "positions: editor refused" "$(curl -s -H "$ED" "$PO")" 'not an admin'
check "positions: waiting"    "$(curl -s -H "$AD" "$PO")" '"name":"Giga <b>Plant</b>","address":"1 Main St","state":"waiting"'
check "positions: no address" "$(curl -s -H "$AD" "$PO")" '"state":"no_address"'
check "positions: not other map" "$(curl -s -H "$AD" "$PO" | grep -c 'Texas only')" '0'
npx wrangler d1 execute projects-map --local --persist-to "$T" --command "UPDATE projects SET geocode_failed = address WHERE name LIKE 'Giga%'" >/dev/null
check "positions: failed"     "$(curl -s -H "$AD" "$PO")" '"state":"failed"'
check "positions: counts"     "$(curl -s -H "$AD" "$PO")" '"failed":1'
check "retry one"             "$(curl -s -H "$AD" -X POST -d '{"retry":99999}' "$PO")" '"failed":1'
check "retry all failed"      "$(curl -s -H "$AD" -X POST -d '{"retry":"failed"}' "$PO")" '"failed":0'
check "retry: bad body"       "$(curl -s -H "$AD" -X POST -d '{"retry":"all"}' "$PO")" 'bad request'
# Last seen
check "last seen shown"       "$(curl -s -H "$AD" "$M")" '"last_seen":"20'
check "never seen is null"    "$(curl -s -H "$AD" -X POST -d "$(member brandnew@x.com viewer)" "$M")" '"email":"brandnew@x.com","role":"viewer","alerts":true,"maps":["us","texas"],"last_seen":null'
# Stars: each person's own, any role
ST="localhost:$PORT/stars?company=texdirt&map=us"
star() { printf '{"ids":%s,"on":%s}' "$1" "$2"; }
check "viewer can star"        "$(curl -s -H "$VI" -X POST -d "$(star '[2]' true)" "$ST")" '{"ok":true}'
check "star comes back"        "$(curl -s -H "$VI" "$U")" '"stars":[2]'
check "not someone else's"     "$(curl -s -H "$ED" "$U")" '"stars":[]'
curl -s -H "$VI" -X POST -d "$(star '[1,2,99999]' true)" "$ST" >/dev/null
check "other map's id ignored" "$(curl -s -H "$VI" "$U")" '"stars":[2]'
check "twice is fine"          "$(curl -s -H "$VI" -X POST -d "$(star '[2]' true)" "$ST")" '{"ok":true}'
check "unstar"                 "$(curl -s -H "$VI" -X POST -d "$(star '[2]' false)" "$ST" >/dev/null; curl -s -H "$VI" "$U")" '"stars":[]'
check "stars: bad body"        "$(curl -s -H "$VI" -X POST -d "$(star '["2"]' true)" "$ST")" 'bad request'
check "stars: no sign-in"      "$(curl -s -X POST -d "$(star '[2]' true)" "$ST")" '"error":"signin"'
check "stars: not a member"    "$(curl -s -H "Authorization: Bearer $(pass no@x.com)" -X POST -d "$(star '[2]' true)" "$ST")" '"not allowed"'
# Contact form: reply-link characters and limits
send() { curl -s -H "CF-Connecting-IP: $1" -X POST -d "$(printf '{"name":"Pat","email":"%s","message":"Hi"}' "${2:-pat@x.com}")" "$C"; }
stored() { npx wrangler d1 execute projects-map --local --persist-to "$T" --command "$1" --json; }
check "contact: no hidden copy" "$(send 10.0.0.1 'pat@x.com?bcc=e%40evil.com')" 'valid email'
for i in 1 2 3 4 5; do send 10.0.0.1 >/dev/null; done
check "contact: sixth from one address" "$(send 10.0.0.1)" 'Too many'
check "contact: others still get in"    "$(send 10.0.0.2)" '{"ok":true}'
check "contact: address is hashed"      "$(stored "SELECT count(*) AS n FROM contact_requests WHERE sender LIKE '%10.0.0%' OR sender IS NULL")" '"n": 0'
stored 'DELETE FROM contact_requests' >/dev/null
SENDS=""; for i in $(seq 1 45); do send "10.1.0.$i" >/dev/null & SENDS="$SENDS $!"; done; wait $SENDS
check "contact: 30 an hour at once"     "$(stored 'SELECT count(*) AS n FROM contact_requests')" '"n": 30'
exit $fail
