import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {PGlite} from '@electric-sql/pglite';
import {initializeSingleLogin} from '../single-login.mjs';import {createSessionStore} from '../auth-session.mjs';
import {initializeLoginDays,registerInactiveUsers} from '../inactive-users.mjs';
test('15 logins leave exactly the newest two valid tokens; touch/logout/restart never restore earlier tokens',async()=>{
 const db=new PGlite();try{
 await db.exec(`CREATE TABLE app_metadata(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE auth_sessions(token UUID PRIMARY KEY,session_public_id TEXT UNIQUE DEFAULT gen_random_uuid()::text,role TEXT,employee_name TEXT,login_name TEXT,user_type TEXT,assigned_role TEXT,permissions JSONB,created_at TIMESTAMPTZ DEFAULT NOW(),last_seen_at TIMESTAMPTZ DEFAULT NOW(),ip_address TEXT,device_id TEXT,user_agent TEXT);`);
 const pool={query:(sql,args)=>!args&&sql.includes(';')?db.exec(sql):db.query(sql,args)};await initializeSingleLogin(pool,{limit:2});const store=createSessionStore(pool),tokens=[];
 for(let i=0;i<15;i++){const token=randomUUID();tokens.push(token);await store.create({token,role:'normal',name:'Alice',login:i%2?' Alice ':'ALICE'});}
 assert.equal((await db.query('SELECT * FROM user_current_sessions')).rows.length,2);assert.equal((await db.query('SELECT * FROM auth_sessions')).rows.length,15,'retain old rows for backup/history');
 for(const token of tokens.slice(0,-2))assert.equal(await store.get(token),null);
 assert.ok(await store.get(tokens.at(-1)));assert.ok(await store.get(tokens.at(-2)));await store.touch(tokens[0]);assert.equal(await store.get(tokens[0]),null,'old heartbeat cannot regain access');
 await db.query('DELETE FROM auth_sessions WHERE token=$1',[tokens.at(-1)]);await initializeSingleLogin(pool,{limit:2});for(const token of tokens.slice(0,-2))assert.equal(await store.get(token),null,'restart after logout cannot revive old sessions');
 }finally{await db.close()}
});
test('inactive user dates use durable login days, count each account once, and return no secrets',async()=>{
 const db=new PGlite();try{
 await db.exec(`CREATE TABLE app_metadata(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE auth_sessions(login_name TEXT,created_at TIMESTAMPTZ);CREATE TABLE user_login_history(login TEXT,started_at TIMESTAMPTZ);CREATE TABLE user_login_summary(login TEXT PRIMARY KEY,last_login_at TIMESTAMPTZ,last_activity_at TIMESTAMPTZ);CREATE TABLE master_records(id BIGSERIAL PRIMARY KEY,master_name TEXT,record_data JSONB);`);
 const pool={query:(sql,args)=>!args&&sql.includes(';')?db.exec(sql):db.query(sql,args)};await initializeLoginDays(pool);
 await db.query("UPDATE app_metadata SET value='2026-10-01' WHERE key='login_days_complete_from'");
 for(const user of [{login:'Alice',employee:'Alice',passwordHash:'never-expose'},{login:'Bob',employee:'Bob',passwordHash:'never-expose'},{login:' BOB ',employee:'Bob latest',passwordHash:'never-expose',active:false},{login:'NoPassword',employee:'Employee only'}])await db.query("INSERT INTO master_records(master_name,record_data) VALUES('Users & employees',$1)",[JSON.stringify(user)]);
 await db.query("INSERT INTO auth_sessions VALUES('alice','2026-10-22T18:29:59Z'),('bob','2026-10-22T18:30:00Z')");
 let handler;registerInactiveUsers({get:(path,...fns)=>{handler=fns.at(-1)}},{pool,requireSession(){},requireView(){},locationName:()=> 'Site A'});
 const call=async(query)=>{let data,status=200;await handler({query},{set(){},status(code){status=code;return this},json(value){data=value}},error=>{throw error});return {data,status}};
 const result=await call({from:'2026-10-22',to:'2026-10-22'});assert.equal(result.status,200);assert.equal(result.data.totalUsers,2);assert.equal(result.data.inactiveUsers,1);assert.equal(result.data.users[0].name,'Bob latest');assert.equal(result.data.users[0].accountStatus,'Disabled');assert.equal(result.data.loggedInUsers,1);assert.ok(!JSON.stringify(result.data).includes('never-expose'));
 await db.query('DELETE FROM user_login_history');assert.equal((await call({from:'2026-10-22',to:'2026-10-22'})).data.inactiveUsers,1,'detailed history cleanup does not lose day evidence');
 assert.equal((await call({from:'2026-09-01',to:'2026-10-22'})).status,400,'incomplete older history cannot falsely mark users inactive');assert.equal((await call({from:'invalid',to:'2026-10-22'})).status,400);
 }finally{await db.close()}
});
import pg from 'pg';
const connectionString=process.env.AUTH_SESSION_TEST_DATABASE_URL;
test('PostgreSQL concurrent logins select exactly two winners', {skip:!connectionString},async()=>{
 const schema='single_login_'+randomUUID().replaceAll('-','');
 const admin=new pg.Pool({connectionString,ssl:process.env.AUTH_SESSION_TEST_DATABASE_SSL==='false'?false:undefined});
 let pool;
 try{
  await admin.query(`CREATE SCHEMA ${schema}`);
  pool=new pg.Pool({connectionString,ssl:process.env.AUTH_SESSION_TEST_DATABASE_SSL==='false'?false:undefined,options:`-c search_path=${schema}`,max:5});
  await pool.query(`CREATE TABLE app_metadata(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE auth_sessions(token UUID PRIMARY KEY,session_public_id TEXT UNIQUE DEFAULT gen_random_uuid()::text,role TEXT,employee_name TEXT,login_name TEXT,user_type TEXT,assigned_role TEXT,permissions JSONB,created_at TIMESTAMPTZ DEFAULT NOW(),last_seen_at TIMESTAMPTZ DEFAULT NOW());`);
  await initializeSingleLogin(pool,{limit:2});const store=createSessionStore(pool);const tokens=Array.from({length:15},()=>randomUUID());
  await Promise.all(tokens.map(token=>store.create({token,login:'same-user',name:'Person',role:'normal'})));
  const authorized=await Promise.all(tokens.map(token=>store.get(token)));assert.equal(authorized.filter(Boolean).length,2);
 }finally{if(pool)await pool.end();await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await admin.end()}
});
import {groupCurrentUserSessions} from '../single-login.mjs';
test('switching portals preserves Pulse; a third Pulse login alone replaces its oldest token',async()=>{
 const db=new PGlite();try{
 await db.exec(`CREATE TABLE app_metadata(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE auth_sessions(token UUID PRIMARY KEY,session_public_id TEXT UNIQUE DEFAULT gen_random_uuid()::text,role TEXT,employee_name TEXT,login_name TEXT,user_type TEXT,assigned_role TEXT,permissions JSONB,created_at TIMESTAMPTZ DEFAULT NOW(),last_seen_at TIMESTAMPTZ DEFAULT NOW());`);
 const pool={query:(sql,args)=>!args&&sql.includes(';')?db.exec(sql):db.query(sql,args)};
 // Exercise upgrade from the already-deployed account-wide registry.
 await db.exec(`CREATE TABLE user_current_sessions(login TEXT PRIMARY KEY,session_id TEXT UNIQUE REFERENCES auth_sessions(session_public_id) ON DELETE CASCADE);`);
 await initializeSingleLogin(pool,{limit:2});const store=createSessionStore(pool),pulse=randomUUID(),mis=randomUUID(),hr=randomUUID(),replacement=randomUUID();
 // An ordinary login: two sign-ins (owner, 29 Dec 2026).
 await store.create({token:pulse,login:'siteuser',name:'Person',role:'normal'});
 for(const [token,application] of [[mis,'MIS'],[hr,'HR']])await store.create({token,login:'siteuser',name:'Person',role:'normal',permissions:{application}});
 assert.ok(await store.get(pulse),'other portals must not end Pulse');assert.equal((await db.query('SELECT * FROM user_current_sessions')).rows.length,3);
 const second=randomUUID();await store.create({token:second,login:'siteuser',name:'Person',role:'normal'});assert.ok(await store.get(pulse),'a second sign-in keeps the first');
 await store.create({token:replacement,login:'SITEUSER',name:'Person',role:'normal'});assert.equal(await store.get(pulse),null);assert.ok(await store.get(second));assert.ok(await store.get(replacement));
 const rows=(await db.query(`SELECT s.token,s.session_public_id AS "sessionId",s.login_name AS login,s.created_at AS "createdAt",s.last_seen_at AS "lastSeenAt" FROM auth_sessions s JOIN user_current_sessions c ON c.session_id=s.session_public_id`)).rows;
 const grouped=groupCurrentUserSessions(rows,replacement);assert.equal(grouped.length,1);assert.equal(grouped[0].token,replacement);
 await initializeSingleLogin(pool,{limit:2});assert.ok(await store.get(replacement),'schema reinitialization must retain the valid Pulse login');
 }finally{await db.close()}
});

