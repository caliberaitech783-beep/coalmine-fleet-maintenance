import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createLiveSnapshot,createSerialLane} from '../live-snapshot.mjs';
import {buildLmvFleetSnapshot,registerLmvFleet} from '../lmv-fleet-api.mjs';
import {createFleetRetry,FLEET_RETRY_DELAYS_MS} from '../src/fleet-retry.mjs';
import {lmvDemoRecords} from '../lmv-fleet.mjs';

const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8').replace(/\r\n/g,'\n');

// A controllable clock and timer queue, so background refreshes run only when a test says so.
function fakeTime(){
  let time=0,nextId=1;const timers=new Map();
  return {
    now:()=>time,
    setTimer(fn,ms){const id=nextId++;timers.set(id,{fn,at:time+ms});return id;},
    clearTimer(id){timers.delete(id);},
    pending:()=>[...timers.values()].map(timer=>timer.at-time).sort((a,b)=>a-b),
    async advance(ms){
      const until=time+ms;
      for(;;){
        const due=[...timers.entries()].filter(([,timer])=>timer.at<=until).sort((a,b)=>a[1].at-b[1].at)[0];
        if(!due)break;
        timers.delete(due[0]);time=due[1].at;due[1].fn();
        for(let i=0;i<20;i+=1)await Promise.resolve();
      }
      time=until;
      for(let i=0;i<20;i+=1)await Promise.resolve();
    },
  };
}
const quiet=()=>{};
const deferred=()=>{let resolve,reject;const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});return {promise,resolve,reject};};

test('a held fleet snapshot is served at once while the database queue is stuck',async()=>{
  const clock=fakeTime();let version='r1',builds=0,stuck=null;
  const snapshot=createLiveSnapshot({...clock,log:quiet,
    readVersion:async()=>{if(stuck)await stuck.promise;return version;},
    build:async()=>({generation:++builds})});
  assert.equal((await snapshot.read()).value.generation,1,'only the very first request waits for a build');
  // The pool now has 13 reads queued in front of the version check (15 Dec 2026).
  stuck=deferred();version='r2';
  await clock.advance(5_000);
  const started=Date.now();
  const served=await snapshot.read();
  assert.equal(served.value.generation,1,'the panel gets the held fleet instead of waiting in the queue');
  assert.ok(Date.now()-started<100);
  stuck.resolve();
  await clock.advance(0);
  assert.equal((await snapshot.read()).value.generation,2,'the reader catches up once the queue moves');
  snapshot.stop();
});

test('fifty open dashboards cost one fleet build, and an unchanged revision costs none',async()=>{
  const clock=fakeTime();let builds=0,checks=0;
  const snapshot=createLiveSnapshot({...clock,log:quiet,readVersion:async()=>{checks+=1;return 'r1';},build:async()=>({generation:++builds})});
  const answers=await Promise.all(Array.from({length:50},()=>snapshot.read()));
  assert.ok(answers.every(answer=>answer.value.generation===1));
  assert.equal(builds,1);
  await clock.advance(60_000);
  assert.equal(builds,1,'twelve background checks of an unchanged revision rebuild nothing');
  assert.ok(checks>=10);
  snapshot.stop();
});

test('a scanning burst of saves is coalesced and rebuilds stay apart',async()=>{
  const clock=fakeTime();let version=0,builds=0;
  const snapshot=createLiveSnapshot({...clock,log:quiet,refreshMs:5_000,invalidateDelayMs:500,minRebuildGapMs:2_000,
    readVersion:async()=>String(version),build:async()=>({generation:++builds})});
  await snapshot.read();
  for(let save=0;save<200;save+=1){version+=1;snapshot.invalidate();}
  assert.equal(clock.pending()[0],2_000,'the next build waits out the gap after the last one');
  await clock.advance(2_000);
  assert.equal(builds,2,'two hundred saves cost one rebuild');
  version+=1;snapshot.invalidate();
  await clock.advance(1_999);
  assert.equal(builds,2);
  await clock.advance(1);
  assert.equal(builds,3);
  snapshot.stop();
});

