// New logins replace older logins in the same application. Opening another
// authorized workspace must not kick a user out of the first workspace.
// Owner, 28 Nov 2026: the logins in SESSION_LIMIT_EXCEPTIONS (default mohitchadda=3) keep their newest
// N sign-ins per application (Fleet, Accounts, Tender, MIS, HR …) at once; everyone else keeps DEFAULT_SESSION_LIMIT.
// Owner, 5 Dec 2026: "allow 3 id login together for Manishchadda ID" — manishchadda=3 as well,
// then "also allow 3 logins for rahulchadda" — rahulchadda=3, then "also allow 3 logins for anoop" — anoop=3.
// Owner, 29 Dec 2026: "Give all site hr and his senior team to login 3 users at a time" — the 7 Site HRs and the 2
// Regional HRs of HR Pulse (caliber-hr server/person-form-approvers.mjs). A Site HR's second PC was ending the first.
// The same day, on a list of 16 active HR Pulse users: "Give 3 I'd access to this users".
// Owner, 29 Dec 2026: "all the rest of the users should be given the option to log in twice": every login not listed
// below keeps its newest 2 sign-ins per application (one until then).
// 29 Dec 2026, the same evening (MIS team: "System is throwing users out from the MIS and HR While using ... Fix this
// issue permanently for everyone"): a login used on more PCs than its allowance kept ending its oldest sign-in, and
// Caliber One then signs that window out of MIS and HR too. Every login now keeps its newest 10 sign-ins per
// application, and a login on the list never keeps fewer than that (the list's 3 no longer lowers anyone).
// Director, 30 Dec 2026: one computer and one mobile per login, nobody exempt (auth-session.mjs,
// createForVerifiedDevice). The count below and the list stay only as the upper limit for sign-ins that carry no
// device ID (MIS, HR and Tender sign-ins made outside the Pulse sign-in page).
export const DEFAULT_SESSION_LIMIT=10;
export const DEFAULT_SESSION_LIMIT_EXCEPTIONS='mohitchadda=3,manishchadda=3,rahulchadda=3,anoop=3,'
 +'adapalakshmanarao=3,deepaknoriya=3,ankittiwari=3,yogeshlaxmansorte=3,manoharsheshraodeoke=3,amitsinghraghuwanshi=3,dhananjayjaiswal=3,'
 +'viratsingh=3,vinodpinjarkar=3,'
 +'rajnishgiri=3,swapnildawande=3,rohit=3,mayuriumate=3,chitranjan=3,arjunkeshri=3,sachintumdam=3,tushardharmadasfulzele=3,'
 +'mohdshabbir=3,satyam=3,nirajpandey=3,vivek=3,rahulnimsarkar=3,vasudegala=3,sanketdeshkar=3,gulnawaz=3';
