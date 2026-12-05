# kris-map

A live map of construction projects. Each time the page opens it asks the sheet's Apps Script web app for the **Master** tab, so edits to the sheet show up on the next refresh. The sheets themselves stay private: the web app runs as the sheet owner and returns only the columns the map needs.

**Map:** https://texdirt.com/ (`index.html`; the sign-in page is just the Google button). **Landing page:** https://texdirt.com/home (`home.html`, reached from the gear menu, and it sends visitors who aren't signed in back to the map). `/map` redirects to `/` (formerly https://den-perez.github.io/kris-map/, which now redirects here)

**Publishing a change to the website:** texdirt.com is the `texdirt` Worker on Kris's Cloudflare account, which serves the files in this folder. It deploys itself: Cloudflare watches `main` (Worker **texdirt → Settings → Builds**) and runs `npx wrangler deploy` from the repo's top folder about a minute after each merge. Each build shows under the Worker's **Deployments**. The settings are in `wrangler.toml`. Only the files listed in `.assetsignore` go up, so add any new page or image there. To deploy by hand instead, run `CLOUDFLARE_ACCOUNT_ID=03100d746ee571e508eb0d08bb00db4b npx wrangler deploy` from the top folder of an up-to-date `main`.

**Publishing a change to the projects API** (`api.texdirt.com`) is still by hand, from `api/`: `npx wrangler deploy --env test` for the test copy (`test-api.texdirt.com`) first, then `npx wrangler deploy` for the live one. See `api/wrangler.toml`.

**$1B alerts:** when a project of $1 billion or more is added, or an edit raises one to that, everyone who can open its map (admins and the people ticked for it) gets an email, once per project. That includes projects put straight into the database (a SQL import, the D1 console) rather than added on the map: the API's every-minute job (`alertMissed` in `api/index.js`) emails about any project added in the last 48 hours that's at or over the amount and hasn't been emailed about, within a minute or two. A send that fails isn't retried this way. Each person can turn it off from the **Email alerts** line in the gear menu or the link in the email, and back on from the gear menu; an admin can also switch it per person in the **Manage Access** tab (the **Emails** line under each person). Sent with Cloudflare Email Service from `alerts@texdirt.com` (`alertBig` in `api/index.js`): needs the Workers Paid plan and texdirt.com onboarded under **Compute → Email Service → Email Sending**. The test API has no email binding and sends nothing. Before deploying the live API, run the three statements at the bottom of `api/schema.sql` on the live database once.

**Alerts tab:** an admin sets the amount that triggers the emails (default $1 billion; shown in $ millions), can pause all of them, can **Send me a test email** to check delivery, and sees the latest 50 emails sent with whether each went through (and the error if not). Changing the amount never emails about projects already on the map, and a project that has already been emailed about isn't emailed again, even if the amount is lowered or raised. Before deploying the live API, run the three statements added to the bottom of `api/schema.sql` on 2026-12-04 for this tab (two columns on `companies`, the `alert_log` table).

**Messages, Positions and Last seen (Admin):** in **Messages** each contact-form message has **Mark handled** (or **Reopen**) and **Delete**; handled ones are hidden unless **Show handled messages** is ticked. **Positions** lists the projects on the current map that have no map position: waiting to be looked up, couldn't be placed (with **Try again**, or **Try the ones it couldn't place again**), or with no address. **Manage Access** shows when each person last used the map (updated at most once an hour). Before deploying the live API, run the two statements added to `api/schema.sql` for these (`users.last_seen`, `contact_requests.handled_at`).

**History:** the Admin page's **History** tab lists every add, change, delete and restore on the current map (who, when, and what changed), newest first, 50 at a time. A project whose latest change is a delete has a **Restore** button. Moves to a map position made by the automatic placing show as "automatic map position". It comes from the `project_changes` table, via `GET /changes` and `POST /changes` in `api/index.js`.

**Who can open which map:** an admin always opens every map. Viewers and editors open only the maps ticked for them in the Admin page (the `map_access` table); each person needs at least one. Someone ticked for one map who opens another is sent to the one they have. When this was added, run the `INSERT INTO map_access …` backfill at the bottom of `api/schema.sql` once on each database, so existing people keep both maps.

## Using the map

The panel on the left (the **List** button on phones) has:

