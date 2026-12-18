// The shared ("operational") pool's statement time limit.
//
// Until 18 Dec 2026 this pool had no limit, unlike the dashboard (15 s) and fleet (30 s) pools,
// so one slow statement held one of its ten connections for as long as it ran while every other
// request queued behind it (0 idle / 30-220 waiting on 18 Dec, pulse.cmll.in answering HTTP 504).
// PostgreSQL now cancels such a statement (SQLSTATE 57014). The error handler already answers
// class 57 with a 503 and Retry-After, and the cancellation is logged as a slow_database_query
// event with errorCode 57014, which names the statement to fix.
//
// The limit is per statement, not per transaction or per connection: a job made of many short
// statements is unaffected, and so is a connection that is held idle (an advisory lock, LISTEN).
// A transaction that needs longer sets its own limit with SET LOCAL statement_timeout, as the
// archive, deletion, storage-analysis and report-audit jobs already do.

export const DEFAULT_STATEMENT_TIMEOUT_MS=60000;
export const MINIMUM_STATEMENT_TIMEOUT_MS=5000;

// DATABASE_STATEMENT_TIMEOUT_MS: unset or unreadable keeps the default, 0 turns the limit off,
// and anything shorter than five seconds is raised to five so a typing slip cannot cancel
// ordinary work.
export function statementTimeoutMs(value,fallback=DEFAULT_STATEMENT_TIMEOUT_MS){
  const text=String(value??'').trim();
  if(!text)return fallback;
  const number=Number(text);
  if(!Number.isFinite(number)||number<0)return fallback;
  if(number===0)return 0;
  return Math.max(MINIMUM_STATEMENT_TIMEOUT_MS,Math.round(number));
}

// node-postgres sends statement_timeout as a connection parameter, so it is the session default
// of every connection in the pool. Zero is left out: the server default (no limit) applies.
export function statementLimitOptions(timeoutMs){
  return timeoutMs>0?{statement_timeout:timeoutMs}:{};
}

// Runs work(client) on one connection with a different limit (0 = none), for statements that
// cannot run in a transaction and so cannot use SET LOCAL, such as CREATE INDEX CONCURRENTLY.
// The pool's own limit is restored before the connection goes back; a connection whose limit
// could not be restored, or whose work failed, is closed rather than reused.
export async function withStatementTimeout(pool,timeoutMs,work){
  const limit=Math.max(0,Math.trunc(Number(timeoutMs)||0));
  const client=await pool.connect();
  let broken=false;
  try{
    await client.query(`SET statement_timeout TO ${limit}`);
    return await work(client);
  }catch(error){
    broken=true;
    throw error;
  }finally{
    if(!broken)await client.query('RESET statement_timeout').catch(()=>{broken=true;});
    client.release(broken||undefined);
  }
}
