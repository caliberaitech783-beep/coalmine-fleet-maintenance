import assert from "node:assert/strict";
import test from "node:test";
import {DASHBOARD_REQUEST_TIMEOUT_MS, createDashboardRequestLoader, mergeDashboardRequestParts, requestDateKey, requestEventDate, splitDashboardRequests} from "../src/dashboard-request-data.mjs";

const response = (body, {ok = true, status = 200, etag = ""} = {}) => ({ok, status, headers: {get: (name) => String(name).toLowerCase() === "etag" ? etag : null}, json: async () => body});
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
};

test("dashboard requests allow the large production feed one minute to finish", () => {
  assert.equal(DASHBOARD_REQUEST_TIMEOUT_MS, 60_000);
});

test("selecting a recent opening date never removes an older open or Idle request from live data", () => {
  const older = Object.freeze({ref: "OLDER", status: "Open", start: "2026-09-01 · 09:00:00"});
  const idle = Object.freeze({ref: "IDLE", status: "Idle", start: "2026-09-02 · 09:00:00", idealRequestedAt: "2026-09-09 11:00:00"});
  const recent = Object.freeze({ref: "RECENT", status: "Closed", start: "2026-09-09T10:00:00+05:30"});
  const rows = Object.freeze([older, idle, recent]);
  const sets = splitDashboardRequests(rows, "2026-09-09");
  assert.deepEqual(sets.liveRequests, rows);
  assert.deepEqual(sets.historicalRequests, [recent]);
  assert.notEqual(sets.liveRequests, rows);
  assert.equal(sets.liveRequests[0], older);
  assert.deepEqual(rows, [older, idle, recent]);
});

test("no opening selection returns all requests, while an invalid date affects only the historical set", () => {
  const rows = [{ref: "UNDATED"}];
  assert.deepEqual(splitDashboardRequests(rows), {liveRequests: rows, historicalRequests: rows});
  for (const value of ["2026-02-30", "invalid", "2026-09-09T00:00:00Z"]) {
    assert.deepEqual(splitDashboardRequests(rows, value), {liveRequests: rows, historicalRequests: []});
  }
  assert.throws(() => splitDashboardRequests({requests: rows}), /must be an array/);
});

test("request days use India boundaries for UTC and explicit-offset timestamps", () => {
  assert.equal(requestDateKey("2026-09-08T18:29:59.999Z"), "2026-09-08");
  assert.equal(requestDateKey("2026-09-08T18:30:00Z"), "2026-09-09");
  assert.equal(requestDateKey(new Date("2026-09-08T18:30:00Z")), "2026-09-09");
  assert.equal(requestDateKey("2026-09-09T01:00:00+09:00"), "2026-09-08");
  assert.equal(requestDateKey("2026-09-08T23:00:00-04:00"), "2026-09-09");
  assert.equal(requestDateKey("2026-09-09T00:00:00+0530"), "2026-09-09");
});

test("local operational strings and valid date-only values keep their stated India day", () => {
  for (const input of ["2026-09-09 · 00:00:00", "2026-09-09 Â· 00:00:00", "2026-09-09 00:00:00", "2026-09-09T00:00", "2026-09-09"]) {
    assert.equal(requestDateKey(input), "2026-09-09");
  }
  assert.equal(requestDateKey("2024-02-29"), "2024-02-29");
});

test("missing, impossible and ambiguous dates never fabricate a current date", () => {
  for (const input of [undefined, null, "", " ", "not recorded", "2026-02-29", "2026-02-31T10:00:00", "2026-09-09T24:00:00", "09/09/2026", 0, new Date(NaN)]) {
    assert.equal(requestDateKey(input), "", String(input));
  }
});

