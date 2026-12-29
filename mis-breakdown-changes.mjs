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
//  - a change of the master records that shape a row (`shapedBy`, the equipment whose door number
//    is written on each breakdown): how many there are is part of the cursor, and a cursor made
//    with another number, or any such record written since the cursor, is answered with the whole list.
// A changed row the caller must no longer hold (archived, or not visible to it) is named in `removed`.
//
// The whole list (`whole`) is read by the caller's ordinary reader, after the cursor is taken and
// outside this read's transaction, so it can be the list Pulse already keeps for its own screens.
// (The first release read it afresh inside the transaction: 25 to 50 s with daily remarks, past the
// gateway's 30 s; and it used the master-data revision, which any user or transfer change moves.)
const DIGITS=/^\d{1,20}$/;
const TOO_OLD=1_000_000_000n;
const XID_SPAN=4_294_967_296n;

/** The 32-bit transaction number of a cursor, or null when the cursor cannot be used. */
export function usableCursor(since,current){
  const [from,fromShape='']=String(since??'').split('.');
  const [now,shape='']=String(current??'').split('.');
  if(!DIGITS.test(from)||!DIGITS.test(now)||fromShape!==shape)return null;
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
// whole(): the caller's whole list, already prepared. Default: read here.
// shapedBy: {table,where} the master records that shape a row.
export function createBreakdownChangesReader({pool,projection,prepare=async rows=>rows,visible=rows=>rows,followed=FOLLOWED,whole=null,shapedBy=null}){
  const table='maintenance_requests',order='ORDER BY created_at DESC';
  const changedElsewhere=followed.map(({table:other,reference})=>`OR reference IN (SELECT ${reference} FROM ${other} WHERE age(xmin)<=age($1::xid))`).join('\n');
  const shape=shapedBy?`(SELECT count(*) FROM ${shapedBy.table} WHERE ${shapedBy.where})::text`:'NULL';
  return async function readBreakdownChanges({since=null}={}){
    const client=await pool.connect();
    let cursor,answer=null;
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const head=(await client.query(`SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin,${shape} AS shape`)).rows[0];
      cursor=shapedBy?`${head.xmin}.${head.shape}`:head.xmin;
      let from=usableCursor(since,cursor);
      if(from&&shapedBy&&(await client.query(`SELECT EXISTS(SELECT 1 FROM ${shapedBy.table} WHERE (${shapedBy.where}) AND age(xmin)<=age($1::xid)) AS changed`,[from])).rows[0].changed)from=null;
      if(from){
        const changed=(await client.query(`SELECT ${projection} FROM ${table} WHERE age(xmin)<=age($1::xid)\n${changedElsewhere}\n${order}`,[from])).rows;
        const rows=visible(await prepare(changed.filter(row=>!row.archivedAt),client));
        const kept=new Set(rows.map(row=>row.ref));
        const removed=changed.map(row=>row.ref).filter(ref=>!kept.has(ref));
        const total=visible((await client.query(`SELECT ${SLIM} FROM ${table} WHERE archived_at IS NULL`)).rows).length;
        answer={cursor,total,full:false,removed,rows};
      }else if(!whole){
        const rows=visible(await prepare((await client.query(`SELECT ${projection} FROM ${table} WHERE archived_at IS NULL ${order}`)).rows,client));
        answer={cursor,total:rows.length,full:true,removed:[],rows};
      }
      await client.query('COMMIT');
    }catch(error){
      await client.query('ROLLBACK').catch(()=>{});
      throw error;
    }finally{client.release();}
    if(answer)return answer;
    // The cursor was taken first, so a change made while the whole list is read comes with the next read.
    const rows=visible(await whole());
    return {cursor,total:rows.length,full:true,removed:[],rows};
  };
}
