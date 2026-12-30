const DEFAULT_SESSION_MAX_AGE_DAYS = 7;
// Director, 30 Dec 2026 ("one PC + one mobile", "nobody" exempt): a login stays signed in on one computer and one
// mobile at a time in each application. A sign-in on another computer ends the login's other computers, a sign-in on
// another mobile its other mobiles; the same browser keeps its tabs. This replaces "newest 10 sign-ins" (29 Dec 2026)
// wherever the browser says which device it is; a sign-in with no device ID is still only under that count.
// The same words as device-details.mjs decide what a mobile is.
export const MOBILE_AGENT = 'Android|iPhone|iPad|iPod|Mobile';
export const deviceKind = userAgent => new RegExp(MOBILE_AGENT, 'i').test(String(userAgent || '')) ? 'mobile' : 'computer';
const validSessionToken = token => typeof token === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token);

export function createSessionStore(pool, {
  maxAgeDays = DEFAULT_SESSION_MAX_AGE_DAYS,
  cleanup = null,
} = {}) {
  const boundedMaxAgeDays = Math.max(1, Math.floor(Number(maxAgeDays) || DEFAULT_SESSION_MAX_AGE_DAYS));
  return {
    // Call only after password verification. Re-entering the same account in
    // another tab of this browser must not invalidate its already-open tabs.
    async createForVerifiedDevice(session, details = {}) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const login = String(session.login || '').trim().toLowerCase();
        const application = session.permissions?.application || 'BDMS';
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`login:${application}:${login}`]);
        let token = session.token;
        // Reuse only with at least a day left (half the lifetime for a one-day policy).
        // Rotate on verified login instead of extending an existing bearer credential.
        if (login && details.deviceId) {
          const {rows} = await client.query(`SELECT s.token FROM auth_sessions s
            JOIN user_current_sessions c ON c.session_id=s.session_public_id
            WHERE c.login=$1 AND c.application=$2 AND s.device_id=$3
              AND s.created_at>NOW()-make_interval(days=>$4::int)
                  + LEAST(interval '24 hours', make_interval(days=>$4::int)/2)
              AND s.role=$5 AND s.user_type=$6 AND s.assigned_role=$7 AND s.permissions=$8::jsonb`,
            [login, application, details.deviceId, boundedMaxAgeDays, session.role,
              session.userType || '', session.assignedRole || '', JSON.stringify(session.permissions || {})]);
          if (rows[0]) token = rows[0].token;
        }
        const transactionStore = createSessionStore(client, {maxAgeDays: boundedMaxAgeDays});
        // One browser holds one sign-in: a new one there ends its own earlier one, not another device's.
        if (login && details.deviceId) await client.query(`DELETE FROM user_current_sessions c USING auth_sessions s
          WHERE s.session_public_id=c.session_id AND c.login=$1 AND c.application=$2 AND s.device_id=$3 AND s.token<>$4::uuid`,
          [login, application, details.deviceId, token]);
        await transactionStore.create({...session, token});
        await transactionStore.touch(token, details);
        // One computer and one mobile: this device takes the place of the login's other devices of its kind.
        let ended = [];
        if (login && details.deviceId) ended = (await client.query(`DELETE FROM user_current_sessions c USING auth_sessions s
            WHERE s.session_public_id=c.session_id AND c.login=$1 AND c.application=$2 AND s.token<>$4::uuid
              AND COALESCE(s.device_id,'')<>'' AND s.device_id<>$3
              AND (COALESCE(s.user_agent,'') ~* $5) = ($6::text ~* $5)
            RETURNING c.session_id`,
          [login, application, details.deviceId, token, MOBILE_AGENT, String(details.userAgent || '')])).rows || [];
        await client.query('COMMIT');
        // Why each ended is kept, so that device can be told (replacedByNewDevice). Only a note: a sign-in never
        // fails because it could not be written.
        if (ended.length) try { await pool.query(`INSERT INTO session_device_replacements(session_id,login,application,kind)
          SELECT unnest($1::text[]),$2,$3,$4 ON CONFLICT(session_id) DO UPDATE SET replaced_at=NOW(),kind=EXCLUDED.kind`,
          [ended.map(row => row.session_id), login, application, deviceKind(details.userAgent)]); } catch { /* the sign-in stands */ }
        return token;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    async create({token, role, name, login = "", userType = "", assignedRole = "", permissions = {}}) {
      // Physical cleanup requires the backup-gated retention job.
      await pool.query(
        `INSERT INTO auth_sessions (token, role, employee_name, login_name, user_type, assigned_role, permissions)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (token) DO UPDATE
         SET role = EXCLUDED.role, employee_name = EXCLUDED.employee_name, login_name = EXCLUDED.login_name,
             user_type = EXCLUDED.user_type, assigned_role = EXCLUDED.assigned_role, permissions = EXCLUDED.permissions,
             last_seen_at = NOW()`,
        [token, role, name, login, userType, assignedRole, JSON.stringify(permissions)]
      );
    },

    async get(token) {
      if (!validSessionToken(token)) return null;
      const {rows} = await pool.query(
        `SELECT role, employee_name AS name, login_name AS login, user_type AS "userType",
                assigned_role AS "assignedRole", permissions, created_at,
                session_public_id AS "sessionId"
         FROM auth_sessions
         WHERE token = $1
           AND EXISTS(SELECT 1 FROM user_current_sessions current_login WHERE current_login.session_id=auth_sessions.session_public_id)
           AND created_at > NOW() - make_interval(days => $2::int)`,
        [token, boundedMaxAgeDays]
      );
      // Tender tracking credentials never authorize a BDMS application request.
      if(['Tender','MIS','HR'].includes(rows[0]?.permissions?.application))return null;
      return rows[0] || null;
    },

    // The same rule for an MIS or HR sign-in (pulse-application-identity.mjs issueGrant), which is made with create()
    // and names its device afterwards. No device ID: nothing is ended and nothing is recorded.
    async claimDevice(token, details = {}) {
      const deviceId = String(details.deviceId || '').trim();
      if (!validSessionToken(token) || !deviceId) return 0;
      const userAgent = String(details.userAgent || '');
      await pool.query('UPDATE auth_sessions SET ip_address=$2, device_id=$3, user_agent=$4 WHERE token=$1',
        [token, String(details.ipAddress || ''), deviceId, userAgent]);
      const {rows} = await pool.query(`DELETE FROM user_current_sessions c USING auth_sessions s, auth_sessions mine
        WHERE mine.token=$1::uuid AND s.session_public_id=c.session_id AND s.token<>mine.token
          AND c.login=lower(trim(mine.login_name)) AND c.application=COALESCE(NULLIF(mine.permissions->>'application',''),'BDMS')
          AND COALESCE(s.device_id,'')<>'' AND s.device_id<>$2
          AND (COALESCE(s.user_agent,'') ~* $3) = ($4::text ~* $3)
        RETURNING c.session_id, c.login, c.application`, [token, deviceId, MOBILE_AGENT, userAgent]);
      if (rows.length) try { await pool.query(`INSERT INTO session_device_replacements(session_id,login,application,kind)
        SELECT unnest($1::text[]),$2,$3,$4 ON CONFLICT(session_id) DO UPDATE SET replaced_at=NOW(),kind=EXCLUDED.kind`,
        [rows.map(row => row.session_id), rows[0].login, rows[0].application, deviceKind(userAgent)]); } catch { /* the sign-in stands */ }
      return rows.length;
    },

    // For the device that was signed out: which kind of device took its place, and when. Null for any other ending.
    async replacedByNewDevice(token) {
      if (!validSessionToken(token)) return null;
      try {
        const {rows} = await pool.query(`SELECT r.kind, r.replaced_at AS at FROM auth_sessions s
          JOIN session_device_replacements r ON r.session_id=s.session_public_id
          WHERE s.token=$1 AND NOT EXISTS(SELECT 1 FROM user_current_sessions c WHERE c.session_id=s.session_public_id)`, [token]);
        return rows[0] ? {kind: rows[0].kind === 'mobile' ? 'mobile' : 'computer', at: new Date(rows[0].at).toISOString()} : null;
      } catch { return null; }
    },

    async touch(token, {ipAddress = "", deviceId = "", userAgent = ""} = {}) {
      if (!validSessionToken(token)) return;
      await pool.query(
        `UPDATE auth_sessions
         SET last_seen_at = NOW(), ip_address = $2, device_id = $3, user_agent = $4
         WHERE token = $1
           AND (last_seen_at <= NOW() - INTERVAL '30 seconds'
             OR ip_address IS DISTINCT FROM $2
             OR device_id IS DISTINCT FROM $3
             OR user_agent IS DISTINCT FROM $4)`,
        [token, ipAddress, deviceId, userAgent]
      );
    },

    async pruneExpired() {
      if (!cleanup) return 0;
      const result = await cleanup();
      return Number(result?.removed?.auth_sessions || 0);
    },
  };
}