test('a failed check keeps serving the previous fleet until it is too old to trust',async()=>{
  const clock=fakeTime();let failing=false,builds=0;const logged=[];
  const snapshot=createLiveSnapshot({...clock,maxAgeMs:180_000,log:event=>logged.push(event),
    readVersion:async()=>{if(failing)throw new Error('timeout exceeded when trying to connect');return 'r1';},
    build:async()=>({generation:++builds})});
  await snapshot.read();
  failing=true;
  await clock.advance(60_000);
  assert.equal((await snapshot.read()).value.generation,1);
  assert.ok(logged.some(event=>event.event==='live_snapshot_refresh_failed'&&event.servingPrevious));
  await clock.advance(130_000);
  await assert.rejects(snapshot.read(),/timeout exceeded/,'an outage longer than three minutes is reported, not hidden');
  failing=false;
  assert.equal((await snapshot.read()).value.generation,1,'recovery resumes serving');
  snapshot.stop();
});

test('nobody watching stops the background reader until the next request',async()=>{
  const clock=fakeTime();let checks=0;
  const snapshot=createLiveSnapshot({...clock,log:quiet,idleStopMs:300_000,readVersion:async()=>{checks+=1;return 'r1';},build:async()=>({})});
  await snapshot.read();
  await clock.advance(400_000);
  const settled=checks;
  await clock.advance(600_000);
  assert.equal(checks,settled,'no database checks while no dashboard is open');
  assert.deepEqual(clock.pending(),[]);
  await snapshot.read();
  assert.equal(clock.pending().length,1,'the next request starts it again');
  snapshot.stop();
});

test('both fleet snapshots build on one lane, so builds hold one connection at most',async()=>{
  const lane=createSerialLane();let running=0,peak=0;
  const build=async()=>{running+=1;peak=Math.max(peak,running);await new Promise(resolve=>setTimeout(resolve,5));running-=1;return {};};
  const a=createLiveSnapshot({lane,log:quiet,readVersion:async()=>'a',build});
  const b=createLiveSnapshot({lane,log:quiet,readVersion:async()=>'b',build});
  await Promise.all([a.read(),b.read(),a.read(),b.read()]);
  assert.equal(peak,1);
  a.stop();b.stop();
});

test('a breakdown save re-reads only the live cases; a master edit re-reads the LMV masters',async()=>{
  const queries=[];
  const client={async query(sql){queries.push(sql);return {rows:sql.includes('FROM master_records')?lmvDemoRecords().map((record,index)=>({id:index+1,record_data:record})):[]};}};
  const first=await buildLmvFleetSnapshot(client,{'request-feed':'1','master-data':'1'},null);
  assert.equal(queries.length,3);
  const afterSave=await buildLmvFleetSnapshot(client,{'request-feed':'2','master-data':'1'},{value:first,version:{'request-feed':'1','master-data':'1'}});
  assert.equal(queries.length,4,'one indexed read of the live cases');
  assert.ok(queries[3].includes('FROM maintenance_requests'));
  assert.equal(afterSave.records,first.records);
  await buildLmvFleetSnapshot(client,{'request-feed':'2','master-data':'2'},{value:afterSave,version:{'request-feed':'2','master-data':'1'}});
  assert.equal(queries.length,7,'a master edit reads both masters again');
});

test('an LMV poll is answered while the fleet pool cannot reach the database',async()=>{
  let handler,blocked=false;
  const client={async query(sql){
    if(blocked)return new Promise(()=>{});
    return {rows:sql.includes('FROM master_records')?lmvDemoRecords().map((record,index)=>({id:index+1,record_data:record})):[]};
  }};
  const fleet=registerLmvFleet({get(_path,_auth,callback){handler=callback;}},{
    pool:{query(){assert.fail('never the shared pool');}},snapshotPool:client,requireSession(){},
    currentDashboardAuthorization:async()=>({session:{role:'normal',assignedRole:'MIS User'},user:{site:'Majri OC'}}),
    currentDataRevisions:async(_keys,readClient)=>{assert.equal(readClient,client);if(blocked)await new Promise(()=>{});return {'request-feed':'1','master-data':'1'};},
  });
  const call=async()=>{const res={code:200,set(){},vary(){},status(code){this.code=code;return this;},json(data){this.data=data;return this;}};
    await handler({session:{},dashboardReadPool:client},res,error=>{throw error;});return res;};
  assert.equal((await call()).code,200);
  blocked=true;
  fleet.invalidate();
  const answer=await Promise.race([call(),new Promise(resolve=>setTimeout(()=>resolve('timed out'),500))]);
  assert.notEqual(answer,'timed out','the panel no longer waits for the database');
  assert.equal(answer.code,200);
  assert.ok(answer.data.records.length>0);
  fleet.stop();
});

