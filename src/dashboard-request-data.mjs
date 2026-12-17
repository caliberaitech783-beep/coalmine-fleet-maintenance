import {parseRequestTimelineTimestamp} from "../request-timeline.mjs";

const INDIA_OFFSET_MS = 330 * 60_000;
export const DASHBOARD_REQUEST_TIMEOUT_MS = 60_000;

// The dashboard derives the same day from the same timestamp strings on every
// render. The answer depends only on the string, so string inputs are cached
// (Date objects are not); the cap keeps memory bounded.
const REQUEST_DATE_KEY_CACHE_LIMIT = 50_000;
const requestDateKeyCache = new Map();

export function requestDateKey(value) {
  if (typeof value !== "string") return computeRequestDateKey(value);
  const cached = requestDateKeyCache.get(value);
  if (cached !== undefined) return cached;
  const day = computeRequestDateKey(value);
  if (requestDateKeyCache.size >= REQUEST_DATE_KEY_CACHE_LIMIT) requestDateKeyCache.clear();
  requestDateKeyCache.set(value, day);
  return day;
}

// Calendar-only values already name an Indian operational day. Timestamp
// offsets, including UTC, must be converted before choosing that day.
function computeRequestDateKey(value) {
  const text = typeof value === "string" ? value.trim() : "";
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(text);
  const parsed = parseRequestTimelineTimestamp(dateOnly ? `${text}T00:00:00` : value);
  if (!parsed) return "";
  const day = new Date(parsed.getTime() + INDIA_OFFSET_MS).toISOString().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "";
}

export function requestEventDate(record = {}, event) {
  if (!record || typeof record !== "object") return "";
  const fields = {
    opened: ["start", "startedAt", "createdAt"],
    closed: ["closedAt"],
    verified: ["verifiedAt"],
    idle: ["idealRequestedAt", "idleRequestedAt"],
  }[event];
  for (const field of fields || []) {
    const day = requestDateKey(record[field]);
    if (day) return day;
  }
  return "";
}

// Call with rows already restricted to the authorised location/region. A
// selected opening day affects historical request analysis, not live status.
// An optional end date makes the selection an inclusive opening-date range.
export function splitDashboardRequests(scopedRows = [], selectedOpeningDate = "", selectedEndDate = selectedOpeningDate) {
  if (!Array.isArray(scopedRows)) throw new TypeError("Dashboard requests must be an array.");
  const selection = String(selectedOpeningDate ?? "").trim();
  const endSelection = String(selectedEndDate ?? "").trim() || selection;
  const dayKey = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? requestDateKey(value) : "";
  const startDay = dayKey(selection);
  const endDay = dayKey(endSelection);
  return {
    liveRequests: [...scopedRows],
    historicalRequests: !selection ? [...scopedRows] : startDay && endDay && startDay <= endDay
      ? scopedRows.filter((record) => { const opened = requestEventDate(record, "opened"); return opened >= startDay && opened <= endDay; })
      : [],
  };
}
export const DASHBOARD_HISTORY_TIMEOUT_MS = 180_000;
export const DASHBOARD_HISTORY_REFRESH_MS = 10 * 60_000;
export const DASHBOARD_HISTORY_RETRY_MS = 60_000;
export const DASHBOARD_RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 24_000];
// A saved copy is written at most this often while the list keeps changing.
export const DASHBOARD_SAVED_COPY_INTERVAL_MS = 60_000;
export const DASHBOARD_SAVED_COPY_MAX_AGE_MS = 24 * 60 * 60_000;

const initialState = (token = "") => ({token, records: [], loaded: false, loading: false, error: "", updatedAt: 0, historyPending: false, retrying: false, savedAt: 0});

const createdKey = (row) => String(row?.createdAt || "");