export function parseSessionLimitExceptions(value=DEFAULT_SESSION_LIMIT_EXCEPTIONS){
 const limits=new Map();
 for(const part of String(value??'').split(/[,;\s]+/)){
  const match=/^([^=]+)=(\d+)$/.exec(part.trim());
  if(!match)continue;
  const login=match[1].trim().toLowerCase(),allowed=Math.min(10,Math.max(1,Number(match[2])));
  if(login)limits.set(login,allowed);
 }
 return [...limits].map(([login,allowed])=>({login,allowed}));
}
export async function initializeSingleLogin(pool,{exceptions=process.env.SESSION_LIMIT_EXCEPTIONS??DEFAULT_SESSION_LIMIT_EXCEPTIONS,limit=DEFAULT_SESSION_LIMIT}={}){
 // What every login keeps; a login on the list keeps the larger of this and its own number.
 const everyone=Math.min(50,Math.max(1,Math.floor(Number(limit))||DEFAULT_SESSION_LIMIT));
 await pool.query(`CREATE TABLE IF NOT EXISTS user_current_sessions(
   login TEXT NOT NULL CHECK(login=lower(trim(login)) AND login<>''),
   application TEXT NOT NULL DEFAULT 'BDMS',
   session_id TEXT NOT NULL UNIQUE REFERENCES auth_sessions(session_public_id) ON DELETE CASCADE,
   PRIMARY KEY(session_id));
 ALTER TABLE user_current_sessions ADD COLUMN IF NOT EXISTS application TEXT NOT NULL DEFAULT 'BDMS';
 ALTER TABLE user_current_sessions ADD COLUMN IF NOT EXISTS selected_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
 -- A running number orders sign-ins exactly, even two in the same instant (a clock can tie).
 CREATE SEQUENCE IF NOT EXISTS user_current_sessions_order;
 ALTER TABLE user_current_sessions ADD COLUMN IF NOT EXISTS selected_order BIGINT NOT NULL DEFAULT nextval('user_current_sessions_order');
 UPDATE user_current_sessions c SET application=COALESCE(NULLIF(s.permissions->>'application',''),'BDMS')
 FROM auth_sessions s WHERE s.session_public_id=c.session_id;
 DELETE FROM user_current_sessions WHERE session_id IS NULL;
 ALTER TABLE user_current_sessions DROP CONSTRAINT IF EXISTS user_current_sessions_pkey;
 ALTER TABLE user_current_sessions ADD PRIMARY KEY(session_id);
 CREATE INDEX IF NOT EXISTS user_current_sessions_login_application ON user_current_sessions(login,application,selected_order DESC);
 CREATE TABLE IF NOT EXISTS session_limit_exceptions(
   login TEXT PRIMARY KEY CHECK(login=lower(trim(login)) AND login<>''),
   max_sessions INTEGER NOT NULL CHECK(max_sessions BETWEEN 1 AND 10));
 CREATE TABLE IF NOT EXISTS session_device_replacements(
   session_id TEXT PRIMARY KEY, login TEXT NOT NULL, application TEXT NOT NULL,
   kind TEXT NOT NULL CHECK(kind IN ('computer','mobile')), replaced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
 DELETE FROM session_device_replacements WHERE replaced_at<NOW()-INTERVAL '40 days';
 CREATE OR REPLACE FUNCTION select_current_user_session() RETURNS trigger LANGUAGE plpgsql AS $single$
 DECLARE wanted_login TEXT; wanted_application TEXT; allowed INTEGER;
 BEGIN
  wanted_login:=lower(trim(COALESCE(NEW.login_name,'')));
  IF wanted_login<>'' THEN
   wanted_application:=COALESCE(NULLIF(NEW.permissions->>'application',''),'BDMS');
   -- The same lock as createForVerifiedDevice, so concurrent sign-ins of one account take turns.
   PERFORM pg_advisory_xact_lock(hashtext('login:'||wanted_application||':'||wanted_login));
   SELECT max_sessions INTO allowed FROM session_limit_exceptions WHERE login=wanted_login;
   allowed:=GREATEST(1,${everyone},COALESCE(allowed,0));
   INSERT INTO user_current_sessions(login,application,session_id,selected_at,selected_order)
    VALUES(wanted_login,wanted_application,NEW.session_public_id,clock_timestamp(),nextval('user_current_sessions_order'))
    ON CONFLICT(session_id) DO UPDATE SET selected_at=EXCLUDED.selected_at,selected_order=EXCLUDED.selected_order;
   DELETE FROM user_current_sessions WHERE login=wanted_login AND application=wanted_application
    AND session_id NOT IN (SELECT session_id FROM user_current_sessions WHERE login=wanted_login AND application=wanted_application
     ORDER BY selected_order DESC LIMIT allowed);
  END IF;
  RETURN NEW;
 END $single$;
 CREATE OR REPLACE TRIGGER auth_session_single_login AFTER INSERT ON auth_sessions
  FOR EACH ROW EXECUTE FUNCTION select_current_user_session();
 INSERT INTO user_current_sessions(login,application,session_id)
 SELECT DISTINCT ON(lower(trim(login_name)),COALESCE(NULLIF(permissions->>'application',''),'BDMS'))
 lower(trim(login_name)),COALESCE(NULLIF(permissions->>'application',''),'BDMS'),session_public_id FROM auth_sessions
 WHERE COALESCE(trim(login_name),'')<>'' AND NOT EXISTS(SELECT 1 FROM app_metadata WHERE key='single_session_initialized')
 ORDER BY lower(trim(login_name)),COALESCE(NULLIF(permissions->>'application',''),'BDMS'),created_at DESC,last_seen_at DESC,session_public_id DESC
 ON CONFLICT DO NOTHING;
 INSERT INTO app_metadata(key,value) VALUES('single_session_initialized',NOW()::text) ON CONFLICT(key) DO NOTHING;`);
 // The list follows the setting at every start: a login taken off it goes back to DEFAULT_SESSION_LIMIT at its next sign-in.
 const wanted=parseSessionLimitExceptions(exceptions);
 await pool.query('DELETE FROM session_limit_exceptions WHERE NOT (login = ANY($1::text[]))',[wanted.map(item=>item.login)]);
 for(const {login,allowed} of wanted)await pool.query('INSERT INTO session_limit_exceptions(login,max_sessions) VALUES($1,$2) ON CONFLICT(login) DO UPDATE SET max_sessions=EXCLUDED.max_sessions',[login,allowed]);
}

// Force close from User Sessions (one row per user) ends every current sign-in of that user in that application, or a
// person signed in on two devices would stay in on the other. The administrator's own sign-in is never among them.
export async function userSessionsToClose(pool,sessionId,currentToken=''){
 const {rows}=await pool.query(`SELECT s.session_public_id AS id FROM auth_sessions s
  JOIN auth_sessions chosen ON chosen.session_public_id=$1
  WHERE s.token::text<>$2 AND (s.session_public_id=$1 OR (COALESCE(trim(chosen.login_name),'')<>''
   AND lower(trim(s.login_name))=lower(trim(chosen.login_name))
   AND COALESCE(NULLIF(s.permissions->>'application',''),'BDMS')=COALESCE(NULLIF(chosen.permissions->>'application',''),'BDMS')
   AND EXISTS(SELECT 1 FROM user_current_sessions c WHERE c.session_id=s.session_public_id)))`,[sessionId,String(currentToken||'')]);
 return rows.map(row=>row.id);
}

// Return one row per account while retaining the current browser's action target.
export function groupCurrentUserSessions(rows,currentToken){
 const accounts=new Map();
 for(const row of rows){
  const key=String(row.login||'').trim().toLowerCase()||row.sessionId;
  const previous=accounts.get(key);
  if(!previous){accounts.set(key,{...row});continue;}
  const latest=new Date(row.lastSeenAt||row.createdAt)>new Date(previous.lastSeenAt||previous.createdAt)?row.lastSeenAt:previous.lastSeenAt;
  const representative=row.token===currentToken?row:previous.token===currentToken?previous:new Date(row.createdAt)>new Date(previous.createdAt)?row:previous;
  accounts.set(key,{...representative,lastSeenAt:latest});
 }
 return [...accounts.values()];
}
