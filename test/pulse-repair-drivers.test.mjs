import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {repairDriverEquipment,redeemRepairDrivers} from '../pulse-repair-drivers.mjs';
import {buildDepartmentReports} from '../department-reports.mjs';
import {readReportMasters} from '../src/read-report-masters.mjs';
import {assertDeletionSql,protectDeletionPool} from '../deletion-approval.mjs';

const repairDriverSchema=readFileSync(new URL('../server.mjs',import.meta.url),'utf8')
  .match(/CREATE TABLE IF NOT EXISTS repair_driver_grants [^;]+/)[0];
const equipment=[{id:17,door:'V-775',site:'Sasti OC',logbookDriverName:'Oracle',driverName:'Master'}];
const closed={door:'V-775',site:'Sasti OC',driverName:'Saved',closedAt:'2025-01-01 10:00'};
function names(equipmentRecords){
  const report=buildDepartmentReports({equipmentRecords,requests:[closed,{...closed,closedAt:'2024-01-03 12:00'},
    {...closed,door:'V-999',pulseIIRepairDriver:'Stale'}]}).find(r=>r.title==='Turn Around Time for Repair');
  const column=report.columns.find(c=>c.label==='Current / Latest Driver');
  return report.rows.map(column.value);
}
test('all old repairs get the same current driver, without saved or Oracle fallback',()=>{
  assert.deepEqual(names(equipment),['—','—','—']);
  const fleet=[{...equipment[0],pulseIIRepairDriver:'Ravi'}];
  assert.deepEqual(names(fleet),['Ravi','Ravi','—']);
  assert.deepEqual(names([...fleet,{...fleet[0],id:18}]),['—','—','—']);
});

function endpoint(handler){
  return async(_url,{body})=>{
    let status=200,value;
    const res={set(){},status(n){status=n;return this;},end(){},json(data){value=data;}};
    await handler({body:JSON.parse(body)},res,error=>{throw error;});
    return {ok:status===200,status,json:async()=>value};
  };
}
test('temporary failures retry once with a fresh grant and identical scope, denials fail closed',async()=>{
  for(const failure of [503,'timeout',403,401,'outage']){
    const scopes=[],grants=[],urls=[];
    const pool={query:async(sql,args)=>scopes.push(args[1])};
    const result=await repairDriverEquipment(pool,equipment,['Sasti OC'],async(url,args)=>{
      urls.push(url);
      grants.push(JSON.parse(args.body).grant);
      if(failure==='outage')return {ok:false,status:503};
      if(grants.length===1){
        if(failure==='timeout')throw new DOMException('timeout','TimeoutError');
        return {ok:false,status:failure};
      }
      return {ok:true,json:async()=>[{id:'17',name:'Ravi'}]};
    });
    const attempts=[401,403].includes(failure)?1:2;
    assert.equal(grants.length,attempts);
    assert.equal(new Set(grants).size,attempts);
    assert.equal(new Set(scopes).size,1);
    assert.equal(scopes.length,attempts);
    assert.equal(new Set(urls).size,1);
    const recovered=failure===503||failure==='timeout';
    assert.equal(Boolean(result.warning),!recovered);
    assert.deepEqual(names(result.records),recovered?['Ravi','Ravi','—']:['—','—','—']);
  }
});
test('slow full-fleet reads continue within a limit and stop when the report closes',async()=>{
  const params=new URLSearchParams('repairDrivers=1');
  const controller=new AbortController();
  const options={signal:controller.signal};
  const pending={status:202,ok:true,json:async()=>({repairDriversPending:true})};
  const done={status:200,ok:true,json:async()=>({equipmentRecords:equipment,transferRecords:[]})};
  const urls=[];
  const result=await readReportMasters(params,options,async url=>{
    urls.push(url);
    return urls.length===1?{status:504}:url.includes('waitForRepairDrivers')?pending:done;
  });
  assert.equal(urls.length,4);
  assert.equal(result.equipmentRecords,equipment);
  assert.equal(urls.at(-1),'/api/reports/master-data?repairDrivers=1');
  await assert.rejects(readReportMasters(params,options,async()=>{controller.abort();return pending;}),{name:'AbortError'});
  const timed=await repairDriverEquipment({query:async()=>{}},equipment,null,async()=>{throw new DOMException('timeout','TimeoutError')});
  assert.equal(timed.timedOut,true);
  assert.deepEqual(names(timed.records),['—','—','—']);
});
test('grant is single use and scopes the response to linked equipment and allowed sites',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(repairDriverSchema);
  const pool=protectDeletionPool(db);
  await db.exec(`INSERT INTO repair_driver_grants VALUES ('expired','{}',now()-interval '1 minute'),('other','{}',now()+interval '5 minutes')`);
  const redeem=endpoint(redeemRepairDrivers(pool));
  let scope,replay;
  const result=await repairDriverEquipment(pool,equipment,['Sasti OC'],async(url,args)=>{
    scope=await (await redeem(url,args)).json();
    replay=await redeem(url,args);
    return {ok:true,json:async()=>[{id:'17',name:' Ravi '},{id:'18',name:'Other'}]};
  });
  assert.equal(result.warning,'');
  assert.deepEqual(scope,{ids:['17'],sites:['sasti ob']});
  assert.deepEqual((await pool.query('SELECT grant_hash FROM repair_driver_grants')).rows,[{grant_hash:'other'}]);
  for(const sql of ['DELETE FROM repair_driver_grants','TRUNCATE repair_driver_grants','DELETE FROM maintenance_requests'])
    assert.throws(()=>assertDeletionSql(sql),{status:403});
  assert.equal(replay.status,401);
  assert.deepEqual(names(result.records),['Ravi','Ravi','—']);
  const failed=await repairDriverEquipment(pool,result.records,null,async()=>({ok:false,status:503}));
  assert.match(failed.warning,/Pulse-II/);
  assert.deepEqual(names(failed.records),['—','—','—']);
});