import {initializeLoginHistory} from '../user-login-history.mjs';
test('normal history initialization installs inactive report tracking and backfills retained logins',async()=>{
 const db=new PGlite();try{
 await db.exec(`CREATE TABLE app_metadata(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE auth_sessions(session_public_id TEXT PRIMARY KEY,login_name TEXT,employee_name TEXT,permissions JSONB DEFAULT '{}',created_at TIMESTAMPTZ,last_seen_at TIMESTAMPTZ,device_id TEXT,ip_address TEXT,user_agent TEXT);
 CREATE TABLE user_session_activity(session_id TEXT,actor_login TEXT,started_at TIMESTAMPTZ,last_seen_at TIMESTAMPTZ,active_seconds BIGINT);
 CREATE TABLE maintenance_requests(requester_login TEXT,created_at TIMESTAMPTZ);
 CREATE TABLE maintenance_daily_remarks(author_login TEXT,created_at TIMESTAMPTZ);
 CREATE TABLE production_first_trip_acceptances(production_first_trip_login TEXT,created_at TIMESTAMPTZ);
 CREATE TABLE audit_events(actor_login TEXT,occurred_at TIMESTAMPTZ,outcome TEXT,session_id TEXT,event_type TEXT);
 INSERT INTO auth_sessions VALUES('old',' Alice ','Alice','{}','2026-10-23T06:00Z','2026-10-23T06:00Z','','','');`);
 const pool={query:(sql,args)=>!args&&sql.includes(';')?db.exec(sql):db.query(sql,args)};
 await initializeLoginHistory(pool);
 assert.equal((await db.query('SELECT login FROM user_login_days')).rows[0].login,'alice');
 assert.ok((await db.query("SELECT value FROM app_metadata WHERE key='login_days_complete_from'")).rows[0].value);
 await db.query("INSERT INTO auth_sessions VALUES('new','Bob','Bob','{}','2026-10-23T07:00Z','2026-10-23T07:00Z','','','')");
 assert.equal((await db.query('SELECT count(*)::int AS n FROM user_login_days')).rows[0].n,2);
 await initializeLoginHistory(pool);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM user_login_days')).rows[0].n,2);
 await db.exec(`CREATE TABLE master_records(id BIGSERIAL,master_name TEXT,record_data JSONB);
 INSERT INTO master_records(master_name,record_data) SELECT 'Users & employees',jsonb_build_object('login','user'||n,'passwordHash','synthetic') FROM generate_series(1,100) n;
 INSERT INTO user_login_days SELECT 'user'||n,'2026-10-23'::date FROM generate_series(1,30) n;
 UPDATE app_metadata SET value='2026-10-23' WHERE key='login_days_complete_from';`);
 let handler,result;registerInactiveUsers({get:(path,...handlers)=>{handler=handlers.at(-1)}},{pool,requireSession(){},requireView(){},locationName:()=>''});
 await handler({query:{from:'2026-10-23',to:'2026-10-23'}},{set(){},json(data){result=data}},error=>{throw error});
 assert.equal(result.totalUsers,100);assert.equal(result.loggedInUsers,30);assert.equal(result.inactiveUsers,70);assert.equal(result.users.length,70);
 }finally{await db.close()}
});