test("Idle event uses actual Idle entry day, not submission or closure day", () => {
  const row = Object.freeze({status: "Closed", start: "2026-09-08 14:00:00", idealRequestedAt: "2026-09-09 09:00:00", closedAt: "2026-09-10 09:00:00"});
  assert.equal(requestEventDate(row, "idle"), "2026-09-09");
  assert.equal(requestEventDate({...row, idealRequestedAt: "2026-09-08T18:31:00Z"}, "idle"), "2026-09-09");
  assert.equal(requestEventDate({...row, idealRequestedAt: ""}, "idle"), "");
  assert.equal(requestEventDate({...row, idealRequestedAt: "invalid"}, "idle"), "");
  assert.equal(requestEventDate({idleRequestedAt: "2026-09-09 09:00:00"}, "idle"), "2026-09-09");
  assert.equal(requestEventDate({...row, idleRequestedAt: "2026-09-10 09:00:00"}, "idle"), "2026-09-09");
});

test("explicit lifecycle dates remain independent of the request's current status", () => {
  const row = {status: "Closed", start: "2026-09-01 11:00:00", closedAt: "2026-09-02 12:00:00", verifiedAt: "2026-09-03 13:00:00"};
  assert.equal(requestEventDate(row, "opened"), "2026-09-01");
  assert.equal(requestEventDate(row, "closed"), "2026-09-02");
  assert.equal(requestEventDate(row, "verified"), "2026-09-03");
  assert.equal(requestEventDate(row, "unknown"), "");
  assert.equal(requestEventDate({start: row.start}, "closed"), "");
  assert.equal(requestEventDate({closedAt: row.closedAt}, "verified"), "");
  assert.equal(requestEventDate(null, "opened"), "");
});

test("opening uses a recorded start, legacy startedAt or createdAt without synthesising one", () => {
  assert.equal(requestEventDate({start: "2026-09-01 10:00:00", createdAt: "2026-09-02 10:00:00"}, "opened"), "2026-09-01");
  assert.equal(requestEventDate({startedAt: "2026-09-02T19:00:00Z"}, "opened"), "2026-09-03");
  assert.equal(requestEventDate({start: "invalid", createdAt: "2026-09-03 10:00:00"}, "opened"), "2026-09-03");
  assert.equal(requestEventDate({}, "opened"), "");
});

test("an opening From/To range keeps every request opened on or between both days", () => {
  const rows = [
    {ref: "BEFORE", start: "2026-09-01 09:00:00"},
    {ref: "FIRST", start: "2026-09-08 09:00:00"},
    {ref: "MIDDLE", start: "2026-09-09T10:00:00+05:30"},
    {ref: "LAST", start: "2026-09-10 23:30:00"},
    {ref: "AFTER", start: "2026-09-11 00:10:00"},
  ];
  assert.deepEqual(splitDashboardRequests(rows, "2026-09-08", "2026-09-10").historicalRequests.map((row) => row.ref), ["FIRST", "MIDDLE", "LAST"]);
  assert.deepEqual(splitDashboardRequests(rows, "2026-09-09", "2026-09-09").historicalRequests.map((row) => row.ref), ["MIDDLE"]);
  assert.deepEqual(splitDashboardRequests(rows, "2026-09-10", "2026-09-08").historicalRequests, []);
  assert.deepEqual(splitDashboardRequests(rows, "2026-09-08", "invalid").historicalRequests, []);
  assert.deepEqual(splitDashboardRequests(rows, "2026-09-08", "").historicalRequests.map((row) => row.ref), ["FIRST"]);
  assert.deepEqual(splitDashboardRequests(rows, "", "2026-09-08").historicalRequests, rows);
});

test("historical opening filter compares India date, not an ISO string prefix", () => {
  const row = {ref: "UTC", start: "2026-09-08T19:00:00Z"};
  assert.deepEqual(splitDashboardRequests([row], "2026-09-09").historicalRequests, [row]);
  assert.deepEqual(splitDashboardRequests([row], "2026-09-08").historicalRequests, []);
});

test("loader requests authenticated read-only dashboard scope and establishes a genuine empty response", async () => {
  const calls = [];
  const states = [];
  const loader = createDashboardRequestLoader({now: () => 123, onState: (value) => states.push(value), fetchImpl: async (...args) => { calls.push(args); return response([]); }});
  assert.deepEqual(loader.getState(), {token: "", records: [], loaded: false, loading: false, error: "", updatedAt: 0, historyPending: false, retrying: false, savedAt: 0});
  const result = await loader.load("demo-token");
  assert.equal(calls[0][0], "/api/requests?scope=dashboard&t=123");
  assert.equal(calls[0][1].method, "GET");
  assert.equal(calls[0][1].cache, "no-store");
  assert.equal(calls[0][1].headers.Authorization, "Bearer demo-token");
  assert.ok(calls[0][1].signal instanceof AbortSignal);
  assert.equal(states[0].loading, true);
  assert.deepEqual(result, {token: "demo-token", records: [], loaded: true, loading: false, error: "", updatedAt: 123, historyPending: false, retrying: false, savedAt: 0});
});

