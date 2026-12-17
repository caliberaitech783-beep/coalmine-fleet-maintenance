import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {
  DASHBOARD_HISTORY_OVERLAP_DAYS,DASHBOARD_LIVE_DAYS,dashboardFeedCutoffs,dashboardRequestQuery,shiftIsoDay,
} from '../dashboard-request-feed.mjs';
import {createSharedFeedResponses,sendSharedFeedJson} from '../shared-feed-response.mjs';
import {jsonEntityTag,requestEtagMatches} from '../response-etag.mjs';
import * as scope from '../region-scope.mjs';
import {canonicalSiteName} from '../site-location.mjs';
import {resolveMobileAccess} from '../mobile-access.mjs';

const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');

test('the live part covers 40 India days and history starts two days later, so the parts overlap',()=>{
  assert.equal(DASHBOARD_LIVE_DAYS,40);
  assert.equal(DASHBOARD_HISTORY_OVERLAP_DAYS,2);
  assert.equal(shiftIsoDay('2026-03-01',-1),'2026-02-28');
  assert.equal(shiftIsoDay('2024-03-01',-1),'2024-02-29');
  assert.deepEqual(dashboardFeedCutoffs('2026-12-17'),{live:'2026-11-07T00:00:00+05:30',history:'2026-11-09T00:00:00+05:30'});
  assert.throws(()=>dashboardFeedCutoffs('17-12-2026'),/India day/);
});

// Real PostgreSQL (PGlite) with the columns the split reads. Each case names where it belongs.
test('every request that is not archived is in the live part, the history part or both, never neither',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`
      CREATE TABLE maintenance_requests (reference text PRIMARY KEY, status text, vehicle_idle boolean, archived_at timestamptz,
        created_at timestamptz NOT NULL, started_at timestamptz, accepted_at timestamptz, in_progress_at timestamptz,
        running_bd_at timestamptz, arrival_flagged_at timestamptz, mis_flagged_at timestamptz, ideal_requested_at timestamptz,
        ideal_approved_at timestamptz, closed_at timestamptz, verified_at timestamptz, first_trip_at timestamptz);
      CREATE TABLE production_first_trip_acceptances (request_reference text, production_first_trip_at timestamptz,
        production_first_trip_by text, production_first_trip_login text, production_first_trip_remark text);`);
    const old='2026-06-01T10:00:00+05:30';
    const rows=[
      // reference, status, idle, archived, created, closed, verified, first trip (production)
      ['OPEN-OLD','Open',false,null,'2025-01-05T10:00:00+05:30',null,null,null,'live'],
      ['IDLE-OLD','Closed',true,null,old,old,null,null,'live'],
      ['NULL-STATUS','',false,null,old,null,null,null,'live'],
      ['CLOSED-RECENT','Closed',false,null,old,'2026-12-01T10:00:00+05:30',null,null,'live'],
      ['VERIFIED-RECENT','Closed',false,null,old,old,'2026-12-16T23:59:00+05:30',null,'live'],
      ['PRODUCTION-TRIP-RECENT','Closed',false,null,old,old,null,'2026-12-10T09:00:00+05:30','live'],
      ['CLOSED-OLD','Closed',false,null,old,old,old,null,'history'],
      ['CLOSED-OLD-CASE',' CLOSED ',null,null,old,old,null,null,'history'],
      // Between the two cut-offs: in both, and the browser keeps the live copy.
      ['BOUNDARY','Closed',false,null,old,'2026-11-08T12:00:00+05:30',null,null,'both'],
      // The very first minute of the live window, India time.
      ['LIVE-EDGE','Closed',false,null,old,'2026-11-07T00:00:00+05:30',null,null,'both'],
      ['JUST-BEFORE','Closed',false,null,old,'2026-11-06T23:59:59+05:30',null,null,'history'],
      ['ARCHIVED','Closed',false,'2026-12-01T00:00:00+05:30',old,old,null,null,'neither'],
    ];
    for(const [reference,status,idle,archived,created,closed,verified,trip] of rows){
      await db.query(`INSERT INTO maintenance_requests (reference,status,vehicle_idle,archived_at,created_at,started_at,closed_at,verified_at)
        VALUES ($1,NULLIF($2,'')::text,$3,$4,$5,$5,$6,$7)`,[reference,status,idle,archived,created,closed,verified]);
      if(trip)await db.query('INSERT INTO production_first_trip_acceptances (request_reference,production_first_trip_at) VALUES ($1,$2)',[reference,trip]);
    }
    const read=async(part)=>new Set((await db.query(...Object.values(dashboardRequestQuery('maintenance_requests.reference AS ref',part,'2026-12-17')))).rows.map(row=>row.ref));
    const live=await read('live'),history=await read('history');
    for(const [reference,,,,,,,,where] of rows){
      assert.equal(live.has(reference),where==='live'||where==='both',`${reference} live`);
      assert.equal(history.has(reference),where==='history'||where==='both',`${reference} history`);
    }
    // Newest first, like the feed it replaces.
    const ordered=(await db.query(...Object.values(dashboardRequestQuery('maintenance_requests.reference AS ref, maintenance_requests.created_at','live','2026-12-17')))).rows;
    assert.deepEqual(ordered.map(row=>row.created_at.getTime()),[...ordered].map(row=>row.created_at.getTime()).sort((a,b)=>b-a));
  }finally{await db.close();}
});

