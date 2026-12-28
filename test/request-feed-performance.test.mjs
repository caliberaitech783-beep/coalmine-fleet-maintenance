import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {createFeedCache,requestFeedWriteInvalidates,REVISION_KEYED_FEEDS} from '../request-feed-cache.mjs';

const server = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('dashboard read keeps all active requests and first-trip details with one join', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const requestTable = server.match(/CREATE TABLE IF NOT EXISTS maintenance_requests \([\s\S]+?\n    \);/)[0];
  const columns = [...server.matchAll(/^ +ALTER TABLE maintenance_requests\s+ADD COLUMN IF NOT EXISTS [^;]+;/gm)]
    .map(([sql]) => sql);
  const tripTable = server.match(/CREATE TABLE IF NOT EXISTS production_first_trip_acceptances \([\s\S]+?\n    \);/)[0];
  await db.exec(requestTable);
  await db.exec(columns.join('\n'));
  await db.exec(`
    ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS vehicle_idle BOOLEAN DEFAULT FALSE;
    ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
    ${tripTable}
    INSERT INTO maintenance_requests(reference, door_number, complaint, created_at, archived_at)
      VALUES ('with-trip','D1','fault','2026-11-10',NULL),
             ('without-trip','D2','fault','2026-11-09',NULL),
             ('archived','D3','fault','2026-11-11','2026-11-11');
    INSERT INTO production_first_trip_acceptances
      (request_reference, production_first_trip_at, production_first_trip_by, production_first_trip_login, production_first_trip_remark)
      VALUES ('with-trip','2026-11-10 10:00+00','Operator','operator','Confirmed');
  `);
  const projectionCode = server.slice(server.indexOf('const requestProjection='), server.indexOf('const infoPulseProjection='));
  const projections = new Function(`${projectionCode}; return {requestProjection,dashboardRequestProjection};`)();
  const start = server.indexOf("app.get('/api/requests',requireSession");
  const route = server.slice(start, server.indexOf('\n});', start) + 4);
  let handler;
  const bindings = {
    app:{get(_path, _guard, run){handler=run;}}, requireSession(){},
    pool:{query:({text,values}) => db.query(text,values)}, ...projections,
    requestFeedCache:createFeedCache(), attachDailyRemarks:async rows => rows, prepareDashboardRequests:async rows => rows, requestsVisibleToSession:rows => rows,
    currentUserRecord:async()=>({}),userSiteScope:()=>null,
  };
  new Function(...Object.keys(bindings), route)(...Object.values(bindings));
  const read = (scope) => new Promise((resolve,reject) => handler(
    {query:{scope},session:{role:'super',login:'admin'}}, {json:resolve}, reject,
  ));
  const dashboard = await read('dashboard');
  assert.deepEqual(dashboard, await read('workflow'));
  assert.deepEqual(dashboard.map(row => [row.ref,row.productionFirstTripAt,row.productionFirstTripBy,row.productionFirstTripLogin,row.productionFirstTripRemark]), [
    ['with-trip','2026-11-10 15:30:00','Operator','operator','Confirmed'],
    ['without-trip',null,'','',''],
  ]);
  await db.exec(`UPDATE maintenance_requests SET maintenance_work='Repair completed',
    opening_meter_readings='{"HMR":"123"}',closing_meter_readings='{"HMR":"124"}',requester_login='producer'
    WHERE reference='with-trip'`);
  bindings.requestFeedCache.clear();
  const legacy = (await db.query(`SELECT ${projections.requestProjection} FROM maintenance_requests WHERE archived_at IS NULL ORDER BY created_at DESC`)).rows;
  const workflow = await read('workflow');
  assert.deepEqual(workflow,legacy,'the joined workflow retains every original field and value');
  let own;
  await handler({query:{},session:{role:'normal',assignedRole:'Production User',login:'producer'}},
    {json:rows=>{own=rows;}},error=>{throw error;});
  assert.deepEqual(own,legacy.filter(row=>row.requesterLogin==='producer'),'production users still read only their own requests');
});

function clock(start = 1000) {
  let value = start;
  return {now: () => value, advance(ms) { value += ms; }};
}

