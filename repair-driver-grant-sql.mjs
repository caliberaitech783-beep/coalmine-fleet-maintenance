// Only these two fixed statements consume transient report credentials.
// A grant holds equipment IDs and allowed sites, never driver or repair records.
export const issueRepairDriverGrantSql = `WITH expired AS (
  DELETE FROM repair_driver_grants WHERE expires_at<=NOW()
) INSERT INTO repair_driver_grants (grant_hash,scope,expires_at)
  VALUES ($1,$2::jsonb,NOW()+interval '20 seconds')`;
export const redeemRepairDriverGrantSql = `DELETE FROM repair_driver_grants
  WHERE grant_hash=$1 AND expires_at>NOW() RETURNING scope`;
