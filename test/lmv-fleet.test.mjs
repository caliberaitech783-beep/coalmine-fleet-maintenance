import test from 'node:test';
import assert from 'node:assert/strict';
import {REGION_DATA} from '../region-scope.mjs';
import {recordBelongsToSite} from '../site-location.mjs';
import {LMV_DEMO_SEED,lmvDemoRecords,seedLmvDemoRecords,lmvFleetSnapshot,lmvCounts,lmvRowsForMode,lmvSummaryRows} from '../lmv-fleet.mjs';
import {registerLmvFleet} from '../lmv-fleet-api.mjs';
import {fleetSectionExport} from '../src/dashboard-section-export.mjs';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

test('the lower-row Breakdown legend opens the LMV breakdown list by click or keyboard',async()=>{
  const React=(await import('react')).default;
  const {transformWithOxc}=await import('vite');
  const source=readFileSync(new URL('../src/lmv-fleet.jsx',import.meta.url),'utf8');
  const controls=source.slice(source.indexOf('export const LMV_MODES='),source.indexOf('const modeLabel=')).replaceAll('export ','');
  const compiled=(await transformWithOxc(controls,'lmv-controls.jsx',{jsx:{runtime:'classic'}})).code;
  const render=new Function('React','lmvCounts',`${compiled};return LmvFleetControls;`)(React,lmvCounts);
  const selections=[];
  const tree=render({records:[],loaded:true,onInspect:selection=>selections.push(selection)});
  const find=node=>Array.isArray(node)?node.map(find).find(Boolean):React.isValidElement(node)?node.props['aria-label']==='View LMV breakdown vehicles'?node:find(node.props.children):null;
  const legend=find(tree);
  assert.ok(legend);
  legend.props.onClick();
  for(const key of ['Enter',' ']){let prevented=false;legend.props.onKeyDown({key,preventDefault(){prevented=true;}});assert.equal(prevented,true);}
  assert.deepEqual(selections,[{mode:'breakdown'},{mode:'breakdown'},{mode:'breakdown'}]);
});

test('LMV route and one-time demo seed are wired into the application',()=>{
  const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
  assert.match(server,/await seedLmvDemoRecords\(client\)/);
  // The background snapshot on the fleet lane and the revision/ETag helpers are what keep a burst
  // of dashboard polls down to one fleet read, so the wiring that supplies them is pinned here too.
  assert.match(server,/const lmvFleetSnapshot=registerLmvFleet\(app,\{pool,requireSession,currentDashboardAuthorization,currentDataRevisions,privateVersionEtag,sendPrivateNotModified,snapshotPool:fleetReadPool,lane:fleetSnapshotLane\}\)/);
});

test('LMV header Breakdown adds displayed non-OEM balance and OEM without changing report counts',async()=>{
  const React=(await import('react')).default;
  const {transformWithOxc}=await import('vite');
  const source=readFileSync(new URL('../src/lmv-fleet.jsx',import.meta.url),'utf8');
  const controls=source.slice(source.indexOf('export const LMV_MODES='),source.indexOf('const modeLabel=')).replaceAll('export ','');
  const compiled=(await transformWithOxc(controls,'lmv-controls.jsx',{jsx:{runtime:'classic'}})).code;
  const render=new Function('React','lmvCounts',`${compiled};return LmvFleetControls;`)(React,lmvCounts);
  const records=Array.from({length:97},(_,id)=>({id,lmvRoadStatus:'offroad',lmvOemBreakdown:id<14}));
  const before=structuredClone(records);
  const selections=[];
  const tree=render({records,loaded:true,onInspect:selection=>selections.push(selection)});
  const find=(node,label)=>Array.isArray(node)?node.map(child=>find(child,label)).find(Boolean):React.isValidElement(node)?node.props['aria-label']===label?node:find(node.props.children,label):null;
  assert.equal(find(tree,'View BD Balance LMV records').props.children,83);
  find(tree,'View BD Balance LMV records').props.onClick();
  assert.deepEqual(selections,[{mode:'balance',excludeOem:true}]);
  assert.equal(find(tree,'View OEM BD LMV records').props.children,14);
  assert.equal(find(tree,'View Breakdown LMV records').props.children,83+14);
  assert.equal(lmvCounts(records).breakdown,97,'site charts and reports retain their existing calculation');
  assert.deepEqual(records,before);
});