test("loader refuses absent authentication without fetching or treating it as an empty fleet", async () => {
  let calls = 0;
  const loader = createDashboardRequestLoader({fetchImpl: async () => { calls += 1; return response([]); }});
  const state = await loader.load(" ");
  assert.equal(calls, 0);
  assert.equal(state.loaded, false);
  assert.match(state.error, /Sign in/);
});

test("invalid JSON and non-array payloads remain failures, never successful zero requests", async () => {
  const payloads = [response({requests: []}), response(null), response("[]"), response([{}]), {ok: true, json: async () => { throw new SyntaxError("bad JSON"); }}];
  for (const result of payloads) {
    const loader = createDashboardRequestLoader({fetchImpl: async () => result});
    const state = await loader.load("demo");
    assert.equal(state.loaded, false);
    assert.equal(state.loading, false);
    assert.ok(state.error);
    assert.equal(state.updatedAt, 0);
  }
});

test("an unsolicited 304 cannot turn a cold dashboard into a verified zero", async () => {
  const loader = createDashboardRequestLoader({fetchImpl: async () => ({status: 304})});
  const state = await loader.load("demo");
  assert.equal(state.loaded, false);
  assert.equal(state.updatedAt, 0);
  assert.ok(state.error);
});

test("same-session refresh errors retain previously loaded records and expose failure", async () => {
  let attempt = 0;
  const rows = [{ref: "EXISTING"}];
  const loader = createDashboardRequestLoader({fetchImpl: async () => ++attempt === 1 ? response(rows) : response({error: "Database unavailable"}, {ok: false, status: 503}), now: () => 10});
  await loader.load("demo");
  const state = await loader.load("demo");
  assert.deepEqual(state.records, rows);
  assert.equal(state.loaded, true);
  assert.equal(state.error, "Database unavailable");
  assert.equal(state.updatedAt, 10);
});

test("same-session refresh sends an entity tag and a 304 keeps records without downloading JSON", async () => {
  const rows = [{ref: "UNCHANGED"}];
  const calls = [];
  const states = [];
  let jsonReads = 0;
  const loader = createDashboardRequestLoader({now: () => 50, onState: state => states.push(state), fetchImpl: async (_, options) => {
    calls.push(options);
    if (calls.length === 1) return response(rows, {etag: '"requests-v1"'});
    return {ok: false, status: 304, headers: {get: () => null}, json: async () => { jsonReads += 1; throw new Error("304 body must not be read"); }};
  }});
  await loader.load("demo");
  const publicationsAfterInitialLoad = states.length;
  const state = await loader.load("demo");
  assert.equal(calls[0].headers["If-None-Match"], undefined);
  assert.equal(calls[1].headers["If-None-Match"], '"requests-v1"');
  assert.equal(jsonReads, 0);
  assert.deepEqual(state.records, rows);
  assert.equal(state.loaded, true);
  assert.equal(state.error, "");
  assert.equal(state.updatedAt, 50);
  assert.equal(states.length, publicationsAfterInitialLoad, "an unchanged warm poll must not rebuild the dashboard");
});

test("a warm 304 publishes only when it clears a visible reconnecting error", async () => {
  let attempt = 0;
  const states = [];
  const loader = createDashboardRequestLoader({onState: state => states.push(state), fetchImpl: async () => {
    attempt += 1;
    if (attempt === 1) return response([{ref: "SAVED"}], {etag: '"requests-v1"'});
    if (attempt === 2) return response({error: "Temporary failure"}, {ok: false, status: 503});
    return {status: 304, headers: {get: () => null}};
  }});
  await loader.load("demo");
  await loader.load("demo");
  const beforeRecovery = states.length;
  assert.equal(loader.getState().error, "Temporary failure");
  await loader.load("demo");
  assert.equal(states.length, beforeRecovery + 1);
  assert.equal(loader.getState().error, "");
  assert.deepEqual(loader.getState().records, [{ref: "SAVED"}]);
});

