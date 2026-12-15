# Dashboard fleet and LMV timeouts, 15 December 2026

## Symptom

The Dashboard repeatedly showed "Fleet data is unavailable — Live fleet loading
timed out" and "LMV loading timed out. Retry.", with every fleet count shown as "—".

## What production showed

`/api/health` sampled every 15 seconds from 18:11 to 18:16 IST:

| Main pool (10) | Dashboard pool (3) | Health response |
|---|---|---|
| 0 idle, 22–88 waiting (most samples) | up to 13 waiting | 0.8–17.9 s |

The browser abandoned fleet and LMV requests after 15 seconds, so any poll made
while the queues were that long failed.

## Why the earlier fixes did not hold

Since November, several fixes each made one slow query faster (7 Dec, 28 Nov,
17 Nov, 10 Nov). Three things in the design were never changed, so the next
busy shift always found the next slow spot:

1. The fleet panels rebuilt their snapshot **inside the request**, on the same
   three connections that serve every user's request-list poll, plus a session
   and Telegram-membership lookup per request.
2. Every breakdown save moved the `request-feed` revision, so during a shift
   almost every poll rebuilt the snapshot, re-reading the Equipment, Shift and
   LMV masters that had not changed.
3. The browser gave up (15 s) before the server did (10 s connection wait plus
   15 s statement limit), then showed an error box and waited for the next poll.

## The change (commit 5e3382d0)

- `live-snapshot.mjs`: one background reader per snapshot checks the revisions
  every 5 seconds and rebuilds only when they moved; requests are answered from
  memory. Saves bring the next check forward (coalesced, at least 2 s apart).
  Both snapshots build on one serial lane. A failed check keeps serving the last
  snapshot for up to 3 minutes; with no viewer for 5 minutes the reader stops.
- Masters are re-read only when master data changes; a breakdown save costs one
  indexed read of the live cases.
- `/api/dashboard/equipment` and `/api/lmv-fleet` use their own two-connection
  pool for session, membership and authority lookups; `/api/requests` keeps the
  dashboard pool.
- ETags name the revisions of the snapshot actually served, so a short-stale
  snapshot is never pinned by a 304.
- The browser waits up to 30 s and retries by itself after 3, 6, 12, then every
  24 s, keeping the last fleet on screen.
- `/api/health` now reports `fleetPool` and `fleetSnapshots` (checks, builds,
  failures, age).

## Still open

The main pool (45–88 queued) slows every screen, not only the Dashboard. The
per-query `slow_database_query` events in the App Service logs identify which
statements hold it; reading them needs an Azure sign-in. A likely candidate is
the notification read every signed-in user makes about every 25 seconds, which
joins vehicle and employee transfer and C-Dir tables on unindexed JSON fields.