test('real PostgreSQL-compatible SQL stores forty demos once and does not recreate deleted samples',async()=>{
  const db=new PGlite();
  try {
    await db.exec('CREATE TABLE app_metadata(key TEXT PRIMARY KEY,value TEXT,updated_at TIMESTAMPTZ); CREATE TABLE master_records(id BIGSERIAL PRIMARY KEY,master_name TEXT,record_data JSONB)');
    assert.equal(await seedLmvDemoRecords(db),40);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM master_records')).rows[0].count,40);
    await db.query("DELETE FROM master_records WHERE record_data->>'door'=$1",[lmvDemoRecords()[0].door]);
    assert.equal(await seedLmvDemoRecords(db),0);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM master_records')).rows[0].count,39);
  }finally{await db.close();}
});

test('forty unique labelled demo LMVs cover every site with five varied sample states',()=>{
  const records=lmvDemoRecords();
  assert.equal(records.length,40);
  assert.equal(new Set(records.map(record=>record.door)).size,40);
  for(const site of REGION_DATA.flatMap(region=>region.sites)){
    const rows=lmvFleetSnapshot(records.filter(record=>recordBelongsToSite(record,site)));
    assert.deepEqual(lmvCounts(rows),{total:5,onroad:2,idle:1,unknown:0,breakdown:2,oem:1,balance:2,bdPercent:40,demo:5});
    assert.ok(rows.every(record=>record.demo===true&&record.door.startsWith('DEMO-LMV-')));
  }
});

test('demo seeding is durable, idempotent and touches no maintenance requests',async()=>{
  const writes=[];let seeded=false;
  const client={async query(sql,args){writes.push({sql,args});if(sql.startsWith('SELECT'))return {rows:seeded?[{value:'true'}]:[]};if(sql.startsWith('INSERT INTO app_metadata'))seeded=true;return {rows:[]};}};
  assert.equal(await seedLmvDemoRecords(client),40);
  assert.equal(await seedLmvDemoRecords(client),0);
  assert.equal(writes.filter(call=>call.sql.includes('INSERT INTO master_records')).length,40);
  assert.ok(writes.every(call=>!call.sql.includes('maintenance_requests')));
  assert.deepEqual(writes.at(-1).args,[LMV_DEMO_SEED]);
});

test('LMV breakdowns resolve the request form door alongside legacy IDs and registrations',()=>{
  const asset={fleetSource:'LMV master',equipmentName:'LMV12 - MH34AB1234',door:'9988',registrationNumber:'MH34AB1234',currentLocation:'Mine'};
  const request={equipmentGroup:'LMV',site:'Mine',status:'Accepted',door:asset.equipmentName,oemResponsibility:'OEM'};
  const rows=lmvFleetSnapshot([asset],[request,{...request,door:asset.door}]);
  assert.equal(lmvCounts(rows).breakdown,1);
  assert.equal(lmvCounts(rows).oem,1);
  assert.equal(lmvRowsForMode(rows,'breakdown')[0].door,asset.door);
  for(const door of [asset.equipmentName,asset.door,asset.registrationNumber]){
    assert.equal(lmvCounts(lmvFleetSnapshot([asset],[{...request,door}])).breakdown,1);
  }
  assert.equal(lmvCounts(lmvFleetSnapshot([asset],[{...request,site:'Elsewhere'}])).breakdown,0);
  assert.equal(lmvCounts(lmvFleetSnapshot([asset,{...asset,door:'9999'}],[request])).unknown,2);
  assert.equal(lmvCounts(lmvFleetSnapshot([{...asset,chassisNo:'CH1'}],[{...request,chassis:'CH2'}])).unknown,1);
});

test('live LMVs follow open, running, idle and closed requests with explicit OEM precedence',()=>{
  const records=[{id:1,door:'REAL-1',currentLocation:'Sasti OC',chassisNo:'CH-1'}];
  const request={ref:'R1',door:'REAL-1',site:'Sasti OC',chassis:'CH-1',status:'In progress',oemResponsibility:'OEM'};
  let rows=lmvFleetSnapshot(records,[request]);
  assert.equal(rows[0].lmvRoadStatus,'offroad');assert.equal(rows[0].lmvOemBreakdown,true);
  assert.equal(lmvFleetSnapshot(records,[{...request,status:'Running BD'}])[0].lmvRoadStatus,'onroad');
  assert.equal(lmvFleetSnapshot(records,[{...request,status:'Idle'}])[0].lmvRoadStatus,'idle');
  assert.equal(lmvFleetSnapshot(records,[{...request,status:'Closed'}])[0].lmvRoadStatus,'onroad');
  assert.equal(lmvFleetSnapshot(records,[{...request,oemResponsibility:'NON OEM',delayedReason:'OEM spares'}])[0].lmvOemBreakdown,false);
});