test('only a write that can change the feed closes the window; sign-in, telemetry, bridge reads and unrelated writes leave it open', async () => {
  const cache = createFeedCache();
  let reads = 0;
  const load = async () => [{ref: `REQ-${++reads}`}];
  const open = ['/api/login', '/api/session-heartbeat', '/api/user-activity', '/api/logout',
    '/api/integrations/mis/pulse', '/api/integrations/mis/validate', '/api/mis-sso/validate',
    '/api/notifications/read', '/api/tickets', '/api/tickets/resolve', '/api/telegram/webhook', '/api/telegram/link',
    '/api/remote-assistance/7/events', '/api/user-sessions/7/messages', '/api/session-messages/7/dismiss', '/api/translate',
    '/api/announcements/3/acknowledge', '/api/whatsapp/send', '/api/report-settings', '/api/navigation-settings',
    '/api/backups/run', '/api/backups/settings', '/api/exports/pdf', '/api/info-pulse/prompt', '/api/requests-feature'];
  for (let user = 0; user < 100; user += 1) {
    for (const path of open) {
      assert.equal(requestFeedWriteInvalidates({method:'POST', path}), false, path);
      if (requestFeedWriteInvalidates({method:'POST', path})) cache.clear();
      await cache.read(load, 'revision-1');
    }
  }
  assert.equal(reads, 1, 'interleaved sign-ins, heartbeats, Pulse-II bridge reads and polls share one database load');
  const closing = [['POST', '/api/requests'], ['PATCH', '/api/requests/REQ/26/1/close'], ['POST', '/api/requests/REQ/26/1/daily-remarks'],
    ['PATCH', '/api/requests/REQ/26/1/production-first-trip'], ['DELETE', '/api/requests/REQ/26/1'], ['POST', '/api/requests/bulk-delete'],
    ['POST', '/api/request-corrections'], ['PATCH', '/api/request-corrections/4/apply'], ['POST', '/api/request-archives'], ['POST', '/api/request-archives/2/restore'],
    ['POST', '/api/masters/Equipment master'], ['PUT', '/api/masters/Users & employees/5'], ['DELETE', '/api/masters/Privilege/5'], ['POST', '/api/masters/Users & employees/5/password'],
    ['POST', '/api/vehicle-transfers'], ['PATCH', '/api/vehicle-transfers/3/source-approval'], ['POST', '/api/oracle/equipment/sync'],
    ['PATCH', '/api/cdir/employees/4'], ['POST', '/api/cdir/employee-transfers'], ['POST', '/api/change-initial-password'], ['POST', '/api/password-reset/confirm'], ['POST', '/api/preferred-language'],
    ['POST', '/api/data-housekeeping/purge'], ['POST', '/api/deletion-approvals/1/verify'], ['POST', '/api/backups/import/restore'], ['POST', '/api/selective-media/import/t/restore']];
  for (const [method, path] of closing) {
    assert.equal(requestFeedWriteInvalidates({method, path}), true, `${method} ${path}`);
    cache.clear();
    await cache.read(load, 'revision-1');
  }
  assert.equal(reads, 1 + closing.length);
  for (const method of ['GET', 'HEAD', 'OPTIONS']) assert.equal(requestFeedWriteInvalidates({method, path:'/api/requests'}), false, method);
  await cache.read(load, 'revision-2');
  assert.equal(reads, 2 + closing.length, 'database revisions still invalidate changes from another path');
});

test('dashboard and workflow polls reuse their own feeds until the data changes', async () => {
  const cache = createFeedCache();
  let reads = 0;
  const load = feed => async () => { reads += 1; return [feed]; };
  for (let i = 0; i < 100; i += 1) {
    assert.deepEqual(await cache.read(load('dashboard'), 'r1', 'dashboard'), ['dashboard']);
    assert.deepEqual(await cache.read(load('workflow'), 'r1', 'workflow'), ['workflow']);
  }
  assert.equal(reads, 2);
  await cache.read(load('dashboard'), 'r2', 'dashboard');
  assert.equal(reads, 3);
  cache.clear();
  await Promise.all([
    cache.read(load('dashboard'), 'r2', 'dashboard'),
    cache.read(load('workflow'), 'r2', 'workflow'),
  ]);
  assert.equal(reads, 5);
});