test("changed account clears old records immediately and an aborted stale response cannot overwrite its result", async () => {
  const slow = deferred();
  const states = [];
  const calls = [];
  const loader = createDashboardRequestLoader({onState: (state) => states.push(state), fetchImpl: async (_, options) => {
    calls.push(options);
    if (calls.length === 1) return response([{ref: "FIRST-ACCOUNT"}]);
    return calls.length === 2 ? slow.promise : response([{ref: "SECOND-ACCOUNT"}]);
  }});
  await loader.load("first");
  const oldLoad = loader.load("first");
  const newLoad = loader.load("second");
  assert.deepEqual(states.at(-1).records, []);
  assert.equal(states.at(-1).loaded, false);
  assert.equal(states.at(-1).token, "second");
  assert.equal(calls[1].signal.aborted, true);
  await newLoad;
  slow.resolve(response([{ref: "STALE"}]));
  await oldLoad;
  assert.equal(loader.getState().token, "second");
  assert.deepEqual(loader.getState().records, [{ref: "SECOND-ACCOUNT"}]);
});

test("latest refresh wins even when an older same-token fetch ignores abort", async () => {
  const slow = deferred();
  let attempt = 0;
  const loader = createDashboardRequestLoader({fetchImpl: async () => ++attempt === 1 ? slow.promise : response([{ref: "LATEST"}])});
  const older = loader.load("same");
  await loader.load("same");
  slow.resolve(response([{ref: "OLDER"}]));
  await older;
  assert.deepEqual(loader.getState().records, [{ref: "LATEST"}]);
});

test("cancel suppresses result publication after a hook unmounts", async () => {
  const slow = deferred();
  const states = [];
  let signal;
  const loader = createDashboardRequestLoader({onState: (state) => states.push(state), fetchImpl: async (_, options) => { signal = options.signal; return slow.promise; }});
  const pending = loader.load("demo");
  assert.equal(loader.cancel().loading, false);
  assert.equal(signal.aborted, true);
  slow.resolve(response([{ref: "TOO-LATE"}]));
  await pending;
  assert.equal(states.length, 1);
  assert.equal(loader.getState().loaded, false);
});

test("timeout settles even when transport ignores abort and retains same-session prior data", async () => {
  let attempts = 0;
  let stalledSignal;
  const loader = createDashboardRequestLoader({timeoutMs: 5, fetchImpl: async (_, options) => {
    if (++attempts === 1) return response([{ref: "RETAIN"}]);
    stalledSignal = options.signal;
    return new Promise(() => {});
  }});
  await loader.load("demo");
  const state = await loader.load("demo");
  assert.equal(stalledSignal.aborted, true);
  assert.match(state.error, /timed out/);
  assert.equal(state.loading, false);
  assert.equal(state.loaded, true);
  assert.deepEqual(state.records, [{ref: "RETAIN"}]);
});

test("an authentication or permission failure invalidates previous records rather than exposing stale access", async () => {
  for (const status of [401, 403]) {
    let calls = 0;
    const loader = createDashboardRequestLoader({fetchImpl: async () => ++calls === 1 ? response([{ref: "PRIVATE"}]) : response({error: "Access denied"}, {ok: false, status})});
    await loader.load("demo");
    const state = await loader.load("demo");
    assert.deepEqual(state.records, []);
    assert.equal(state.loaded, false);
    assert.equal(state.error, "Access denied");
    assert.equal(state.token, "demo");
  }
});

test("an expired session with non-JSON error content also discards earlier private records", async () => {
  let calls = 0;
  const loader = createDashboardRequestLoader({fetchImpl: async () => ++calls === 1
    ? response([{ref: "PRIVATE"}])
    : {ok: false, status: 401, json: async () => { throw new Error("not JSON"); }}});
  await loader.load("demo");
  const state = await loader.load("demo");
  assert.deepEqual(state.records, []);
  assert.equal(state.loaded, false);
  assert.ok(state.error);
});