test('a demo active request overrides its sample status and ambiguous identities need review',()=>{
  const sample=lmvDemoRecords()[0];
  assert.equal(lmvFleetSnapshot([sample],[{door:sample.door,site:sample.currentLocation,status:'In progress'}])[0].lmvRoadStatus,'offroad');
  const duplicate=[{door:'SAME',currentLocation:'Sasti OC'},{door:'SAME',currentLocation:'Sasti OC'}];
  const rows=lmvFleetSnapshot(duplicate,[{door:'SAME',site:'Sasti OC',status:'In progress'}]);
  assert.equal(lmvCounts(rows).unknown,2);
  assert.equal(lmvCounts(rows).breakdown,0);
});

test('each LMV mode reconciles and percentages use physical LMVs rather than case counts',()=>{
  const rows=lmvFleetSnapshot(lmvDemoRecords());
  assert.equal(lmvRowsForMode(rows,'total').length,40);
  assert.equal(lmvRowsForMode(rows,'breakdown').length,16);
  assert.equal(lmvRowsForMode(rows,'oem').length,8);
  assert.equal(lmvRowsForMode(rows,'balance').length,16);
  assert.equal(lmvRowsForMode(rows,'onroad').length,16);
  assert.equal(lmvRowsForMode(rows,'idle').length,8);
  assert.equal(lmvCounts([]).bdPercent,0);
  const summary=lmvSummaryRows(rows);
  assert.equal(summary.find(row=>row.name==='WCL total').total,25);
  assert.equal(summary.find(row=>row.name==='NCL total').total,15);
  assert.equal(summary.at(-1).breakdown,16);
  assert.equal(summary.at(-1).bdPercent,40);
});

function setupApi({authorization,records=lmvDemoRecords(),requests=[],dedicated=false}) {
  let handler;const queries=[];
  const client={async query(sql){queries.push(sql);return {rows:sql.includes('FROM master_records')?records.map((record,index)=>({id:index+1,record_data:record})):requests};}};
  registerLmvFleet({get(_path,_auth,callback){handler=callback;}},{requireSession(){},currentDashboardAuthorization:async(_session,readClient)=>{assert.equal(readClient,client);return authorization;},pool:dedicated?{query(){assert.fail('LMV must not queue on the saturated shared pool');}}:client,snapshotPool:client});
  const res={code:200,set(){},vary(){},status(code){this.code=code;return this;},json(data){this.data=data;return this;}};
  return {queries,res,async run(){await handler({session:{},...(dedicated?{dashboardReadPool:client}:{})},res,error=>{throw error;});return res;}};
}

test('LMV authorization and all fleet reads use the protected fleet lane',async()=>{
  const api=setupApi({authorization:{session:{role:'normal',assignedRole:'MIS User'},user:{site:'Majri OC'}},dedicated:true});
  assert.equal((await api.run()).code,200);
  assert.equal(api.queries.length,3);
  const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
  assert.match(server,/req\.path==='\/api\/lmv-fleet'/);
});

test('NCL LMV breakdowns reconcile across site spellings without mixing East, West or WCL',async()=>{
  const sites=['Jayant OC','Dudhichua OC','Dudhichua East OC','Sasti OC'];
  const records=['Jayant O.C.','Dhudhichua West OC','Dudhichua OB East','Sasti OC']
    .map((currentLocation,i)=>({currentLocation,door:'LMV-'+i,group:'LMV'}));
  const requests=sites.map((site,i)=>({site,door:records[i].door,equipmentGroup:'LMV',status:'Open'}));
  const authorization={session:{role:'super',permissions:{adminLevel:'Manager'}},user:{managerRegion:'NCL'}};
  const {data}=await setupApi({authorization,records,requests}).run();
  assert.equal(lmvCounts(data.records).total,3);
  assert.equal(lmvSummaryRows(data.records).find(row=>row.name==='NCL total').breakdown,3);
  for(const [i,site] of sites.slice(0,3).entries()){
    const scoped=await setupApi({authorization:{session:{role:'normal',assignedRole:'MIS User'},user:{site}},records,requests}).run();
    assert.equal(scoped.data.records.length,1);
    assert.deepEqual(lmvRowsForMode(scoped.data.records,'breakdown').map(row=>row.door),[records[i].door]);
  }
});

