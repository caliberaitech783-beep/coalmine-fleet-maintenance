# Dashboard "request loading timed out", 17 December 2026

## Symptom

After the 15 December fix (fleet and LMV snapshots), the Vehicles & Equipments panel still
showed "Fleet data is unavailable — Dashboard request loading timed out. Please retry." The
LMV row loaded, and `/api/health` showed both fleet snapshots current (about 1 s old, 0 failures).

## Cause

The panel needs two feeds: the fleet snapshot and the Dashboard request list
(`/api/requests?scope=dashboard`). The second one still had the three problems the fleet
panels had before 15 December:

1. It was rebuilt inside the poll whenever the request-feed revision moved, which every save does.
2. It was every request that is not archived, all history (21,061 rows and 44.7 MB of JSON on
   13 Nov), serialised and compressed again for each role and site variant (19 variants and
   191 MB of the 192 MB response budget on 17 Dec).
3. The browser waited 60 s, then showed a red box and did not retry by itself.

Samples on 17 Dec 10:53 IST: main pool 0 idle / 22-106 waiting; `/api/app-version`, which reads
no database, took 0.6-13.5 s, so the one Node worker was busy.

## The change

- `dashboard-request-feed.mjs`: the list is split into a **live** part (every open or idle
  request, plus anything with activity in the last 40 India days) and a **history** part (closed
  requests older than that). The history cut-off is 2 days later, so the parts overlap and a
  request crossing midnight is never missing. A PGlite test checks that every row that is not
  archived lands in at least one part.
- Both parts are background snapshots (`live-snapshot.mjs`) on one lane of the dashboard pool.
  The live part is checked every 5 s and saves bring the check forward; history is checked every
  15 min and is not rebuilt by every save. A poll does no request-list read, revision read or
  rebuild: it answers from memory, with a 304 when nothing changed.
- Browser (`src/dashboard-request-data.mjs`): the live part alone makes the Dashboard ready;
  history is fetched in the background and merged (the live copy of a request wins). A failed
  live load retries by itself after 3, 6, 12, then every 24 s, and the panel says "Still loading
  fleet data… Retrying automatically" instead of the red box.
- `src/dashboard-saved-copy.mjs`: the last live list is kept in IndexedDB per login (at most once
  a minute), shown at once on the next open while the server confirms it (usually a 304), ignored
  after 24 h, deleted on any 401/403 and for every login on sign-out.
- `/api/health` reports `dashboardRequestSnapshots.live` and `.history`.

## Still open

The main pool queue (10 connections, 0 idle) slows every screen. The App Service
`slow_database_query` events name the statements that hold it; reading them needs an Azure
sign-in. The notification read every user makes about every 25 s is the first suspect.