const mis=new URL('../../caliber-mis/server/routes/pulse-repair-drivers.mjs',import.meta.url);
test('Pulse-II live card query and grant round trip on a local PostgreSQL fixture',{skip:!existsSync(mis)},async t=>{
  const {repairDriverHandler}=await import(mis);
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(repairDriverSchema+`;
    CREATE TABLE pulse_master_links(source_id text,local_id bigint,master_name text);
    INSERT INTO pulse_master_links VALUES ('17',81,'Equipment master');
    CREATE TABLE mis_log_books(id bigint,asset_id bigint,site text,book_type text,book_date date,deleted_at timestamp,data jsonb);
    INSERT INTO mis_log_books VALUES
      (1,81,'Sasti OC','vehicle','2024-01-01',NULL,'{"employeeName":"Older"}'),
      (2,81,'Sasti OC','vehicle','2025-02-01',NULL,'{"employeeName":"Ravi","bookShiftCode":"S3"}'),
      (3,81,'Sasti OC','vehicle','2025-02-01',NULL,'{"employeeName":"Late entry","bookShiftCode":"S1"}'),
      (4,81,'Sasti OC','vehicle','2025-02-02',now(),'{"employeeName":"Deleted"}'),
      (5,81,'Majri OC','vehicle','2025-02-03',NULL,'{"employeeName":"Other site"}'),
      (6,81,'Sasti OC','vehicle','2025-02-04',NULL,'{"employeeName":" "}');`);
  const pool=protectDeletionPool(db);
  const fetchImpl=endpoint(repairDriverHandler({pool:db,fetchImpl:endpoint(redeemRepairDrivers(pool))}));
  const result=await repairDriverEquipment(pool,equipment,null,fetchImpl);
  assert.equal(result.warning,'');
  assert.deepEqual(names(result.records),['Ravi','Ravi','—']);
});