test('a slow in-flight read is shared beyond TTL, without reviving a cleared result', async () => {
  const time = clock();
  const cache = createFeedCache({ttlMs:100,now:time.now});
  let finish, reads = 0;
  const pending = cache.read(() => { reads++; return new Promise(resolve => {finish=resolve;}); }, 'r1');
  await Promise.resolve();
  time.advance(1000);
  const follower = cache.read(() => {reads++; return ['duplicate'];}, 'r1');
  assert.equal(reads, 1);
  cache.clear();
  const refresh = cache.read(async () => {reads++; return ['fresh'];}, 'r1');
  assert.equal(reads, 1, 'invalidating an active read does not start a competing scan');
  finish(['old']);
  const fresh = await refresh;
  assert.deepEqual(await pending, ['old']);
  assert.deepEqual(await follower, ['old']);
  assert.deepEqual(await cache.read(async () => ['incorrect'], 'r1'), fresh);
  assert.equal(reads, 2);
});

test('a mutation burst cannot start parallel scans of the same feed', async () => {
  const cache=createFeedCache();
  let finish,active=0,peak=0,reads=0;
  const load=async()=>{active++;peak=Math.max(peak,active);reads++;await new Promise(resolve=>{finish=resolve;});active--;return [reads];};
  const first=cache.read(load,'before');
  await Promise.resolve();
  const followers=[];
  for(let i=0;i<30;i++) {cache.clear();followers.push(cache.read(load,'after'));}
  finish();await first;
  // Followers start one fresh load after the previous generation is released.
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads,2);
  assert.equal(peak,1);
  finish();
  const results=await Promise.all(followers);
  assert.ok(results.every(rows=>rows[0]===2),'all followers see the post-mutation read');
});

test('a hundred revisions during one current-data scan require just one follow-up scan',async()=>{
  const cache=createFeedCache();
  const gate=Promise.withResolvers();
  let reads=0;
  const first=cache.readLatest(()=>{reads++;return gate.promise;},'0','workflow');
  await Promise.resolve();
  const waiting=Array.from({length:100},(_,i)=>cache.readLatest(()=>{
    reads++;return ['request-'+(i+1)];
  },String(i+1),'workflow'));
  assert.equal(reads,1);
  assert.equal(cache.stats.queued,1);
  assert.equal(cache.stats.coalesced,99);
  assert.deepEqual(await cache.readLatest(()=>['other'],'100','info-pulse'),{value:['other'],revision:'100'});
  gate.resolve(['first']);
  assert.deepEqual(await first,{value:['first'],revision:'0'});
  const results=await Promise.all(waiting);
  for(const result of results)assert.deepEqual(result,{value:['request-100'],revision:'100'});
  assert.equal(reads,2);
  assert.equal(cache.stats.queued,0);
  assert.deepEqual(await cache.readLatest(()=>assert.fail('already cached'),'100','workflow'),results[0]);
  cache.clear();
  assert.deepEqual(await cache.readLatest(()=>['new'],'100','workflow'),{value:['new'],revision:'100'});
});

test('failure and invalidation cannot poison subsequent coalesced scans',async()=>{
  const cache=createFeedCache();
  const gate=Promise.withResolvers();
  const first=cache.readLatest(()=>gate.promise,'1','workflow');
  const failed=assert.rejects(first,/failed/);
  cache.clear();
  const second=cache.readLatest(()=>['fresh'],'1','workflow');
  gate.reject(Error('failed'));
  await failed;
  assert.deepEqual(await second,{value:['fresh'],revision:'1'});
  assert.equal(cache.stats.queued,0);
  await assert.rejects(cache.readLatest(()=>{throw Error('new failure');},'2','workflow'),/new failure/);
  assert.deepEqual(await cache.readLatest(()=>['retry'],'2','workflow'),{value:['retry'],revision:'2'});
});