- **Sheet dropdown** to switch between sheets.
- **Search box.** It matches name, address, category, contractor, status, zone, value and notes. Several words must all match: `hospital round rock`. For a state, search its abbreviation (`TX`), since addresses don't spell it out. From the second letter, a box under it shows what matches, grouped: **Projects** (by name; pick one to open it), **Companies** (general contractors), **Locations** (towns from the addresses, zones, and matching street addresses), **Categories** and **Status**, each with how many projects it has, and last **Go to “…” on the map** to look the text up as a place. Pick a company, location, category or status to search for it. Arrow keys and Enter work too; Escape closes the box. Only tiers that are ticked are suggested.
- **Clear filters** appears under the dropdowns whenever a search or dropdown is narrowing the list; it resets those (the tier boxes stay as they are).
- **Status, Category and Zone dropdowns** to show only one value of each (e.g. Active hospitals). A dropdown turns blue while it's narrowing the list. A dropdown only appears when the sheet has at least two different values in that column.
- **Start dropdown**: projects starting within the next 3, 6 or 12 months (counting this month), or already started. Rows with no readable `Start Date` are left out while it's set.
- **New or updated**: each time the map loads, it compares the sheet with the copy this device saved last time. Projects that appeared get a **New** tag and ones whose details changed get **Updated**, in the list and as a yellow dot on the pin, for 30 days. The **Show** dropdown's **New or updated (N)** choice shows only those. It appears once something has changed; the first visit on a device has nothing to compare with. Each device keeps its own marks, and a renamed project counts as new.
- **Tier checkboxes** to show or hide each layer, with how many projects match the search in each. Every tier starts ticked, so the map opens with all the pins. A shared link (or a reload, since the address bar keeps the ticked tiers) shows just the tiers in it. **Select all** and **Deselect all** above the boxes tick or clear every tier at once (both show while only some are ticked). Each time you check or uncheck one, or change the search, the map zooms to fit the pins shown.
- **Sort** dropdown for the list: tier then value (default), name, start date, or nearest to me (asks for your location and shows miles).
- **Stars**: **☆ Star** in a project's details, or the ☆ on the right of its list row, marks it (tap ★ again to unstar). **Show → Starred (N)** lists only starred projects; unstarring one there keeps it in the list (so it can be re-starred) until you change the view. Stars stay on that device, per sheet, until you unstar them; signing out keeps them.
- **Edit and Delete** (sheet editors only): people who are editors of the Google Sheet (not just viewers) and on its Access tab see **Edit** and **Delete** in a project's details. **Edit** turns the details into a form (Cancel or Esc goes back; a tap on the map won't close it mid-edit); **Save** writes the changed cells to the Master tab, and a new address gets new coordinates right away. **Delete** asks first, then moves the row to a **Deleted** tab in the sheet (with who deleted it and when), so it can be pasted back. The web app checks the person is an editor on every save, whatever the page shows. Rows filled by formulas, and two rows with the same name and address, have to be changed in the sheet. Changes made this way show in the sheet's version history as the script owner's.
- **Admin**: in the gear menu (bottom right of the map), before Theme and Sign out. Who sees it is set at the top of the Admin page: **Every editor of the sheet** (the default), or **Only people ticked Admin below**, which adds an **Admin** box beside each person (stored as the word `admin` in column B of the Access tab, so it can be set in the sheet too; other notes in column B don't count). Any sheet editor can type `admin` there, so when using the ticked list, protect the Access tab so only the owner can edit it (in the sheet: **Data → Protect sheets and ranges**); the Admin page still works, since the script runs as the owner. The sheet's owner always counts as an admin, and whoever switches to the ticked list is ticked automatically so they keep access. It opens a full-screen page for the current sheet. On the left: everyone on the sheet's Access tab, with an **Add** box (tick **Can edit the sheet and projects** to make them a sheet editor too), an **Editor** box per person to switch that on or off, and **Remove**, which takes them off the Access tab and, if they're an editor, off the sheet's editors. You can't remove yourself or the owner. **Fill coordinates** under **Map positions** does the same as **Map → Fill coordinates** in the sheet and shows how many it filled; map edits wait while it runs (up to 5 minutes). On the right: the Google Sheet itself, with full editing. Google shows it only to someone signed in to Google in that browser as an editor; some browsers (Safari especially) block Google sign-in inside another page, so **Open it in a new tab** is under it. The web app checks the person is on Access and an admin on every request. Any admin can grant edit rights here, even if the owner turned off "Editors can change permissions" in the sheet's Share settings. Changes reach the map within about a minute. The Worker has to be the current `worker/index.js` for the Admin link to show (paste and deploy it once).
- **In view only** (beside Hide/Show filters): tick it and the list (and the count and total) shows only projects in the part of the map on screen, updating as you pan and zoom. The pins still show every match.
- **Go to a place**: when a search matches no projects, a **Go to "…" on the map** link looks the text up as a town or address (using OpenStreetMap's place search, only when clicked), clears the search and moves the map there so the projects around it show.
- **Count line**: how many projects match and their total `Project Value` (e.g. "38 of 300 projects · $4.2B"). Rows without a value count as $0.
- **Project list**, sorted by the Sort dropdown. Click a project to highlight it, zoom to it, open its details and make its pin bounce. Hovering over a project (on a computer) makes its pin grow on the map, or the numbered bubble it's in if it's grouped. Only the first 200 are listed; search to narrow it down. The map always shows every match.

Zoomed in to street level, each pin shows its project name beside it. On phones, a **Key** in the bottom-left corner of the map shows what each pin color means (tap to open or close it). On the map, nearby pins merge into numbered bubbles (the number is how many projects are inside). Click a bubble or zoom in to split it. Pins at the same spot fan out when clicked. Clicking a pin opens its details: on a computer they cover the side panel (**← Back to the list** returns, as do Esc and clicking the map); on phones they slide up from the bottom as a short card with **Directions** and **Star**, and a swipe up (or **Show all details**) shows every field. Swipe down or tap the map to close. The details have a **Directions** button that opens Google Maps and a **Copy address** button, and phone numbers in the details can be tapped to call. The Texas button above the zoom buttons zooms out to the whole state. The target button under the zoom buttons centers the map on where you are (the browser asks for permission the first time); the background button under it switches to aerial photos with road and place labels, and back (its icon is a satellite on the street map and a folded map on satellite); each device remembers the choice. The Texas, zoom, target and background buttons are one bar. The grouping button between the share button and the gear (bottom right; the three are one bar) turns this off so every pin shows on its own (pins at the very same spot still share a bubble); tap it again to group them. Each device remembers the choice.

**How fresh the data is:** the gear menu (bottom right of the map) says "Data as of N min ago", which is when the web app last read the sheet (it keeps a copy for up to 10 minutes).

**Fast reopening:** each device keeps the last copy of each sheet's map data it loaded (typically well under 1 MB). While you're signed in, the map shows that copy at once and swaps in the sheet's latest a few seconds later if anything changed, without moving the map or losing your filters. Without a connection it keeps showing the saved copy and says so. **Sign out** deletes the saved copies, and so does losing access (the page reloads to the sign-in screen).

**Offline:** after one visit with a connection, the map opens with no signal too: the page, the map code, the map tiles you've already looked at (up to about 1,000, roughly 30 MB) and the last saved data. New data and signing in still need a connection. When you're online, the newest version of the page always loads; `sw.js` handles this.

**Add to Home Screen:** on a phone, use the browser's Share menu → **Add to Home Screen** (iPhone) or **Install app** (Android). The map then opens full-screen from its own icon. The first time, sign in again inside the app.

**Sharing a view:** the address bar keeps the current search, dropdowns and ticked tiers, so the link opens the same view for someone else. The share button (bottom right, above the grouping button) opens the phone's share sheet, or copies the link on a computer. They still have to sign in with a Google account that's on the sheet's Access tab. Switching sheets with the dropdown starts that sheet's view fresh.

## Sheets

Each sheet has its own link:

- Texas: https://texdirt.com/ (the default, and for now the only one)
- US: hidden since 2026-12-05. Its projects, history and stars are still in the database, under its own map. With only
  one map the sheet dropdown doesn't show, and an old `?sheet=us` link opens Texas. To bring it back: in the database run
  `UPDATE maps SET hidden_at = NULL WHERE key = 'us'`, and uncomment the `us` line in `SHEETS` in `index.html`. A map with
  `hidden_at` set is left out of the dropdown, Manage Access and the $1B emails, and the API won't open it.

The sheet needs an `Address` column. A name column can be `Name` or `Project Name`; a tier column can be `Tier / Priority` or `Tier`. An Address written as `lat, lng` (e.g. `31.80693, -106.6574`) is used as the pin location directly.

## Setting up a sheet

1. Open the sheet → **Extensions → Apps Script**. Delete what's there, paste in `apps-script.gs`, save.
2. **Deploy → New deployment.** Click the gear next to "Select type" → **Web app**. Set **Execute as: Me** and **Who has access: Anyone**. Click **Deploy**, approve the permissions prompt, and copy the **Web app URL** (ends in `/exec`).
3. Put that URL in the `SHEETS` list near the top of the script in `index.html` (add a new line for a new sheet).
4. Reload the sheet. A **Map** menu appears. Run **Map → Fill coordinates**; if it says rows are left, run it again. Optional: **Map → Auto-fill every hour** so new rows get coordinates on their own.
5. Turn off link sharing on the sheet (**Share → General access → Restricted**). The map keeps working through the web app.
6. Add a tab named **Access** and list the Google email of each person allowed to see the map in column A, one per row (a header like `Email` in A1 is fine). Until this tab exists nobody gets any data. To remove someone, delete their row; they lose access on their next visit.

Rows whose address can't be found get `not found` in `Lat`. Fix the address, clear that cell, and run Fill coordinates again.

**Changing the script later:** saving isn't enough for the web app. Use **Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy**. That keeps the same URL.

**Caching:** the web app keeps a copy of the data for 10 minutes so most map loads skip reading the sheet. Typing in the Master tab, Fill coordinates and Import coordinates clear that copy, so those changes show on the next refresh. Changes that don't come from typing (another sheet's `IMPORTRANGE`, a formula recalculating, edits through other tools) can take up to 10 minutes to appear.

### Fast loading (Cloudflare Worker)

The sheet's web app takes 5–20 seconds to answer, so the map can read from a small Cloudflare Worker (`worker/index.js`) instead, which answers in well under a second. Each sheet's script pushes the Worker a copy of the map's columns, the Access tab and the sheet's editors. The Worker checks sign-ins and passes exactly as the web app does. Edits and deletes from the map still go to the web app, which pushes the new rows at once. Typed sheet edits reach the map in about 1–2 minutes (a check every minute, plus up to a minute for Cloudflare to drop its old copy), and changes nothing sees (sharing, other tools) within an hour. Removing someone from the Access tab takes about as long. After 400 pushes in a day a sheet slows to one every 5 minutes, so both sheets stay under the free 1,000 writes a day. Free plan limits (100,000 reads and 1,000 writes a day) are well above what the map uses.

Setup, once:

1. Make a long random secret (e.g. two UUIDs run together). It becomes `PASS_SECRET` everywhere. Changing it signs everyone out once; one-tap sign-in brings them back.
2. https://dash.cloudflare.com → **Storage & Databases → KV → Create** a namespace (e.g. `kris-map-data`).
3. **Workers & Pages → Create → Worker** (e.g. `kris-map-data`) → **Edit code**: paste `worker/index.js` → **Deploy**.
4. In the Worker's **Settings → Bindings**, add the KV namespace with the name `DATA`. Under **Settings → Variables and Secrets**, add a **Secret** `PASS_SECRET` with the value from step 1. Note the Worker's URL (`https://kris-map-data.<account>.workers.dev`).
5. In **each** sheet's Apps Script → **Project Settings → Script properties**: set `PASS_SECRET` to the same value, `WORKER_URL` to the Worker's URL, and `SHEET_KEY` to that sheet's key from `SHEETS` in `index.html` (`texas` or `us`). Paste the latest `apps-script.gs` and redeploy (new version).
6. In each sheet: reload, then **Map → Connect to the fast map** and allow the permissions it asks for. It pushes the first copy and checks for changes every minute after that. Run it again after pasting a newer `apps-script.gs`, so the check runs on the current timing.
7. Put the Worker's URL in `WORKER` near the top of `index.html` and push. Until then the map keeps reading from the web apps.

## What the map can see

Only the columns in `PUBLIC_COLUMNS` at the top of `apps-script.gs` leave the sheet: names, address, category, tier, status, zone, dates, contractor, value, notes, icon and coordinates. Other columns and other tabs stay private. To hide a column (for example `Notes`), remove it from that list and redeploy as above.

The map page and web app URL are public, but the web app hands out data only to visitors signed in with Google whose email is on that sheet's **Access** tab. Each sheet has its own list. Viewers never get access to the sheet itself. After signing in with Google, the sheet's script gives that device a 7-day pass, renewed each day they use the map, so regular viewers rarely see the sign-in screen. The Access tab is still checked on every visit, so removing someone takes effect on their next load. **Sign out** at the bottom of the panel deletes the pass. To cancel everyone's pass at once, make a new secret and set it as `PASS_SECRET` in the Worker (**Settings → Variables and Secrets**) and in **both** sheets' Apps Script (**Project Settings → Script properties**), then run **Map → Connect to the fast map** in each sheet. Change all three: the Worker checks passes with its own copy, and a sheet whose secret doesn't match the Worker's can't send it updates, so the map would quietly stop changing. Don't just delete `PASS_SECRET` from a sheet: it would make itself a new one that doesn't match.

**Who can edit or delete:** only people who are on the Access tab *and* the spreadsheet's owner or an editor. Viewers and commenters on the sheet can see the map but not change it. The sheet's script decides this on every edit and delete (`applyChange` in `apps-script.gs`), asking Google Drive for the current editors each time, so:

- Removing someone as an editor stops their edits at once, even with the map open. Their **Edit** and **Delete** buttons can linger for a few minutes (that list is cached for page loads), but anything they try is refused.
- Showing the buttons by hand, or sending requests some other way, doesn't help: the script checks the signed pass or Google sign-in, which can't be forged, and refuses anyone who isn't an editor.
- People who can edit only through a Google Group or company-wide link sharing may not appear on Google's editor list, so the map treats them as viewers. Share the sheet with them by name if they need to edit from the map.
- This holds only if the deployed script is the current `apps-script.gs`. After changing it, redeploy (**Deploy → Manage deployments → New version**); **Connect to the fast map** doesn't redeploy.

The sign-in page and the bottom of the panel say the map is confidential and for the sales team's internal use only, and a **Privacy** link (on the sign-in page, and in the map's credits beside Leaflet) explains what's collected: the email (checked against Access), the pass and saved copy on the device (cleared by Sign out), who deleted a project, and that data goes through Cloudflare and address lookups through OpenStreetMap. The text is `PRIVACY` in `index.html`; update it if what the map stores changes.