test('LMV API uses current authorization and limits records to assigned sites',async()=>{
  const api=setupApi({authorization:{session:{role:'normal',assignedRole:'MIS User'},user:{site:'Majri OC'}}});
  const res=await api.run();
  assert.equal(res.code,200);assert.equal(res.data.records.length,5);
  assert.ok(res.data.records.every(record=>recordBelongsToSite(record,'Majri OC')));
  assert.ok(res.data.records.every(record=>!('ref' in record)),'case references never cross a scope boundary');
});

test('LMV API denies missing identities, unsupported roles and unassigned sites before reading fleet',async()=>{
  for(const [authorization,code] of [[null,401],[{session:{role:'normal',assignedRole:'Unknown'},user:{}},403],[{session:{role:'normal',assignedRole:'MIS User'},user:{}},409]]){
    const api=setupApi({authorization});assert.equal((await api.run()).code,code);assert.equal(api.queries.length,0);
  }
});

test('reports-only administrators can read scoped LMV reports without dashboard permission',async()=>{
  const api=setupApi({authorization:{session:{role:'super',permissions:{adminLevel:'Admin',tabAccess:['Reports'],mobileTabAccess:[],dashboardAccess:[]}},user:{}}});
  assert.equal((await api.run()).data.records.length,40);
});

test('Total Fleet exports include separate LMV counts and a combined fleet column',()=>{
  const lmv={total:5,breakdown:2,oem:1,onroad:2,idle:1};
  const site={name:'Sasti OC',equipment:10,vehicles:20,total:30,breakdown:{total:3,equipment:1,vehicles:2},lmv};
  const table=fleetSectionExport({regions:[{...site,code:'WCL',sites:[site]}],totals:site});
  const value=label=>table.columns.find(column=>column.label===label).value(table.rows.at(-1));
  assert.equal(value('Other vehicles / Total LMV'),5);
  assert.equal(value('LMV BD'),2);
  assert.equal(value('LMV BD (%)'),'40.0');
  assert.equal(value('Combined fleet including LMV'),35);
});

// One registration, many callers: the dashboard pool has three connections for the whole site,
// so what matters is how many fleet reads a burst of polls actually costs.
function setupSharedApi({records=lmvDemoRecords(),requests=[]}={}) {
  let handler;const queries=[];const state={revision:'r1'};
  const client={async query(sql){queries.push(sql);return {rows:sql.includes('FROM master_records')?records.map((record,index)=>({id:index+1,record_data:record})):requests};}};
  const fleet=registerLmvFleet({get(_path,_auth,callback){handler=callback;}},{
    pool:client,requireSession(){},
    currentDashboardAuthorization:async(session,readClient)=>{assert.equal(readClient,client);return session.authorization;},
    currentDataRevisions:async()=>({'request-feed':state.revision,'master-data':state.revision}),
    privateVersionEtag:(namespace,revisions,scope)=>`"${namespace}:${JSON.stringify(revisions)}:${JSON.stringify(scope)}"`,
    sendPrivateNotModified(req,res,etag){
      if(req.get('If-None-Match')!==etag)return false;
      res.set('ETag',etag);res.status(304).end();return true;
    },
  });
  const call=async(authorization,ifNoneMatch='')=>{
    const headers=ifNoneMatch?{'if-none-match':ifNoneMatch}:{};
    const req={session:{authorization},dashboardReadPool:client,get:name=>headers[name.toLowerCase()]};
    const res={code:200,headers:{},ended:false,data:undefined,
      set(name,value){this.headers[String(name).toLowerCase()]=value;return this;},
      vary(){return this;},status(code){this.code=code;return this;},
      end(){this.ended=true;return this;},json(data){this.data=data;return this;}};
    await handler(req,res,error=>{throw error;});
    return res;
  };
  return {queries,call,state,fleet};
}

const misUser=site=>({session:{role:'normal',assignedRole:'MIS User'},user:{site}});