test('queued workflow readers keep their sites and get the selected revision in their own ETag',async()=>{
  const start=server.indexOf("app.get('/api/requests',requireSession");
  const route=server.slice(start,server.indexOf('\n});',start)+4);
  let handler,reads=0,revision=1;
  const gate=Promise.withResolvers();
  const deps={
    app:{get(_path,_guard,run){handler=run;}},requireSession(){},
    pool:{query:async()=>{if(++reads===1)await gate.promise;return {rows:[{site:'A'},{site:'B'}]};}},
    requestProjection:'*',requestFeedCache:createFeedCache(),attachDailyRemarks:async rows=>rows,
    currentUserRecord:async session=>session,userSiteScope:user=>({sites:[user.site]}),
    reportScopeIncludesSite:(scope,site)=>scope.sites.includes(site),requestsVisibleToSession:rows=>rows,
    currentDataRevisions:async()=>({revision}),privateVersionEtag:(_n,v,s)=>s.requesterLogin+'-'+v.revision,
    sendPrivateNotModified:()=>false,sendPrivateJson:(_req,res,_name,rows,{etag})=>Object.assign(res,{rows,etag}),
  };
  new Function(...Object.keys(deps),route)(...Object.values(deps));
  const read=async(site,res={},extra={})=>{
    await handler({query:{},session:{role:'normal',assignedRole:'Maintenance User',site,login:site},...extra},
      res,error=>{throw error;});
    return res;
  };
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const first=read('A');
  await tick();
  revision++;
  const second=read('B');
  await tick();
  revision++;
  const third=read('A');
  await tick();
  gate.resolve();
  assert.deepEqual(await first,{rows:[{site:'A'}],etag:'a-1'});
  assert.deepEqual(await second,{rows:[{site:'B'}],etag:'b-3'});
  assert.deepEqual(await third,{rows:[{site:'A'}],etag:'a-3'});
  const expired={set(){return this;},status(code){this.code=code;return this;},json(body){this.error=body;}};
  await read('A',expired,{feedDeadline:Date.now()-1});
  assert.equal(expired.code,503);
  assert.equal(expired.error.transient,true);
  assert.equal(reads,2);
});

test('a failed superseded read releases queued readers for a fresh retry',async()=>{
  const cache=createFeedCache();let fail;
  const old=cache.read(()=>new Promise((_resolve,reject)=>{fail=reject;}),'before');
  const rejected=assert.rejects(old,/failure/);
  await Promise.resolve();cache.clear();
  const fresh=cache.read(async()=>['fresh'],'after');
  fail(Error('failure'));await rejected;
  assert.deepEqual(await fresh,['fresh']);
});

test('equipment and remarks queries overlap and retain door mapping, history order and input rows', async () => {
  const start = server.indexOf('async function attachDailyRemarks(');
  const helper = server.slice(start, server.indexOf('// Site and role routing', start));
  const {requestsWithDoorNumbers} = await import('../equipment-door.mjs');
  const {approvedDelayedReason} = await import('../delayed-reason.mjs');
  const load = new Function('requestsWithDoorNumbers','approvedDelayedReason',`${helper};return attachDailyRemarks;`)(requestsWithDoorNumbers,approvedDelayedReason);
  const rows = [{ref:'REQ-1',reg:'MH-01',site:'Sasti OC',delayedReason:'Parts - OEM'}, {ref:'REQ-2',reg:'OTHER',site:'Sasti OC'}];
  const original = structuredClone(rows);
  const pending = [];
  const client = {query(sql, values) {return new Promise((resolve,reject) => pending.push({sql,values,resolve,reject}));}};
  const result = load(rows,client);
  assert.equal(pending.length, 2, 'both SQL reads start before either responds');
  assert.deepEqual(pending[1].values, [['REQ-1','REQ-2']]);
  const remarks = [{requestReference:'REQ-1',remark:'Latest'}, {requestReference:'REQ-1',remark:'Earlier'}];
  pending[1].resolve({rows:remarks});
  pending[0].resolve({rows:[{record_data:{reg:'MH-01',door:'D-101',site:'Sasti OC'}}]});
  const actual = await result;
  assert.equal(actual[0].door, 'D-101');
  assert.deepEqual(actual[0].dailyRemarks, remarks);
  assert.deepEqual(actual[1].dailyRemarks, []);
  assert.equal(actual[0].delayedReason, 'Parts - OEM');
  assert.deepEqual(rows, original);
  const failed = load(rows,{query:async () => {throw new Error('read failed');}});
  await assert.rejects(failed,/read failed/);
  assert.deepEqual(await load([], {query(){assert.fail('empty feed queried database');}}), []);
});

