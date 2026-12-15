// A server-held snapshot that one background reader keeps current, so the endpoints that serve
// it never wait on the database queue.
//
// Until 15 Dec 2026 the Dashboard fleet and LMV panels rebuilt their snapshots inside the
// request that asked for them, on a three-connection pool that every user's request-list poll
// also used. A breakdown save changed the request-feed revision, so during a shift almost every
// poll rebuilt, and with the main pool at 0 idle / 45-88 waiting and the dashboard pool at 13
// waiting, those requests outlived the browser's 15-second limit ("Live fleet loading timed
// out", "LMV loading timed out"). Each earlier fix made one query faster; the next busy shift
// found the next slow one. Here the panel's latency no longer depends on the queue at all:
//   * A request is answered from memory whenever a snapshot exists (stale by a few seconds at
//     most while the database is healthy); only the very first request after start waits.
//   * One reader per snapshot checks the version every refreshMs and rebuilds only when it moved.
//     Fifty open Dashboards cost the database what one does.
//   * Writes call invalidate() so the next check runs within a second, not at the next poll.
//   * All snapshots share one serial lane, so background builds hold at most one connection.
//   * Nobody watching for idleStopMs stops the reader; the next request starts it again.
//   * A failed check keeps the previous snapshot and is retried; a snapshot whose last
//     successful check is older than maxAgeMs is no longer served without a fresh check.

export function createSerialLane() {
  let tail = Promise.resolve();
  return function runExclusive(task) {
    const run = tail.then(task, task);
    tail = run.then(() => {}, () => {});
    return run;
  };
}

export function createLiveSnapshot({
  name = 'snapshot',
  readVersion,
  build,
  lane = createSerialLane(),
  refreshMs = 5_000,
  invalidateDelayMs = 500,
  minRebuildGapMs = 2_000,
  maxAgeMs = 180_000,
  idleStopMs = 300_000,
  now = Date.now,
  setTimer = (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer; },
  clearTimer = (timer) => clearTimeout(timer),
  log = (event) => console.warn(JSON.stringify(event)),
} = {}) {
  if (typeof readVersion !== 'function' || typeof build !== 'function') throw new TypeError('readVersion and build are required');
  let current = null; // {value, version, key, builtAt, checkedAt}
  let inFlight = null;
  let timer = null;
  let timerDue = Infinity;
  let lastDemandAt = -Infinity;
  let lastBuildAt = -Infinity;
  let checks = 0, builds = 0, failures = 0, served = 0, waited = 0;

  const versionKey = (version) => (typeof version === 'string' ? version : JSON.stringify(version));

  function refresh() {
    if (inFlight) return inFlight;
    inFlight = lane(async () => {
      checks += 1;
      const version = await readVersion();
      const key = versionKey(version);
      if (current && current.key === key) {
        current = {...current, checkedAt: now()};
        return current;
      }
      const value = await build(version, current);
      builds += 1;
      lastBuildAt = now();
      current = {value, version, key, builtAt: lastBuildAt, checkedAt: lastBuildAt};
      return current;
    }).then((result) => {
      inFlight = null;
      return result;
    }, (error) => {
      inFlight = null;
      failures += 1;
      log({event: 'live_snapshot_refresh_failed', snapshot: name, error: String(error?.message || error).slice(0, 200), servingPrevious: !!current});
      throw error;
    });
    return inFlight;
  }

  function schedule(delayMs) {
    if (now() - lastDemandAt >= idleStopMs) return; // nobody is watching
    const due = now() + Math.max(0, delayMs);
    if (timer && timerDue <= due) return;
    if (timer) clearTimer(timer);
    timerDue = due;
    timer = setTimer(tick, Math.max(0, delayMs));
  }

  function tick() {
    timer = null;
    timerDue = Infinity;
    if (now() - lastDemandAt >= idleStopMs) return;
    refresh().catch(() => {}).finally(() => schedule(refreshMs));
  }

  async function read() {
    lastDemandAt = now();
    if (current && now() - current.checkedAt < maxAgeMs) {
      served += 1;
      if (!timer && !inFlight) schedule(refreshMs);
      return current;
    }
    waited += 1;
    try {
      return await refresh();
    } finally {
      schedule(refreshMs);
    }
  }

  function invalidate() {
    // A scanning burst saves many times a second; coalesce them and keep rebuilds apart.
    schedule(Math.max(invalidateDelayMs, lastBuildAt + minRebuildGapMs - now()));
  }

  function stop() {
    if (timer) clearTimer(timer);
    timer = null;
    timerDue = Infinity;
    lastDemandAt = -Infinity;
  }

  return {
    read,
    refresh,
    invalidate,
    stop,
    get stats() {
      return {checks, builds, failures, served, waited, ageMs: current ? now() - current.builtAt : null, active: now() - lastDemandAt < idleStopMs};
    },
  };
}
