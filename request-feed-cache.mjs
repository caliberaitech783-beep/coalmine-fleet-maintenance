// Every signed-in workspace polls the request feed every few seconds, and each
// poll used to read the whole maintenance_requests table and its daily remarks
// again. This holds one reader's result for a very short window so the polls
// that land in that window share it. Business writes clear the window immediately,
// so a user never sees their own change missing from the next refresh.

// Only a write that can change what the feed returns closes the window: maintenance requests
// (with their remarks, first-trip acceptances, corrections and archives), master data (users,
// privileges, equipment, vehicle transfers, Oracle synchronisation), the C-Dir employee records,
// password and language changes to a user's record, and the purges and restores that rewrite
// those tables. Every other write (sign-in, heartbeat, activity, notifications, CRM tickets,
// Telegram, remote assistance, announcements, settings, exports) leaves the window open. A
// Telegram link is also noted on the user's record, but no held record reads those fields.
//
// Until 10 Nov 2026 every write except three closed the window. The Pulse-II bridge reads the
// feed and the fleet through a POST (/api/integrations/mis/pulse), so each of its reads during
// a scanning burst emptied the very caches meant to answer it; the bridge's own verification
// write closes the windows where it is wired in server.mjs. The database also keeps a revision
// per feed (data_revisions, bumped by triggers on these tables) that the request feed checks on
// every poll, so a change from any path is never served stale beyond that poll.
const FEED_WRITE_ROUTES = [
  '/api/requests', '/api/request-corrections', '/api/request-archives',
  '/api/masters', '/api/vehicle-transfers', '/api/oracle',
  '/api/cdir', '/api/change-initial-password', '/api/password-reset', '/api/preferred-language',
  '/api/data-housekeeping', '/api/deletion-approvals', '/api/backups/import', '/api/selective-media',
];

export function requestFeedWriteInvalidates({method, path} = {}) {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  const route = String(path || '');
  return FEED_WRITE_ROUTES.some((prefix) => route === prefix || route.startsWith(`${prefix}/`));
}

// A feed named here keys its cache entry on the database revisions of every table it reads
// (data_revisions, bumped by AFTER STATEMENT triggers on maintenance_requests, its daily
// remarks, the first-trip acceptances and master_records, TRUNCATE included). Such an entry
// invalidates itself: a write bumps the revision inside its own transaction, so the next poll
// reads the new revision, misses this key and rebuilds. A feed belongs here only once its key
// carries a revision for every table it reads.
// The Dashboard fleet and LMV snapshots left this cache on 15 Dec 2026 (live-snapshot.mjs).
export const REVISION_KEYED_FEEDS = new Set(['workflow', 'dashboard', 'info-pulse']);

export function createFeedCache({ttlMs = 30_000, now = Date.now} = {}) {
  const entries = new Map();
  const inFlight = new Map();
  const nextReads = new Map();
  let coalesced = 0;
  let hits = 0;
  let reads = 0;

  function clear() {
    // Invalidated rows cannot be reused; let their running query finish before
    // starting the next generation so write bursts cannot exhaust the pool.
    entries.clear();
  }

  // The per-write invalidation. clear() empties everything and stays the blunt instrument for
  // restores and bulk rewrites; this drops only what a revision would not already invalidate.
  // Until 7 Dec 2026 the write path used clear(), so a scanning burst (hundreds of saves an hour
  // per site) rebuilt all four feeds continuously and the full fleet reads behind them exhausted
  // the three-connection dashboard pool until polls timed out. An entry is kept only when it is
  // both a declared revision-keyed feed and was actually stored under a revision.
  function clearUnversioned() {
    for (const [feed, entry] of entries) if (!REVISION_KEYED_FEEDS.has(feed) || !entry.revision) entries.delete(feed);
  }

  function read(load, revision = '', feed = 'workflow') {
    const time = now();
    const entry = entries.get(feed);
    if (entry && entry.revision === revision && (entry.pending || entry.expiresAt > time)) {
      hits += 1;
      return entry.promise;
    }
    // Writes can invalidate a window while its expensive full-feed read is
    // still running. Wait for it before rebuilding; never serve that cleared
    // result as the new revision, or launch another scan for every write.
    const running = inFlight.get(feed);
    if (running) return running.catch(() => {}).then(() => read(load, revision, feed));
    reads += 1;
    const promise = Promise.resolve().then(load);
    const candidate = {expiresAt: time + ttlMs, promise, revision, pending: true};
    entries.set(feed, candidate);
    inFlight.set(feed, promise);
    // A failed read must not be served to the next caller, and its rejection is
    // reported to whoever asked for it, never as an unhandled rejection here.
    promise.then(() => {
      if (inFlight.get(feed) === promise) inFlight.delete(feed);
      candidate.pending = false;
      candidate.expiresAt = now() + ttlMs;
    }, () => {
      if (inFlight.get(feed) === promise) inFlight.delete(feed);
      if (entries.get(feed) === candidate) entries.delete(feed);
    });
    return promise;
  }

  // Only for identical, unfiltered SELECTs of current data. A revision is an
  // invalidation key, not a historical query. When several saves arrive during
  // one scan, one scan started after those saves satisfies all waiting readers.
  // Return the chosen revision too, so each caller can tag its own response.
  // Other caches may encode different queries in their keys and keep using read().
  function readLatest(load, revision, feed) {
    const running = inFlight.get(feed);
    if (!running || entries.get(feed)?.revision === revision) {
      return read(load, revision, feed).then(value => ({value, revision}));
    }
    let next = nextReads.get(feed);
    if (next) {
      coalesced += 1;
      next.load = load;
      next.revision = revision;
    } else {
      next = {load, revision};
      const start = () => {
        nextReads.delete(feed);
        return readLatest(next.load, next.revision, feed);
      };
      next.promise = running.then(start, start);
      nextReads.set(feed, next);
    }
    return next.promise;
  }

  return {
    read, readLatest,
    clear,
    clearUnversioned,
    get stats() {
      return {hits, reads, cached: entries.size > 0, coalesced, queued: nextReads.size};
    },
  };
}