test('polls inside the window share one read of the feed', async () => {
  const time = clock();
  const cache = createFeedCache({ttlMs: 3000, now: time.now});
  let reads = 0;
  const load = async () => { reads += 1; return [{ref: `REQ-${reads}`}]; };

  const [first, second] = await Promise.all([cache.read(load), cache.read(load)]);
  assert.equal(reads, 1, 'two simultaneous polls must not hit the database twice');
  assert.deepEqual(first, second);

  time.advance(2999);
  await cache.read(load);
  assert.equal(reads, 1, 'a poll inside the window reuses the held result');

  time.advance(2);
  await cache.read(load);
  assert.equal(reads, 2, 'the window expires on its own');
});

test('a write clears the window so the refresh after it reads the database', async () => {
  const time = clock();
  const cache = createFeedCache({ttlMs: 3000, now: time.now});
  let reads = 0;
  const load = async () => { reads += 1; return reads; };

  assert.equal(await cache.read(load), 1);
  cache.clear();
  assert.equal(await cache.read(load), 2, 'the cleared window must not serve the pre-write rows');
  assert.equal(cache.stats.reads, 2);
});

test('a failed read is never handed to the next poll', async () => {
  const time = clock();
  const cache = createFeedCache({ttlMs: 3000, now: time.now});
  let attempt = 0;
  const load = async () => {
    attempt += 1;
    if (attempt === 1) throw new Error('database unavailable');
    return ['fresh'];
  };

  await assert.rejects(cache.read(load), /database unavailable/);
  assert.deepEqual(await cache.read(load), ['fresh']);
});

test('the requests route shares the feed and business writes clear it', () => {
  assert.match(server, /import \{createFeedCache,requestFeedWriteInvalidates\} from '\.\/request-feed-cache\.mjs';/);
  assert.match(server, /const requestFeedCache=createFeedCache\(\{ttlMs:300_000\}\);/);
  const guard = server.slice(server.indexOf('const requestFeedCache=createFeedCache('), server.indexOf('const port=Number('));
  assert.match(guard, /if\(requestFeedWriteInvalidates\(req\)\)\{/);
  // The write path drops only what a revision would not invalidate; clear() stays for restores.
  assert.match(guard, /requestFeedCache\.clearUnversioned\(\);/);
  assert.match(guard, /res\.on\('finish',\(\)=>requestFeedCache\.clearUnversioned\(\)\);/);

  const route = server.slice(server.indexOf("app.get('/api/requests',requireSession"), server.indexOf("app.get('/api/requests/conflict'"));
  assert.match(route, /const ownRowsOnly=query\.values\.length>0;/);
  assert.match(route, /const \{value:rows,revision\}=ownRowsOnly\s*\? \{value:await readFeed\(\),revision:requested\}\s*: await requestFeedCache\.readLatest\(readFeed,requested,dashboardScope\?'dashboard':'workflow'\);/,
    'a production user reads only their own rows, so that query is not shared');
  assert.match(route, /const visiblePayload=\(\)=>requestsVisibleToSession\(siteVisible\(rows\),req\.session\)/,
    'every response is still filtered for the signed-in user');
  assert.match(route, /currentDataRevisions\(\['request-feed','master-data'\],client\)/,
    'unchanged polling responses must be decided before the full request query');
  assert.match(route, /sendPrivateNotModified\(req,res,etag\)\)return;/);
});

