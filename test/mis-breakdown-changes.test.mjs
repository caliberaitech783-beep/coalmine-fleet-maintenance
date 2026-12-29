import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {createBreakdownChangesReader,usableCursor} from '../mis-breakdown-changes.mjs';

const projection=`archived_at AS "archivedAt",reference AS ref,status,
  (SELECT pfta.production_first_trip_by FROM production_first_trip_acceptances pfta WHERE pfta.request_reference=maintenance_requests.reference) AS "productionFirstTripBy"`;

async function setup(t){
  const db=new PGlite();t.after(()=>db.close());
  await db.exec(`CREATE TABLE maintenance_requests(id BIGSERIAL PRIMARY KEY,reference TEXT UNIQUE,status TEXT DEFAULT 'Open',owner_name TEXT DEFAULT '',site TEXT DEFAULT '',verified_at TIMESTAMPTZ,archived_at TIMESTAMPTZ,created_at TIMESTAMPTZ DEFAULT clock_timestamp());
    CREATE TABLE production_first_trip_acceptances(request_reference TEXT PRIMARY KEY,production_first_trip_by TEXT);`);
  const pool={connect:async()=>({query:(sql,args)=>db.query(sql,args),release(){}})};
  return {db,read:createBreakdownChangesReader({pool,projection})};
}
// What Pulse-II does with an answer: replace or add each row, drop archived ones.
function apply(copy,answer){
  if(answer.full)return new Map(answer.rows.map(row=>[row.ref,row]));
  for(const ref of answer.removed)copy.delete(ref);
  for(const row of answer.rows)copy.set(row.ref,row);
  return copy;
}

test('a cursor is used only when it is a number at or below the current one and not ancient',()=>{
  assert.equal(usableCursor('750','760'),'750');
  assert.equal(usableCursor(String(2n**32n+50n),String(2n**32n+60n)),'50');
  assert.equal(usableCursor(null,'760'),null);
  assert.equal(usableCursor('abc','760'),null);
  assert.equal(usableCursor('800','760'),null);
  assert.equal(usableCursor('5',String(2_000_000_000n)),null);
  assert.equal(usableCursor(String(2n**32n+1n),String(2n**32n+60n)),null);
  // With the number of shaping master records in the cursor, a cursor made with another number is not used.
  assert.equal(usableCursor('750.7','760.7'),'750');
  assert.equal(usableCursor('750.7','760.8'),null);
  assert.equal(usableCursor('750','760.8'),null);
});

test('the first read is the whole live list; later reads carry only what changed, and the copy stays exact',async t=>{
  const {db,read}=await setup(t);
  for(const ref of ['BD1','BD2','BD3','BD4'])await db.query('INSERT INTO maintenance_requests(reference) VALUES($1)',[ref]);
  await db.query("UPDATE maintenance_requests SET archived_at=NOW() WHERE reference='BD4'");
  const first=await read();
  assert.equal(first.full,true);assert.equal(first.total,3);
  assert.deepEqual(first.rows.map(row=>row.ref).sort(),['BD1','BD2','BD3']);
  let copy=apply(new Map(),first);

  const quiet=await read({since:first.cursor});
  assert.equal(quiet.full,false);assert.deepEqual(quiet.rows,[]);assert.equal(quiet.total,3);

  await db.query("UPDATE maintenance_requests SET status='Closed' WHERE reference='BD2'");
  await db.query("INSERT INTO maintenance_requests(reference) VALUES('BD5')");
  await db.query("UPDATE maintenance_requests SET archived_at=NOW() WHERE reference='BD1'");
  await db.query("INSERT INTO production_first_trip_acceptances VALUES('BD3','Production head')");
  const second=await read({since:quiet.cursor});
  assert.equal(second.full,false);
  assert.deepEqual(second.rows.map(row=>row.ref).sort(),['BD2','BD3','BD5']);
  assert.deepEqual(second.removed,['BD1']);
  copy=apply(copy,second);
  assert.equal(copy.size,second.total);
  const whole=await read();
  assert.deepEqual([...copy.values()].sort((a,b)=>a.ref.localeCompare(b.ref)),whole.rows.sort((a,b)=>a.ref.localeCompare(b.ref)));
  assert.equal(copy.get('BD3').productionFirstTripBy,'Production head');

  // A row changed before the cursor is not sent again.
  const third=await read({since:second.cursor});
  assert.deepEqual(third.rows,[]);

  // A deleted row is not visible as a change: the count tells the caller to read the whole list.
  await db.query("DELETE FROM maintenance_requests WHERE reference='BD5'");
  const afterDelete=await read({since:third.cursor});
  copy=apply(copy,afterDelete);
  assert.notEqual(copy.size,afterDelete.total);

  // A cursor that cannot be used is answered with the whole list.
  assert.equal((await read({since:'not-a-cursor'})).full,true);
  assert.equal((await read({since:'99999999999'})).full,true);
});