// The live part wins for a request that is in both. Both parts arrive newest first, so a
// linear merge keeps the server's order without sorting the whole list again.
export function mergeDashboardRequestParts(live = [], history = []) {
  if (!history.length) return [...live];
  const liveRefs = new Set(live.map((row) => row.ref));
  const older = history.filter((row) => !liveRefs.has(row.ref));
  const merged = new Array(live.length + older.length);
  let left = 0, right = 0, index = 0;
  while (left < live.length && right < older.length) {
    merged[index++] = createdKey(older[right]) > createdKey(live[left]) ? older[right++] : live[left++];
  }
  while (left < live.length) merged[index++] = live[left++];
  while (right < older.length) merged[index++] = older[right++];
  return merged;
}

const validRows = (body) => Array.isArray(body) && !body.some((row) => typeof row?.ref !== "string" || !row.ref.trim());

// Framework-independent controller. Create per mounted/session-owning hook,
// call load(token) to refresh, and cancel() before disposal. Only a successful
// array response establishes an empty dataset; failure never masquerades as it.
//
// Since 17 Dec 2026 the server sends the Dashboard list in two parts (dashboard-request-feed.mjs):
// scope=dashboard, the open requests and the last 40 days, which every poll reads; and
// scope=dashboard-history, the older closed requests, which `history: true` fetches in the
// background after the live part and every DASHBOARD_HISTORY_REFRESH_MS. The live part alone
// makes the list `loaded`; `historyPending` is true until the older part has been merged.
// `retryDelays` retries a failed live load by itself, and `savedCopy` shows the last list saved
// on this device for the same login while the first load is still on its way.
export function createDashboardRequestLoader({
  fetchImpl = globalThis.fetch,
  onState = () => {},
  timeoutMs = DASHBOARD_REQUEST_TIMEOUT_MS,
  now = () => Date.now(),
  history = false,
  historyTimeoutMs = DASHBOARD_HISTORY_TIMEOUT_MS,
  historyRefreshMs = DASHBOARD_HISTORY_REFRESH_MS,
  historyRetryMs = DASHBOARD_HISTORY_RETRY_MS,
  retryDelays = null,
  savedCopy = null,
  savedCopyKey = "",
  savedCopyIntervalMs = DASHBOARD_SAVED_COPY_INTERVAL_MS,
  savedCopyMaxAgeMs = DASHBOARD_SAVED_COPY_MAX_AGE_MS,
  setTimer = (callback, ms) => setTimeout(callback, ms),
  clearTimer = (timer) => clearTimeout(timer),
} = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError("A positive timeout is required.");
  let state = initialState();
  let sequence = 0;
  let currentToken = "";
  let currentEtag = "";
  let activeController = null;
  let liveRecords = [];
  let historyRecords = [];
  let historyEtag = "";
  let historyLoadedAt = -Infinity;
  let historyFailedAt = -Infinity;
  let historyController = null;
  let historySequence = 0;
  let retryTimer = null;
  let retryFailures = 0;
  let disposed = false;
  let restoreAttempted = false;
  let savedCopyWrittenAt = -Infinity;
  let savedCopyTimer = null;
  const getState = () => ({...state, records: [...state.records]});
  const publish = (next) => {
    state = next;
    onState(getState());
  };
  const merged = () => mergeDashboardRequestParts(liveRecords, historyRecords);
  const clearRetry = () => {
    if (retryTimer !== null) clearTimer(retryTimer);
    retryTimer = null;
  };
  const stopHistory = () => {
    historySequence += 1;
    historyController?.abort();
    historyController = null;
  };
  const resetParts = () => {
    liveRecords = [];
    historyRecords = [];
    currentEtag = "";
    historyEtag = "";
    historyLoadedAt = -Infinity;
    historyFailedAt = -Infinity;
    retryFailures = 0;
    stopHistory();
    clearRetry();
  };
  const forgetSavedCopy = () => {
    if (!savedCopy || !savedCopyKey) return;
    if (savedCopyTimer !== null) clearTimer(savedCopyTimer);
    savedCopyTimer = null;
    void Promise.resolve().then(() => savedCopy.remove(savedCopyKey)).catch(() => {});
  };
  const writeSavedCopy = () => {
    savedCopyTimer = null;
    if (disposed || !savedCopy || !savedCopyKey || !state.loaded || state.savedAt) return;
    savedCopyWrittenAt = now();
    const copy = {etag: currentEtag, records: liveRecords, updatedAt: state.updatedAt};
    void Promise.resolve().then(() => savedCopy.write(savedCopyKey, copy)).catch(() => {});
  };
  const scheduleSavedCopy = () => {
    if (!savedCopy || !savedCopyKey || savedCopyTimer !== null) return;
    savedCopyTimer = setTimer(writeSavedCopy, Math.max(0, savedCopyWrittenAt + savedCopyIntervalMs - now()));
  };
  const cancel = () => {
    sequence += 1;
    disposed = true;
    activeController?.abort();
    activeController = null;
    stopHistory();
    clearRetry();
    if (savedCopyTimer !== null) clearTimer(savedCopyTimer);
    savedCopyTimer = null;
    state = {...state, loading: false, retrying: false};
    return getState();
  };

  // Shows this login's last saved list while the first load is on its way. A copy is only ever
  // shown to the same login on this device, is ignored once it is a day old, and is discarded
  // by any authentication or permission failure.
  async function restoreSavedCopy(attempt) {
    restoreAttempted = true;
    if (!savedCopy || !savedCopyKey) return;
    let copy = null;
    try { copy = await savedCopy.read(savedCopyKey); } catch { return; }
    if (attempt !== sequence || state.loaded || disposed) return;
    if (!copy || !validRows(copy.records) || !(copy.updatedAt > 0) || now() - copy.updatedAt > savedCopyMaxAgeMs) return;
    liveRecords = copy.records;
    currentEtag = typeof copy.etag === "string" ? copy.etag : "";
    publish({...state, records: merged(), loaded: true, loading: true, error: "", updatedAt: copy.updatedAt, historyPending: history, savedAt: copy.updatedAt});
  }

  async function loadHistory(token) {
    const attempt = ++historySequence;
    historyController?.abort();
    const controller = new AbortController();
    historyController = controller;
    const timer = setTimer(() => controller.abort(), historyTimeoutMs);
    try {
      const response = await fetchImpl(`/api/requests?scope=dashboard-history&t=${now()}`, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
        headers: {Authorization: `Bearer ${token}`, ...(historyEtag ? {"If-None-Match": historyEtag} : {})},
      });
      if (attempt !== historySequence || token !== currentToken) return;
      if (response.status === 304 && historyEtag) {
        historyLoadedAt = now();
        return;
      }
      const body = response.ok ? await response.json() : null;
      if (attempt !== historySequence || token !== currentToken) return;
      if (!response.ok || !validRows(body)) throw new Error("Older dashboard history could not be read.");
      historyRecords = body;
      historyEtag = response.headers?.get?.("etag") || "";
      historyLoadedAt = now();
      if (state.loaded) publish({...state, records: merged(), historyPending: false});
    } catch {
      // Older history never turns the Dashboard into an error: the live part is complete for
      // everything current, and the next live poll after historyRetryMs tries again.
      if (attempt === historySequence) historyFailedAt = now();
    } finally {
      clearTimer(timer);
      if (attempt === historySequence) historyController = null;
    }
  }

  const historyDue = () => history && !historyController
    && now() - historyLoadedAt >= historyRefreshMs && now() - historyFailedAt >= historyRetryMs;

  const scheduleRetry = () => {
    if (!retryDelays?.length || disposed || retryTimer !== null) return false;
    const delay = retryDelays[Math.min(retryFailures, retryDelays.length - 1)];
    retryFailures += 1;
    const token = currentToken;
    retryTimer = setTimer(() => {
      retryTimer = null;
      if (!disposed && token === currentToken) void load(token);
    }, delay);
    return true;
  };

  async function load(token) {
    const attempt = ++sequence;
    disposed = false;
    activeController?.abort();
    clearRetry();
    const authToken = String(token ?? "").trim();
    if (authToken !== currentToken) { state = initialState(authToken); resetParts(); }
    currentToken = authToken;
    if (!authToken) {
      activeController = null;
      publish({...initialState(), error: "Sign in to load dashboard requests."});
      return getState();
    }

    const controller = new AbortController();
    activeController = controller;
    // Keep an already rendered dashboard stable during background validation.
    // Publishing a loading state here rebuilt every chart and table even when
    // the server immediately confirmed the same ETag with a 304 response.
    if (state.loaded) state = {...state, loading: true};
    else publish({...state, loading: true});
    if (savedCopy && savedCopyKey && !state.loaded && !restoreAttempted) await restoreSavedCopy(attempt);
    if (attempt !== sequence) return getState();
    let timedOut = false;
    let rejectAbort;
    const aborted = new Promise((_, reject) => {
      rejectAbort = () => reject(Object.assign(new Error("Dashboard request loading was cancelled."), {name: "AbortError"}));
      controller.signal.addEventListener("abort", rejectAbort, {once: true});
    });
    const timer = setTimer(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const request = async () => {
        const response = await fetchImpl(`/api/requests?scope=dashboard&t=${now()}`, {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: {Authorization: `Bearer ${authToken}`, ...(currentEtag ? {"If-None-Match": currentEtag} : {})},
        });
        if (response.status === 304) {
          if (!currentEtag || !state.loaded) throw new Error("Dashboard requests could not be verified. Please retry.");
          return {records: liveRecords, etag: currentEtag, notModified: true};
        }
        let body;
        try { body = await response.json(); }
        catch { throw Object.assign(new Error("Dashboard request data could not be read. Please retry."), {status: response.status}); }
        if (!response.ok) throw Object.assign(new Error(
          typeof body?.error === "string" && body.error.trim() ? body.error : "Could not load dashboard requests. Please retry.",
        ), {status: response.status});
        if (!validRows(body)) {
          throw new Error("Dashboard request data is invalid. Please retry.");
        }
        return {records: body, etag: response.headers?.get?.("etag") || ""};
      };
      const result = await Promise.race([request(), aborted]);
      if (attempt !== sequence || controller.signal.aborted) return getState();
      currentEtag = result.etag;
      retryFailures = 0;
      if (result.notModified) {
        // A saved copy the server has just confirmed is current again.
        const recovered = Boolean(state.error) || Boolean(state.savedAt) || state.retrying;
        state = {...state, loading: false, error: "", retrying: false, savedAt: 0, ...(state.savedAt ? {updatedAt: now()} : {})};
        // A successful retry must clear a visible error, but an ordinary warm
        // 304 is a complete no-op for React and therefore cannot cause lag.
        if (recovered) publish(state);
      } else {
        liveRecords = result.records;
        publish({token: authToken, records: merged(), loaded: true, loading: false, error: "", updatedAt: now(),
          historyPending: history && historyLoadedAt === -Infinity, retrying: false, savedAt: 0});
        scheduleSavedCopy();
      }
      if (historyDue()) void loadHistory(authToken);
    } catch (error) {
      if (attempt !== sequence || (controller.signal.aborted && !timedOut)) return getState();
      const denied = [401, 403].includes(error?.status);
      // Do not retain another account's or newly unauthorised request data.
      if (denied) { resetParts(); forgetSavedCopy(); }
      const previous = denied ? initialState(authToken) : state;
      const retrying = !denied && scheduleRetry();
      publish({...previous, loading: false, retrying, error: timedOut
        ? `Dashboard request loading timed out. ${retrying ? "Retrying automatically…" : "Please retry."}`
        : error?.message || "Could not load dashboard requests. Please retry."});
    } finally {
      clearTimer(timer);
      controller.signal.removeEventListener("abort", rejectAbort);
      if (attempt === sequence) activeController = null;
    }
    return getState();
  }

  return {load, cancel, getState};
}