test('dashboard requests can authenticate and load when the shared pool is saturated', async () => {
  const overloaded = () => { throw new Error('Shared pool is saturated'); };
  const session = {role:'super', login:'test-admin', permissions:{adminLevel:'Manager'}};
  const dashboardSessionStore = {get: async token => token === 'valid-session' ? session : null};
  const records = [{ref:'REQ-1',site:'Assigned site'}, {ref:'OTHER-SITE',site:'Other site'}];
  const dashboardReadPool = {query: async () => ({rows:records})};
  const select = new Function('dashboardReadPool', 'dashboardSessionStore',
    server.slice(server.indexOf('function selectDashboardReadPool('), server.indexOf('app.use(selectDashboardReadPool);')) +
    'return selectDashboardReadPool;')(dashboardReadPool, dashboardSessionStore);
  let allowed = true;
  const readSession = new Function('sessionStore', 'membershipOnboardingPath', 'telegramMembershipFor',
    server.slice(server.indexOf('async function readSession('), server.indexOf('function sessionActivityDetails(')) +
    'return readSession;')({get:overloaded}, () => false, async (login, force, client) => {
      assert.equal(login, session.login);
      assert.equal(client, dashboardReadPool);
      return {allowed};
    });
  let handler;
  const bindings = {
    app:{get(_path, _guard, run){handler=run;}},
    requireSession(){}, pool:{query:overloaded}, requestProjection:'reference AS ref',
    dashboardRequestProjection:'reference AS ref', requestFeedCache:createFeedCache(),
    currentDataRevisions:async (_keys, client) => {assert.equal(client,dashboardReadPool);return {};},
    attachDailyRemarks:async (rows, client) => {assert.equal(client,dashboardReadPool);return rows;},
    prepareDashboardRequests:async (rows, client) => {assert.equal(client,dashboardReadPool);return rows;},
    requestsVisibleToSession:rows => rows,
    currentUserRecord:async (_session,client) => {assert.equal(client,dashboardReadPool);return {site:'Assigned site'};},
    assignedUserSiteName:user => user.site,
    managerReportScope:user => ({sites:[user.site]}),
    reportScopeIncludesSite:(scope,site) => scope.sites.includes(site),
  };
  const start = server.indexOf("app.get('/api/requests',requireSession");
  const route = server.slice(start, server.indexOf('\n});', start) + 4);
  new Function(...Object.keys(bindings), route)(...Object.values(bindings));
  const request = (scope, token = 'valid-session') => {
    const req = {method:'GET',path:'/api/requests',query:{scope},headers:{authorization:'Bearer '+token}};
    select(req, {}, () => {});
    return req;
  };
  const req = request('dashboard');
  req.session = await readSession(req);
  assert.equal(req.session, session);
  const rows = await new Promise((resolve, reject) => handler(req, {json:resolve}, reject));
  assert.deepEqual(rows, [records[0]], 'manager scope remains enforced on the reserved pool');
  for (const scope of [undefined,'workflow']) {
    const managerRequest=request(scope);
    managerRequest.session=await readSession(managerRequest);
    const managerRows=await new Promise((resolve,reject)=>handler(managerRequest,{json:resolve},reject));
    assert.deepEqual(managerRows,[records[0]],'the full manager feed loads despite a saturated shared pool');
    assert.equal(await readSession(request(scope,'unknown-token')),null);
  }
  assert.equal(await readSession(request('dashboard','unknown-token')), null);
  allowed = false;
  await assert.rejects(readSession(request('dashboard')), {status:403,code:'TELEGRAM_MEMBERSHIP_REQUIRED'});
  await assert.rejects(readSession(request('workflow')), {status:403,code:'TELEGRAM_MEMBERSHIP_REQUIRED'});
  const write={method:'POST',path:'/api/requests',query:{},headers:{authorization:'Bearer valid-session'}};
  select(write,{},()=>{});
  assert.equal(write.dashboardReadPool,undefined,'writes remain on their original pool');
  await assert.rejects(readSession(write), /Shared pool is saturated/);
});