test('one LMV read answers every open dashboard until a write bumps its revision',async()=>{
  const api=setupSharedApi();
  const first=await api.call(misUser('Majri OC'));
  assert.equal(first.code,200);
  assert.equal(api.queries.length,3,'the first caller pays for the snapshot');
  const second=await api.call(misUser('Majri OC'));
  assert.equal(second.code,200);
  assert.equal(api.queries.length,3,'a later poll reuses it instead of queueing three more reads');
  assert.deepEqual(second.data.records,first.data.records);
  api.state.revision='r2';
  assert.equal((await api.call(misUser('Majri OC'))).code,200);
  assert.equal(api.queries.length,3,'a poll is answered from memory and never waits for a rebuild');
  await api.fleet.refresh();
  assert.equal(api.queries.length,6,'the background check reads a moved revision again');
  api.fleet.stop();
});

test('a shared LMV snapshot still limits every account to its own sites',async()=>{
  const api=setupSharedApi();
  const majri=await api.call(misUser('Majri OC'));
  const sasti=await api.call(misUser('Sasti OC'));
  assert.equal(api.queries.length,3,'both accounts are answered by one read');
  assert.ok(majri.data.records.length>0&&sasti.data.records.length>0);
  assert.ok(majri.data.records.every(record=>recordBelongsToSite(record,'Majri OC')));
  assert.ok(sasti.data.records.every(record=>recordBelongsToSite(record,'Sasti OC')));
  const sastiDoors=new Set(sasti.data.records.map(record=>record.door));
  assert.ok(majri.data.records.every(record=>!sastiDoors.has(record.door)),'a cached snapshot never widens a scope');
  assert.ok([...majri.data.records,...sasti.data.records].every(record=>!('ref' in record)));
});

test('an unchanged LMV snapshot revalidates as 304 without reading the fleet again',async()=>{
  const api=setupSharedApi();
  const first=await api.call(misUser('Majri OC'));
  const etag=first.headers.etag;
  assert.ok(etag,'a 200 carries the ETag the next poll revalidates with');
  const repeat=await api.call(misUser('Majri OC'),etag);
  assert.equal(repeat.code,304);
  assert.equal(repeat.data,undefined,'a 304 sends no body');
  assert.equal(api.queries.length,3,'revalidation never re-reads the fleet');
  const other=await api.call(misUser('Sasti OC'));
  assert.notEqual(other.headers.etag,etag,"another account's ETag can never satisfy this one's revalidation");
  assert.equal((await api.call(misUser('Majri OC'),other.headers.etag)).code,200,'a mismatched ETag is answered in full');
});

test('the live fleet index serves the LMV read instead of scanning every case',async()=>{
  const api=readFileSync(new URL('../lmv-fleet-api.mjs',import.meta.url),'utf8');
  const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
  const predicate="archived_at IS NULL AND (lower(trim(status))<>'closed' OR vehicle_idle=TRUE)";
  assert.ok(api.includes(`WHERE ${predicate}`),'the LMV read still uses the predicate the index is built for');
  const marker='CREATE INDEX CONCURRENTLY IF NOT EXISTS maintenance_requests_live_fleet_idx';
  const tail=server.slice(server.indexOf(marker));
  const definition=tail.slice(0,tail.indexOf('`'));
  assert.equal(definition.replace(/\s+/g,' ').includes(predicate.replace(/\s+/g,' ')
    .replace("lower(trim(status))<>'closed'","lower(trim(status)) <> 'closed'")
    .replace('vehicle_idle=TRUE','vehicle_idle = TRUE')),true,'the index predicate matches the read');
  const db=new PGlite();
  try {
    await db.exec(`CREATE TABLE maintenance_requests(id BIGSERIAL PRIMARY KEY,reference TEXT,site TEXT,
      status TEXT,vehicle_idle BOOLEAN NOT NULL DEFAULT FALSE,archived_at TIMESTAMPTZ)`);
    await db.exec(`INSERT INTO maintenance_requests (reference,site,status,vehicle_idle)
      SELECT 'BD-'||g,'Majri OC',CASE WHEN g%1000=0 THEN 'In progress' ELSE 'Closed' END,FALSE
      FROM generate_series(1,20000) g`);
    await db.exec(definition.replace('CONCURRENTLY ',''));
    await db.exec('ANALYZE maintenance_requests');
    const plan=(await db.query(`EXPLAIN SELECT reference FROM maintenance_requests WHERE ${predicate}`))
      .rows.map(row=>row['QUERY PLAN']).join('\n');
    assert.match(plan,/maintenance_requests_live_fleet_idx/);
    assert.doesNotMatch(plan,/Seq Scan/);
  } finally { await db.close(); }
});
