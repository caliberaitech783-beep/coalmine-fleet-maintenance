// Pulse-II keeps its own copy of the whole breakdown list. Until 29 Dec 2026 it asked for the whole
// list every few minutes (47,000 rows; one read kept Pulse busy for 20 to 40 s and slowed every
// sign-in, which HR Pulse, Diesel and Pulse-II all go through). This read sends only the rows that
// changed since the caller's last read.
//
// How a changed row is found without a new column or trigger: PostgreSQL stamps every row version
// with the number of the transaction that wrote it (xmin). The answer carries a cursor, the oldest
// transaction still running when it was read; every transaction below it is finished and was seen.
// The next read asks for rows written by transactions at or above that cursor, so a slow
// transaction that commits late is never missed. Rows of other tables that show inside a breakdown
// (first-trip acceptances, daily remarks) are followed the same way (`followed`).
//
// What this cannot see, and how the caller still stays exact:
//  - a deleted breakdown: the answer carries the number of rows the caller should hold (`total`);
//    the caller compares it after applying the changes and reads the whole list when they differ;
//  - a change of the masters that shape a row (`revisionKey`): it is part of the cursor, and a
//    cursor made under another revision is answered with the whole list.
// A changed row the caller must no longer hold (archived, or not visible to it) is named in `removed`.
const DIGITS=/^\d{1,20}$/;
const TOO_OLD=1_000_000_000n;
const XID_SPAN=4_294_967_296n;

/** The 32-bit transaction number of a cursor, or null when the cursor cannot be used. */
export function usableCursor(since,current){
  const [from,fromRevision='']=String(since??'').split('.');
  const [now,revision='']=String(current??'').split('.');
  if(!DIGITS.test(from)||!DIGITS.test(now)||fromRevision!==revision)return null;
  const start=BigInt(from),end=BigInt(now);
  if(start>end||end-start>TOO_OLD)return null;
  const xid=start%XID_SPAN;
  // 0, 1 and 2 are PostgreSQL's reserved transaction numbers.
  return xid<3n?null:xid.toString();
}

const SLIM=`reference AS ref,owner_name AS owner,site,status,archived_at AS "archivedAt",
  to_char(created_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD HH24:MI:SS') AS "createdAt",
  to_char(verified_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD HH24:MI:SS') AS "verifiedAt"`;
const FOLLOWED=[
  {table:'production_first_trip_acceptances',reference:'request_reference'},
];

// prepare(rows,client): what the caller's ordinary list does to rows after reading them.
// visible(rows): the rows of those the caller may hold. Both default to "as read".
export function createBreakdownChangesReader({pool,projection,prepare=async rows=>rows,visible=rows=>rows,followed=FOLLOWED,revisionKey=null}){
  const table='maintenance_requests',order='ORDER BY created_at DESC';
  const changedElsewhere=followed.map(({table:other,reference})=>`OR reference IN (SELECT ${reference} FROM ${other} WHERE age(xmin)<=age($1::xid))`).join('\n');
  return async function readBreakdownChanges({since=null}={}){
    const client=await pool.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const head=(await client.query(`SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin,
        ${revisionKey?'(SELECT revision::text FROM data_revisions WHERE revision_key=$1)':'NULL'} AS revision`,revisionKey?[revisionKey]:[])).rows[0];
      const cursor=revisionKey?`${head.xmin}.${head.revision??'0'}`:head.xmin;
      const from=usableCursor(since,cursor);
      let rows,removed=[],total;
      if(from){
        const changed=(await client.query(`SELECT ${projection} FROM ${table} WHERE age(xmin)<=age($1::xid)\n${changedElsewhere}\n${order}`,[from])).rows;
        rows=visible(await prepare(changed.filter(row=>!row.archivedAt),client));
        const kept=new Set(rows.map(row=>row.ref));
        removed=changed.map(row=>row.ref).filter(ref=>!kept.has(ref));
        total=visible((await client.query(`SELECT ${SLIM} FROM ${table} WHERE archived_at IS NULL`)).rows).length;
      }else{
        rows=visible(await prepare((await client.query(`SELECT ${projection} FROM ${table} WHERE archived_at IS NULL ${order}`)).rows,client));
        total=rows.length;
      }
      await client.query('COMMIT');
      return {cursor,total,full:!from,removed,rows};
    }catch(error){
      await client.query('ROLLBACK').catch(()=>{});
      throw error;
    }finally{client.release();}
  };
}