test('a click never waits for WhatsApp delivery to Meta', () => {
  const helper = server.slice(server.indexOf('const whatsappDeliveries=new Set();'), server.indexOf('async function addTicketNotificationsBestEffort('));
  assert.match(helper, /setImmediate\(\(\)=>\{/, 'delivery is handed to the event loop');
  assert.match(helper, /whatsappDeliveries\.delete\(delivery\)/);
  assert.match(helper, /if\(whatsapp\)deferWhatsAppNotifications\(logins,reference,message,workflowTemplate/,
    'the in-app notification is still written before the reply, the WhatsApp fan-out is not');
  assert.doesNotMatch(helper, /await sendWhatsAppNotifications\(client,/, 'the request must not block on Meta');

  const firstTrip = server.slice(server.indexOf('async function notifyProductionFirstTripPending('), server.indexOf("app.get('/api/tickets',"));
  assert.match(firstTrip, /setImmediate\(\(\)=>\{\s*sendWhatsAppNotifications\(pool,recipients,request\.ref,message,null,\{site:request\.site,purpose:'requestClosed'\}\)/);
});

test('a write keeps a revision-keyed feed and still rebuilds it when the revision moves', async () => {
  const cache = createFeedCache();
  let reads = 0;
  const load = async () => { reads += 1; return [`generation-${reads}`]; };
  assert.deepEqual(await cache.read(load, 'r1', 'dashboard'), ['generation-1']);
  // A save during a scanning burst. The revision has not moved, so the rows it would re-read are
  // byte-for-byte the ones already held; rebuilding them is what exhausted the dashboard pool.
  for (let save = 0; save < 200; save += 1) cache.clearUnversioned();
  assert.deepEqual(await cache.read(load, 'r1', 'dashboard'), ['generation-1']);
  assert.equal(reads, 1, 'two hundred saves cost no extra fleet read while the data is unchanged');
  // A write that actually changed the data bumps the revision inside its own transaction.
  assert.deepEqual(await cache.read(load, 'r2', 'dashboard'), ['generation-2']);
  assert.equal(reads, 2, 'a changed revision is never served from the previous generation');
});

test('the write path still drops anything a revision would not invalidate', async () => {
  const cache = createFeedCache();
  let reads = 0;
  const load = async () => { reads += 1; return reads; };
  // Declared feed, but this caller passed no revision, so nothing would invalidate it.
  assert.equal(await cache.read(load, '', 'workflow'), 1);
  cache.clearUnversioned();
  assert.equal(await cache.read(load, '', 'workflow'), 2, 'an unversioned entry has no guard of its own');
  // A feed nobody declared revision-keyed.
  assert.equal(await cache.read(load, 'r1', 'ad-hoc'), 3);
  cache.clearUnversioned();
  assert.equal(await cache.read(load, 'r1', 'ad-hoc'), 4, 'an undeclared feed is still dropped on every write');
  // clear() keeps its blunt meaning for restores and bulk rewrites.
  await cache.read(load, 'r1', 'dashboard');
  cache.clear();
  await cache.read(load, 'r1', 'dashboard');
  assert.equal(reads, 6, 'clear() still empties revision-keyed feeds too');
});

test('every feed read through the shared cache is declared revision-keyed', () => {
  // A feed name that is read through this cache but missing from the set would be rebuilt by
  // every save again; a name left in the set after its read is gone would mislead the next reader.
  const lmvApi = readFileSync(new URL('../lmv-fleet-api.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const namesIn = (source, receiver) => {
    const found = new Set();
    for (let at = source.indexOf(receiver); at >= 0; at = source.indexOf(receiver, at + 1)) {
      let i = at + receiver.length, depth = 1, args = '';
      while (i < source.length && depth > 0) {
        const ch = source[i];
        if (ch === '(') depth += 1;
        else if (ch === ')') depth -= 1;
        if (depth > 0) args += ch;
        i += 1;
      }
      for (const [, name] of args.matchAll(/'([a-z][a-z-]*)'/g)) found.add(name);
    }
    return found;
  };
  const used = new Set([...namesIn(server, 'requestFeedCache.read('), ...namesIn(server, 'requestFeedCache.readLatest('), ...namesIn(lmvApi, 'feedCache.read(')]);
  assert.deepEqual([...used].sort(), [...REVISION_KEYED_FEEDS].sort());
});