test('the service account read shapes rows as its list does, hides what the login may not hold, and starts again when the equipment changes',async t=>{
  const {db}=await setup(t);
  await db.exec(`CREATE TABLE master_records(id BIGSERIAL PRIMARY KEY,master_name TEXT,record_data JSONB DEFAULT '{}');
    INSERT INTO master_records(master_name) VALUES('Equipment master'),('Users & employees');
    CREATE TABLE maintenance_daily_remarks(id BIGSERIAL PRIMARY KEY,request_reference TEXT,remark TEXT);`);
  const pool={connect:async()=>({query:(sql,args)=>db.query(sql,args),release(){}}),query:(sql,args)=>db.query(sql,args)};
  let wholeReads=0;
  const prepare=async(rows,client)=>{const {rows:remarks}=await client.query('SELECT request_reference,remark FROM maintenance_daily_remarks');return rows.map(row=>({...row,dailyRemarks:remarks.filter(item=>item.request_reference===row.ref).map(item=>item.remark)}));};
  const read=createBreakdownChangesReader({pool,projection,shapedBy:{table:'master_records',where:"master_name IN ('Equipment master','LMV master')"},
    followed:[{table:'production_first_trip_acceptances',reference:'request_reference'},{table:'maintenance_daily_remarks',reference:'request_reference'}],
    prepare,visible:rows=>rows.filter(row=>row.ref!=='HIDDEN'),
    // The list Pulse already keeps for its own screens, read outside the transaction.
    whole:async()=>{wholeReads++;return prepare((await pool.query(`SELECT ${projection} FROM maintenance_requests WHERE archived_at IS NULL ORDER BY created_at DESC`)).rows,pool);}});
  for(const ref of ['BD1','BD2','HIDDEN'])await db.query('INSERT INTO maintenance_requests(reference) VALUES($1)',[ref]);
  const first=await read();
  assert.equal(first.full,true);assert.equal(first.total,2);assert.match(first.cursor,/^\d+\.1$/);assert.equal(wholeReads,1);
  let copy=apply(new Map(),first);

  await db.query("INSERT INTO maintenance_daily_remarks(request_reference,remark) VALUES('BD2','Waiting for spares')");
  await db.query("UPDATE maintenance_requests SET status='Closed' WHERE reference='HIDDEN'");
  // A user record changes all day; it does not shape a breakdown and must not cost a whole read.
  await db.query("UPDATE master_records SET record_data='{\"login\":\"a\"}' WHERE master_name='Users & employees'");
  const second=await read({since:first.cursor});
  assert.equal(second.full,false);assert.equal(wholeReads,1);
  assert.deepEqual(second.rows.map(row=>row.ref),['BD2']);
  assert.deepEqual(second.rows[0].dailyRemarks,['Waiting for spares']);
  assert.deepEqual(second.removed,['HIDDEN']);
  copy=apply(copy,second);assert.equal(copy.size,second.total);

  // An equipment record changed (a door number): every row may read differently, so the whole list.
  await db.query("UPDATE master_records SET record_data='{\"doorNo\":\"V1\"}' WHERE master_name='Equipment master'");
  const third=await read({since:second.cursor});
  assert.equal(third.full,true);assert.equal(wholeReads,2);
  // One more or one fewer equipment record: the whole list too.
  await db.query("INSERT INTO master_records(master_name) VALUES('LMV master')");
  const fourth=await read({since:third.cursor});
  assert.equal(fourth.full,true);assert.match(fourth.cursor,/\.2$/);
  const fifth=await read({since:fourth.cursor});
  assert.equal(fifth.full,false);assert.deepEqual(fifth.rows,[]);
});