// Since 17 Dec 2026: the live part, the older history merged in the background, automatic
// retries and this login's saved copy (dashboard-request-feed.mjs, dashboard-saved-copy.mjs).
const routed = (routes) => async (url, options) => {
  const scope = new URL(url, "https://pulse.test").searchParams.get("scope");
  return routes[scope](options);
};
const flush = () => new Promise((resolve) => setImmediate(resolve));
const manualTimers = () => {
  const timers = new Map();
  let next = 0;
  return {
    setTimer: (callback, ms) => { next += 1; timers.set(next, {callback, ms}); return next; },
    clearTimer: (id) => { timers.delete(id); },
    pending: () => [...timers.values()].map((timer) => timer.ms),
    run: (ms) => { for (const [id, timer] of [...timers]) if (timer.ms === ms) { timers.delete(id); timer.callback(); } },
  };
};

test("merging keeps the live copy of a request and the newest-first order", () => {
  const live = [{ref: "B", createdAt: "2026-12-10 09:00:00", status: "Open"}, {ref: "OLD-OPEN", createdAt: "2025-01-01 09:00:00"}];
  const history = [{ref: "B", createdAt: "2026-12-10 09:00:00", status: "Closed"}, {ref: "H1", createdAt: "2026-06-02 09:00:00"}, {ref: "H2", createdAt: "2026-06-01 09:00:00"}];
  const merged = mergeDashboardRequestParts(live, history);
  assert.deepEqual(merged.map((row) => row.ref), ["B", "H1", "H2", "OLD-OPEN"]);
  assert.equal(merged[0].status, "Open");
  assert.deepEqual(mergeDashboardRequestParts(live, []), live);
});

test("the live part alone makes the list ready; older history is merged when it arrives", async () => {
  const history = deferred();
  const states = [];
  const calls = [];
  const loader = createDashboardRequestLoader({history: true, onState: (state) => states.push(state), fetchImpl: routed({
    dashboard: () => { calls.push("live"); return response([{ref: "LIVE", createdAt: "2026-12-16 10:00:00"}], {etag: '"live-1"'}); },
    "dashboard-history": () => { calls.push("history"); return history.promise; },
  })});
  const ready = await loader.load("demo");
  assert.equal(ready.loaded, true);
  assert.equal(ready.historyPending, true);
  assert.deepEqual(ready.records.map((row) => row.ref), ["LIVE"]);
  assert.deepEqual(calls, ["live", "history"]);
  history.resolve(response([{ref: "OLD", createdAt: "2026-05-01 10:00:00"}], {etag: '"history-1"'}));
  await flush();
  const merged = loader.getState();
  assert.equal(merged.historyPending, false);
  assert.deepEqual(merged.records.map((row) => row.ref), ["LIVE", "OLD"]);
  // History is not fetched again on every poll.
  await loader.load("demo");
  assert.deepEqual(calls, ["live", "history", "live"]);
});

test("a failed history read never shows an error and is tried again later", async () => {
  let time = 1_000;
  let historyCalls = 0;
  const loader = createDashboardRequestLoader({history: true, now: () => time, fetchImpl: routed({
    dashboard: () => response([{ref: "LIVE"}]),
    "dashboard-history": () => { historyCalls += 1; return response({error: "slow"}, {ok: false, status: 503}); },
  })});
  await loader.load("demo");
  await flush();
  assert.equal(loader.getState().error, "");
  assert.equal(loader.getState().historyPending, true);
  await loader.load("demo");
  assert.equal(historyCalls, 1, "not retried on the very next poll");
  time += 60_000;
  await loader.load("demo");
  await flush();
  assert.equal(historyCalls, 2);
});

