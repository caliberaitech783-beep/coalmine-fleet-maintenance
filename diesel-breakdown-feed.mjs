import { requestsVisibleGlobally } from './mis-request-visibility.mjs';

// The breakdowns Diesel's Vehicle Fuel Issue checks: every maintenance request still open on a vehicle that cannot
// run (Open, In progress or Awaiting parts). "Running BD" (running with a defect), Idle and Closed requests are left out.
export const DIESEL_BLOCKING_STATUSES = ['Open', 'In progress', 'Awaiting parts'];

const text = value => String(value ?? '').trim().slice(0, 120);

// As on Pulse's own screens, a request retired or hidden there is not a breakdown, and a closing or verification time
// outranks a status left at Open. A verified "Running BD" vehicle taken back into repair keeps its old verification
// time, so that one still counts.
const stillDown = row => !row.closed_at && (!row.verified_at || Boolean(row.running_bd_at));

export function dieselBreakdownFeed(rows = []) {
  return requestsVisibleGlobally(rows.map(row => ({ ...row, owner: row.owner_name, createdAt: row.created_at_india }))).filter(stillDown).map(row => ({
    reference: text(row.reference), door: text(row.door_number), reg: text(row.registration_number),
    status: text(row.status), site: text(row.site), since: row.started_at ? new Date(row.started_at).toISOString() : '',
  })).filter(row => row.door || row.reg);
}

export const dieselBreakdownQuery = `SELECT reference,door_number,registration_number,status,site,started_at,owner_name,closed_at,verified_at,running_bd_at,
  to_char(created_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD HH24:MI:SS') AS created_at_india FROM maintenance_requests
  WHERE archived_at IS NULL AND status = ANY($1::text[]) ORDER BY started_at DESC LIMIT 5000`;
