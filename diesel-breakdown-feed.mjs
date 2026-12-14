// The breakdowns Diesel's Vehicle Fuel Issue checks: every maintenance request still open on a vehicle that cannot
// run (Open, In progress or Awaiting parts). "Running BD" (running with a defect), Idle and Closed requests are left out.
export const DIESEL_BLOCKING_STATUSES = ['Open', 'In progress', 'Awaiting parts'];

const text = value => String(value ?? '').trim().slice(0, 120);

export function dieselBreakdownFeed(rows = []) {
  return rows.map(row => ({
    reference: text(row.reference), door: text(row.door_number), reg: text(row.registration_number),
    status: text(row.status), site: text(row.site), since: row.started_at ? new Date(row.started_at).toISOString() : '',
  })).filter(row => row.door || row.reg);
}

export const dieselBreakdownQuery = `SELECT reference,door_number,registration_number,status,site,started_at FROM maintenance_requests
  WHERE archived_at IS NULL AND status = ANY($1::text[]) ORDER BY started_at DESC LIMIT 5000`;
