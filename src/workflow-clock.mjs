import { indiaDateTimeEpoch } from "../report-date-range.mjs";

let anchor;

export function synchronizeClock(databaseTime, sent, received) {
  const epoch = Date.parse(databaseTime);
  if (!Number.isFinite(epoch) || received - sent > 10000) return;
  anchor = {epoch, at: (received + sent) / 2};
}

export function serverNow(tick = performance.now()) {
  return anchor ? anchor.epoch + tick - anchor.at : null;
}

export function clockMismatch(device = Date.now(), trusted = serverNow()) {
  return trusted !== null && Math.abs(device - trusted) > 120000;
}

// Workflow timestamps are Indian mine time, independent of the device's zone.
// Keep seconds in previews. The database assigns final event times.
export function indiaWorkflowDateTimeParts(value = new Date(), fallback = new Date()) {
  const timestamp = indiaDateTimeEpoch(typeof value === "string" ? value.replace("Â·", "·") : value);
  const instant = Number.isFinite(timestamp) ? timestamp : fallback.getTime();
  const local = new Date(instant + 330 * 60_000).toISOString();
  return {date: local.slice(0, 10), time: local.slice(11, 19)};
}