test("a failed live load retries by itself and the retry clears the error", async () => {
  const timers = manualTimers();
  let attempt = 0;
  const loader = createDashboardRequestLoader({retryDelays: [3_000, 6_000], setTimer: timers.setTimer, clearTimer: timers.clearTimer, fetchImpl: async () => {
    attempt += 1;
    return attempt < 3 ? response({error: "Busy"}, {ok: false, status: 503}) : response([{ref: "BACK"}]);
  }});
  const failed = await loader.load("demo");
  assert.equal(failed.retrying, true);
  assert.equal(failed.error, "Busy");
  assert.ok(timers.pending().includes(3_000));
  timers.run(3_000);
  await flush();
  assert.ok(timers.pending().includes(6_000), "the next wait is longer");
  timers.run(6_000);
  await flush();
  const state = loader.getState();
  assert.equal(state.loaded, true);
  assert.equal(state.error, "");
  assert.equal(state.retrying, false);
  assert.deepEqual(state.records, [{ref: "BACK"}]);
});

test("permission failures are not retried and discard the saved copy", async () => {
  const removed = [];
  const timers = manualTimers();
  const loader = createDashboardRequestLoader({retryDelays: [3_000], setTimer: timers.setTimer, clearTimer: timers.clearTimer,
    savedCopy: {read: async () => null, write: async () => {}, remove: async (key) => { removed.push(key); }}, savedCopyKey: "maint",
    fetchImpl: async () => response({error: "Access denied"}, {ok: false, status: 403})});
  const state = await loader.load("demo");
  await flush();
  assert.equal(state.retrying, false);
  assert.deepEqual(timers.pending().filter((ms) => ms === 3_000), []);
  assert.deepEqual(removed, ["maint"]);
});

test("a saved copy is shown at once and confirmed by a 304 without downloading the list", async () => {
  const states = [];
  const sent = [];
  const saved = {etag: '"live-9"', records: [{ref: "SAVED"}], updatedAt: 9_000};
  const loader = createDashboardRequestLoader({now: () => 10_000, onState: (state) => states.push(state),
    savedCopy: {read: async (key) => key === "maint" ? saved : null, write: async () => {}, remove: async () => {}}, savedCopyKey: "maint",
    fetchImpl: async (_, options) => { sent.push(options.headers["If-None-Match"]); return {status: 304, headers: {get: () => null}}; }});
  const state = await loader.load("demo");
  const shown = states.find((value) => value.savedAt === 9_000);
  assert.ok(shown, "the saved list was published before the server answered");
  assert.deepEqual(shown.records, [{ref: "SAVED"}]);
  assert.equal(shown.loaded, true);
  assert.deepEqual(sent, ['"live-9"']);
  assert.equal(state.savedAt, 0);
  assert.equal(state.updatedAt, 10_000);
  assert.deepEqual(state.records, [{ref: "SAVED"}]);
});

test("a saved copy over a day old is ignored, and a new list is saved for next time", async () => {
  const writes = [];
  const timers = manualTimers();
  const day = 24 * 60 * 60_000;
  const loader = createDashboardRequestLoader({now: () => 2 * day, setTimer: timers.setTimer, clearTimer: timers.clearTimer,
    savedCopy: {read: async () => ({etag: "", records: [{ref: "STALE"}], updatedAt: day - 1}), write: async (key, copy) => { writes.push([key, copy]); }, remove: async () => {}},
    savedCopyKey: "maint", fetchImpl: async () => response([{ref: "FRESH"}], {etag: '"live-2"'})});
  const state = await loader.load("demo");
  assert.deepEqual(state.records, [{ref: "FRESH"}]);
  assert.equal(state.savedAt, 0);
  timers.run(0);
  await flush();
  assert.deepEqual(writes, [["maint", {etag: '"live-2"', records: [{ref: "FRESH"}], updatedAt: 2 * day}]]);
});

test("a timeout that will be retried says so", async () => {
  const timers = manualTimers();
  const loader = createDashboardRequestLoader({timeoutMs: 5, retryDelays: [3_000], setTimer: (callback, ms) => ms === 5 ? setTimeout(callback, ms) : timers.setTimer(callback, ms), clearTimer: (id) => { clearTimeout(id); timers.clearTimer(id); },
    fetchImpl: async () => new Promise(() => {})});
  const state = await loader.load("demo");
  assert.match(state.error, /timed out\. Retrying automatically/);
  assert.equal(state.retrying, true);
});