### Google sign-in setup (once)

The sign-in button needs an OAuth client ID from Google Cloud:

1. https://console.cloud.google.com → create a project (e.g. "Projects Map").
2. **APIs & Services → OAuth consent screen**: External, app name, your email. No scopes needed.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID** → Web application. Under **Authorized JavaScript origins** add `https://texdirt.com` (and `https://den-perez.github.io`, the old address, until everyone has moved over).
4. Put the Client ID (ends in `.apps.googleusercontent.com`) in `CLIENT_ID` in both `index.html` and `apps-script.gs`, and redeploy each sheet's script (new version).

## Pins

- Layers come from `Record Type` and `Tier / Priority`: Tier 1–4, Facility Accounts, Contractors. A row whose `Status` contains "Completed" or "Cancelled" goes to the Completed/Cancelled layer instead. Empty layers are hidden. Pin colors come from the Okabe-Ito palette so they stay distinct for color-blind viewers: Tier 1 vermillion, Tier 2 amber, Tier 3 green, Tier 4 blue, Facility Accounts pink-purple, Contractors black, Completed/Cancelled light gray. Cluster bubbles are white with a dark ring, so they don't read as a tier or as a Contractors pin. List rows also name the tier in words.
- The icon inside each pin comes from `Category` (factory for Manufacturing, school for Education, and so on).
- The map follows the device's light or dark setting; **Theme** in the gear menu (bottom right of the map) switches between Auto, Light and Dark. All colors, sizes and touch rules are in [DESIGN.md](DESIGN.md); update it when you change them.

### Choosing an icon for a row

Add a column named `Icon` to Master (anywhere). Type one of these names in it to override the category icon for that row. Leave it blank to keep the category icon; a name not on this list is ignored.

`account_balance` `apartment` `bed` `bolt` `church` `circle` `construction` `corporate_fare` `directions_bus` `dns` `engineering` `factory` `flight` `front_loader` `handyman` `home` `hotel` `local_hospital` `local_shipping` `location_city` `oil_barrel` `park` `recycling` `restaurant` `school` `science` `shopping_cart` `solar_power` `stadium` `store` `train` `warehouse` `water_drop`

Spaces and capitals are fine: `Shopping Cart` works. Preview any of them at https://fonts.google.com/icons. To add more, put the name in both the font link and the `ICONS` list in `index.html`.

## Adding a project

Add a row to Master with an Address. Run **Map → Fill coordinates** (or wait for the hourly run), then refresh the map.
