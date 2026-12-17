// The Dashboard request list in two parts, each kept by a background reader (live-snapshot.mjs).
//
// Until 17 Dec 2026 `/api/requests?scope=dashboard` returned every request that was not
// archived (21,061 rows and 44.7 MB of JSON on 13 Nov) and rebuilt that list inside the poll
// whenever the request-feed revision moved, which every breakdown save does. During a shift the
// rebuild, its serialisation for each role and site variant and its compression ran on the one
// Node worker that answers everyone, while the main pool stood at 0 idle / 22-106 waiting; the
// browser gave up at 60 s and the fleet panel showed "Dashboard request loading timed out"
// although the fleet snapshot itself was current.
//
//   * live    every request that is still open (not Closed, or idle) plus every request with any
//             activity in the last DASHBOARD_LIVE_DAYS India days. This is what the counts, the
//             breakdown chart and the preset ranges (Today, 7D, 14D, 30D) read. It is small,
//             rebuilt only when the revisions move, and saves bring the next check forward.
//   * history the closed requests whose last activity is older than that. They are read in the
//             background after the live part, checked every DASHBOARD_HISTORY_REFRESH_MS, and
//             the browser merges them for All-time and older custom ranges.
//
// The history cut-off sits DASHBOARD_HISTORY_OVERLAP_DAYS later than the live one, so a request
// that crosses the boundary at midnight is in at least one part even while the history snapshot
// is still the previous day's. The browser keeps the live copy of a request in both.

export const DASHBOARD_LIVE_DAYS = 40;
export const DASHBOARD_HISTORY_OVERLAP_DAYS = 2;
export const DASHBOARD_HISTORY_REFRESH_MS = 15 * 60_000;

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function shiftIsoDay(day, days) {
  if (!DAY_PATTERN.test(String(day || ''))) throw new TypeError(`An India day (YYYY-MM-DD) is required, got ${day}`);
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Midnight in India, as a timestamptz literal PostgreSQL reads exactly.
const indiaMidnight = (day) => `${day}T00:00:00+05:30`;

export function dashboardFeedCutoffs(day) {
  return {
    live: indiaMidnight(shiftIsoDay(day, -DASHBOARD_LIVE_DAYS)),
    history: indiaMidnight(shiftIsoDay(day, -DASHBOARD_LIVE_DAYS + DASHBOARD_HISTORY_OVERLAP_DAYS)),
  };
}

// The latest moment anything happened to a request. GREATEST skips NULLs; a row without any
// timestamp counts as current so it can never fall between the two parts.
const lastActivity = `COALESCE(GREATEST(
  maintenance_requests.created_at, maintenance_requests.started_at, maintenance_requests.accepted_at,
  maintenance_requests.in_progress_at, maintenance_requests.running_bd_at, maintenance_requests.arrival_flagged_at,
  maintenance_requests.mis_flagged_at, maintenance_requests.ideal_requested_at, maintenance_requests.ideal_approved_at,
  maintenance_requests.closed_at, maintenance_requests.verified_at, maintenance_requests.first_trip_at,
  pfta.production_first_trip_at
), 'infinity'::timestamptz)`;

const closedStatus = `lower(btrim(COALESCE(maintenance_requests.status, ''))) = 'closed'`;

// $1 is the cut-off for both. live and history are complements at the same cut-off; history
// is read with a later one, so together they always cover every row.
export const DASHBOARD_LIVE_WHERE = `maintenance_requests.archived_at IS NULL
  AND (NOT ${closedStatus} OR maintenance_requests.vehicle_idle IS TRUE OR ${lastActivity} >= $1::timestamptz)`;
export const DASHBOARD_HISTORY_WHERE = `maintenance_requests.archived_at IS NULL
  AND ${closedStatus} AND maintenance_requests.vehicle_idle IS NOT TRUE AND ${lastActivity} < $1::timestamptz`;

export const DASHBOARD_REQUEST_SOURCE = `maintenance_requests LEFT JOIN (
      SELECT request_reference, production_first_trip_at, production_first_trip_by,
        production_first_trip_login, production_first_trip_remark
      FROM production_first_trip_acceptances
    ) pfta ON pfta.request_reference=maintenance_requests.reference`;

export function dashboardRequestQuery(projection, part, day) {
  const cutoffs = dashboardFeedCutoffs(day);
  return {
    text: `SELECT ${projection} FROM ${DASHBOARD_REQUEST_SOURCE} WHERE ${part === 'history' ? DASHBOARD_HISTORY_WHERE : DASHBOARD_LIVE_WHERE} ORDER BY maintenance_requests.created_at DESC`,
    values: [part === 'history' ? cutoffs.history : cutoffs.live],
  };
}