const helpers=new Function('jsonEntityTag','requestEtagMatches',
  server.slice(server.indexOf('function setPrivateResponseHeaders('),server.indexOf('function sendDataUrlMedia('))+
  'return {setPrivateResponseHeaders,privateVersionEtag,sendPrivateNotModified};')(jsonEntityTag,requestEtagMatches);

function response(){
  const headers={};
  return {headers,statusCode:200,body:undefined,
    set(name,value){headers[String(name).toLowerCase()]=value;return this;},vary(){return this;},type(){return this;},
    status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;},end(){return this;},
    send(body){this.body=JSON.parse(Buffer.from(body).toString('utf8'));return this;}};
}

async function invokeRequests({session,query,snapshots,user={site:'Majri OC'}}){
  let handler;
  const queries=[];
  const start=server.indexOf("app.get('/api/requests',");
  new Function('deps',`with(deps){${server.slice(start,server.indexOf('\napp.',start+1))}}`)({
    ...scope,canonicalSiteName,...helpers,app:{get:(_path,...handlers)=>{handler=handlers.at(-1);}},requireSession(){},
    pool:{query:async(sql)=>{queries.push(sql);throw new Error('the poll must not read the database');}},
    currentUserRecord:async()=>user,requestProjection:'*',dashboardRequestProjection:'*',
    requestsVisibleToSession:(rows)=>rows,dashboardRequestSnapshots:snapshots,
    sharedFeedResponses:createSharedFeedResponses({encoders:{}}),sendSharedFeedJson,
    currentDataRevisions:async()=>{throw new Error('the poll must not read revisions');},
  });
  const res=response();
  const req={session,query,get:(name)=>String(name).toLowerCase()==='if-none-match'?query.etag||'':'',acceptsEncodings:()=>false};
  await handler(req,res,(error)=>{throw error;});
  return {res,queries};
}

const snapshot=(value,key)=>{
  let reads=0;
  return {get reads(){return reads;},read:async()=>{reads+=1;return {value,key,version:{day:'2026-12-17'},builtAt:Date.now()};}};
};

test('dashboard polls are answered from the snapshots, filtered to the user\'s sites, with a 304 for an unchanged part',async()=>{
  const profile=resolveMobileAccess({user:{userType:'Mobile User',userGroup:'Maintenance User',site:'Majri OC'}});
  const session={...profile,role:profile.sessionRole,login:'maint'};
  const live=snapshot([{ref:'L1',site:'Majri OC'},{ref:'L2',site:'Sasti OC'}],'live-v1');
  const history=snapshot([{ref:'H1',site:'Majri OC'},{ref:'H2',site:'Jayant OC'}],'history-v1');
  const snapshots={live,history};

  const first=await invokeRequests({session,query:{scope:'dashboard'},snapshots});
  assert.equal(first.res.statusCode,200);
  assert.deepEqual(first.res.body.map(row=>row.ref),['L1']);
  assert.deepEqual(first.queries,[]);
  const etag=first.res.headers.etag;
  assert.ok(etag);

  const again=await invokeRequests({session,query:{scope:'dashboard',etag},snapshots});
  assert.equal(again.res.statusCode,304);

  const older=await invokeRequests({session,query:{scope:'dashboard-history'},snapshots});
  assert.equal(older.res.statusCode,200);
  assert.deepEqual(older.res.body.map(row=>row.ref),['H1']);
  assert.notEqual(older.res.headers.etag,etag,'the two parts never share an entity tag');
  assert.deepEqual(older.queries,[]);
  assert.equal(live.reads,2);
  assert.equal(history.reads,1);
});

test('the history part needs the same authority as the live part',async()=>{
  const session={role:'normal',assignedRole:'General User',login:'viewer',permissions:{viewDashboardRequests:false,readRequests:false}};
  const result=await invokeRequests({session,query:{scope:'dashboard-history'},snapshots:{live:snapshot([],'l'),history:snapshot([{ref:'H'}],'h')}});
  assert.equal(result.res.statusCode,403);
});

test('saves bring the live check forward, health reports both parts, and history is not rebuilt by every save',()=>{
  const invalidation=server.slice(server.indexOf('function invalidateFleetSnapshots('),server.indexOf('// The notification LISTEN connection'));
  assert.match(invalidation,/dashboardRequestSnapshots\.live\.invalidate\(\)/);
  assert.doesNotMatch(invalidation,/dashboardRequestSnapshots\.history\.invalidate/);
  assert.match(server,/dashboardRequestSnapshots:\{live:dashboardRequestSnapshots\.live\.stats,history:dashboardRequestSnapshots\.history\.stats\}/);
  const definition=server.slice(server.indexOf('const dashboardRequestSnapshots={'),server.indexOf("app.get('/api/reports/master-data'"));
  assert.match(definition,/refreshMs:DASHBOARD_HISTORY_REFRESH_MS/);
  assert.match(definition,/lane:dashboardRequestLane/);
});