test('the fleet panels have their own lane and the request lists keep the dashboard pool',()=>{
  const fleetReadPool={name:'fleet'},dashboardReadPool={name:'dashboard'},fleetSessionStore={name:'fleet-session'},dashboardSessionStore={name:'dashboard-session'};
  const select=new Function('fleetReadPool','dashboardReadPool','fleetSessionStore','dashboardSessionStore',
    server.slice(server.indexOf('function selectDashboardReadPool('),server.indexOf('app.use(selectDashboardReadPool);'))+'return selectDashboardReadPool;')(fleetReadPool,dashboardReadPool,fleetSessionStore,dashboardSessionStore);
  const route=(path,method='GET')=>{const req={method,path};select(req,{},()=>{});return [req.dashboardReadPool?.name,req.dashboardSessionStore?.name];};
  assert.deepEqual(route('/api/dashboard/equipment'),['fleet','fleet-session']);
  assert.deepEqual(route('/api/lmv-fleet'),['fleet','fleet-session']);
  assert.deepEqual(route('/api/requests'),['dashboard','dashboard-session']);
  assert.deepEqual(route('/api/requests','POST'),[undefined,undefined]);
  const pool=server.slice(server.indexOf('const rawFleetReadPool=new Pool({'),server.indexOf('const fleetReadPool='));
  assert.match(pool,/max:2,/);assert.match(pool,/\.\.\.warmPoolOptions,/);
  assert.match(server,/if\(client!==pool&&client!==dashboardReadPool&&client!==fleetReadPool\)return loadDashboardAuthorization/,'the fleet lane shares the one-minute authorization window');
  const route2=server.slice(server.indexOf("app.get('/api/dashboard/equipment'"),server.indexOf('async function buildDashboardEquipmentSnapshot('));
  assert.doesNotMatch(route2,/client\.query|currentDataRevisions|requestFeedCache/,'the Dashboard fleet request reads no fleet rows itself');
  assert.match(route2,/await dashboardEquipmentSnapshot\.read\(\)/);
  assert.match(server,/fleetSnapshots:\{dashboard:dashboardEquipmentSnapshot\.stats,lmv:lmvFleetSnapshot\.stats\}/,'health reports the snapshot age and failures');
});

test('a failed fleet load retries by itself with growing waits until one succeeds',()=>{
  const timers=new Map();let nextId=1,runs=0;
  const win={setTimeout(fn,ms){const id=nextId++;timers.set(id,{fn,ms});return id;},clearTimeout(id){timers.delete(id);}};
  const retry=createFleetRetry({win,run:()=>{runs+=1;}});
  const fire=()=>{const [id,timer]=[...timers.entries()][0];timers.delete(id);timer.fn();return timer.ms;};
  const waits=[];
  for(let attempt=0;attempt<5;attempt+=1){assert.equal(retry.fail(),true);assert.equal(retry.fail(),true,'a second failure never stacks another timer');assert.equal(timers.size,1);waits.push(fire());}
  assert.deepEqual(waits,[...FLEET_RETRY_DELAYS_MS,FLEET_RETRY_DELAYS_MS.at(-1)]);
  assert.equal(runs,5);
  retry.fail();retry.succeed();
  assert.equal(timers.size,0,'a success cancels the pending retry');
  retry.fail();assert.equal(fire(),FLEET_RETRY_DELAYS_MS[0],'and starts the waits over');
  retry.fail();retry.cancel();
  assert.equal(timers.size,0);assert.equal(retry.fail(),false,'a closed Dashboard never retries');
});

test('the LMV panel retries by itself and drops a load replaced by a newer one quietly',()=>{
  const source=readFileSync(new URL('../src/lmv-fleet.jsx',import.meta.url),'utf8');
  const hook=source.slice(source.indexOf('export function useLmvFleet'),source.indexOf('export const LMV_MODES='));
  assert.match(hook,/const retry=createFleetRetry\(\{win:window,run:\(\)=>\{void load\(\);\}\}\)/);
  assert.match(hook,/setTimeout\(\(\)=>\{timedOut=true;requestController\.abort\(\);\},30000\)/);
  assert.match(hook,/if\(error\.name==='AbortError'&&!timedOut\)return;/);
  assert.match(hook,/retry\.cancel\(\);stop\(\);controller\?\.abort\(\);/);
});
