import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {initializeSingleLogin,parseSessionLimitExceptions,userSessionsToClose} from '../single-login.mjs';
import {createSessionStore} from '../auth-session.mjs';

// Owner, 28 Nov 2026: "for mohitchadda user id i can login in 3 login at a time in all ... and for
// others it is ok". mohitchadda keeps his newest 3 sign-ins per application; everyone else keeps two
// (owner, 29 Dec 2026; one until then).
const schema=`CREATE TABLE app_metadata(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE auth_sessions(token UUID PRIMARY KEY,session_public_id TEXT UNIQUE DEFAULT gen_random_uuid()::text,role TEXT,employee_name TEXT,login_name TEXT,user_type TEXT,assigned_role TEXT,permissions JSONB,created_at TIMESTAMPTZ DEFAULT NOW(),last_seen_at TIMESTAMPTZ DEFAULT NOW());`;
const open=async()=>{const db=new PGlite();await db.exec(schema);current=(sql,args)=>db.query(sql,args);return {db,pool:{query:(sql,args)=>!args&&sql.includes(';')?db.exec(sql):db.query(sql,args)}};};
const signIns=async(store,login,count,permissions={})=>{const tokens=[];for(let i=0;i<count;i++){const token=randomUUID();tokens.push(token);await store.create({token,login,name:login,role:'normal',permissions});}return tokens;};
// A sign-in is live while it is one of the current sign-ins of its login and application (store.get
// itself refuses MIS, HR and Tender sessions, which those applications check through their grants).
let current;
const live=async(_store,tokens)=>Promise.all(tokens.map(async token=>(await current(`SELECT 1 FROM auth_sessions s JOIN user_current_sessions c ON c.session_id=s.session_public_id WHERE s.token=$1`,[token])).rows.length===1));

test('the setting reads login=count, at most 10, one entry per login',()=>{
 assert.deepEqual(parseSessionLimitExceptions().slice(0,4),[{login:'mohitchadda',allowed:3},{login:'manishchadda',allowed:3},{login:'rahulchadda',allowed:3},{login:'anoop',allowed:3}]);
 assert.deepEqual(parseSessionLimitExceptions(' MohitChadda=3, anoop=2;bad nobody=0 many=50'),[{login:'mohitchadda',allowed:3},{login:'anoop',allowed:2},{login:'nobody',allowed:1},{login:'many',allowed:10}]);
 assert.deepEqual(parseSessionLimitExceptions(''),[]);
});

test('mohitchadda, manishchadda, rahulchadda and anoop keep their newest 3 sign-ins in every application; others keep two',async()=>{
 const {db,pool}=await open();
 try{
  await initializeSingleLogin(pool,{limit:2});
  const store=createSessionStore(pool);
  for(const permissions of [{},{application:'MIS'},{application:'HR'},{application:'Tender'}]){
   const owner=await signIns(store,'MohitChadda',4,permissions);
   assert.deepEqual(await live(store,owner),[false,true,true,true],`${permissions.application||'Fleet'}: the 4th sign-in ends only the oldest`);
   // Owner, 5 Dec 2026: "allow 3 id login together for Manishchadda ID".
   const manish=await signIns(store,'ManishChadda',4,permissions);
   assert.deepEqual(await live(store,manish),[false,true,true,true],`${permissions.application||'Fleet'}: manishchadda keeps 3, the 4th ends only his oldest`);
   assert.deepEqual(await live(store,owner),[false,true,true,true],`${permissions.application||'Fleet'}: manishchadda's sign-ins never end mohitchadda's`);
   // Owner, 5 Dec 2026: "also allow 3 logins for rahulchadda".
   const rahul=await signIns(store,'RahulChadda',4,permissions);
   assert.deepEqual(await live(store,rahul),[false,true,true,true],`${permissions.application||'Fleet'}: rahulchadda keeps 3, the 4th ends only his oldest`);
   assert.deepEqual([...await live(store,owner),...await live(store,manish)],[false,true,true,true,false,true,true,true],`${permissions.application||'Fleet'}: rahulchadda's sign-ins never end the other two`);
   // Owner, 5 Dec 2026: "also allow 3 logins for anoop" (Anoop Paul).
   const anoop=await signIns(store,'Anoop',4,permissions);
   assert.deepEqual(await live(store,anoop),[false,true,true,true],`${permissions.application||'Fleet'}: anoop keeps 3, the 4th ends only his oldest`);
   assert.deepEqual([...await live(store,owner),...await live(store,manish),...await live(store,rahul)],[false,true,true,true,false,true,true,true,false,true,true,true],`${permissions.application||'Fleet'}: anoop's sign-ins never end the other three`);
   // Owner, 29 Dec 2026: "all the rest of the users should be given the option to log in twice".
   const other=await signIns(store,'siteuser',3,permissions);
   assert.deepEqual(await live(store,other),[false,true,true],`${permissions.application||'Fleet'}: everyone else keeps two`);
  }
  const before=(await db.query("SELECT session_id FROM user_current_sessions WHERE login='mohitchadda' ORDER BY session_id")).rows;
  await initializeSingleLogin(pool,{limit:2});
  assert.deepEqual((await db.query("SELECT session_id FROM user_current_sessions WHERE login='mohitchadda' ORDER BY session_id")).rows,before,'a restart keeps all three');
  await initializeSingleLogin(pool,{exceptions:'',limit:2});
  const after=await signIns(store,'mohitchadda',1);
  const {rows}=await db.query("SELECT count(*)::int AS n FROM user_current_sessions WHERE login='mohitchadda' AND application='BDMS'");
  assert.equal(rows[0].n,2,'taken off the list, his next sign-in leaves the usual two');
  assert.ok(await store.get(after[0]));
 }finally{await db.close();}
});

test('a server already running the one-per-application table upgrades without signing anyone out',async()=>{
 const {db,pool}=await open();
 try{
  await db.exec(`CREATE TABLE user_current_sessions(login TEXT NOT NULL,application TEXT NOT NULL DEFAULT 'BDMS',session_id TEXT NOT NULL UNIQUE REFERENCES auth_sessions(session_public_id) ON DELETE CASCADE,PRIMARY KEY(login,application));`);
  const token=randomUUID();
  await db.query("INSERT INTO auth_sessions(token,login_name,role,employee_name,permissions) VALUES($1,'mohitchadda','normal','Mohit','{}')",[token]);
  await db.query("INSERT INTO user_current_sessions(login,application,session_id) SELECT 'mohitchadda','BDMS',session_public_id FROM auth_sessions WHERE token=$1",[token]);
  await db.query("INSERT INTO app_metadata VALUES('single_session_initialized','yes')");
  await initializeSingleLogin(pool,{limit:2});
  const store=createSessionStore(pool);
  assert.ok(await store.get(token),'the sign-in from before the release still works');
  const more=await signIns(store,'mohitchadda',2);
  assert.deepEqual(await live(store,[token,...more]),[true,true,true]);
 }finally{await db.close();}
});

// Owner, 29 Dec 2026: "Give all site hr and his senior team to login 3 users at a time": the 7 Site HRs and the 2 Regional HRs.
const HR_THREE=['adapalakshmanarao','deepaknoriya','ankittiwari','yogeshlaxmansorte','manoharsheshraodeoke','amitsinghraghuwanshi','dhananjayjaiswal','viratsingh','vinodpinjarkar',
 // Owner, 29 Dec 2026, on the list of 16 active HR Pulse users: "Give 3 I'd access to this users".
 'rajnishgiri','swapnildawande','rohit','mayuriumate','chitranjan','arjunkeshri','sachintumdam','tushardharmadasfulzele','mohdshabbir','satyam','nirajpandey','vivek','rahulnimsarkar','vasudegala','sanketdeshkar','gulnawaz'];
test('each Site HR, Regional HR and listed HR user keeps the newest 3 sign-ins in every application; others keep two',async()=>{
 assert.deepEqual(parseSessionLimitExceptions().slice(4),HR_THREE.map(login=>({login,allowed:3})));
 const {db,pool}=await open();
 try{
  await initializeSingleLogin(pool,{limit:2});
  current=(sql,values)=>db.query(sql,values);
  const store=createSessionStore(pool);
  for(const login of HR_THREE)for(const permissions of [{application:'HR'},{}]){
   assert.deepEqual(await live(store,await signIns(store,login.toUpperCase(),4,permissions)),[false,true,true,true],`${login} ${permissions.application||'Fleet'}`);
  }
  assert.deepEqual(await live(store,await signIns(store,'siteuser',3,{application:'HR'})),[false,true,true]);
 }finally{await db.close();}
});

test('force close ends every sign-in of that user in that application, never the administrator\'s own',async()=>{
 const {db,pool}=await open();
 try{
  await initializeSingleLogin(pool,{limit:2});
  current=(sql,values)=>db.query(sql,values);
  const store=createSessionStore(pool);
  const hr=await signIns(store,'siteuser',2,{application:'HR'}),fleet=await signIns(store,'siteuser',1),someone=await signIns(store,'other',2,{application:'HR'});
  const idOf=async token=>(await db.query('SELECT session_public_id AS id FROM auth_sessions WHERE token=$1',[token])).rows[0].id;
  const closed=await userSessionsToClose(pool,await idOf(hr[1]),'not-a-token');
  assert.equal(closed.length,2);
  await db.query('DELETE FROM auth_sessions WHERE session_public_id=ANY($1::text[])',[closed]);
  assert.deepEqual([...await live(store,hr),...await live(store,fleet),...await live(store,someone)],[false,false,true,true,true]);
  // An administrator closing the second sign-in of the same account keeps the one in use.
  assert.deepEqual(await userSessionsToClose(pool,await idOf(someone[0]),someone[1]),[await idOf(someone[0])]);
 }finally{await db.close();}
});

// MIS team, 29 Dec 2026 (evening): "System is throwing users out from the MIS and HR While using ... Fix this issue
// permanently for everyone". A login used on more PCs than its allowance kept ending its oldest sign-in, and Caliber One
// then signed that window out of MIS and HR. The tests above state their own limit of 2; this one runs the real default.
test('as released, every login keeps its newest 10 sign-ins in every application, listed or not',async()=>{
 const {db,pool}=await open();
 try{
  await initializeSingleLogin(pool);
  const store=createSessionStore(pool);
  for(const permissions of [{},{application:'MIS'},{application:'HR'}]){
   for(const login of ['siteuser','MohitChadda','rajnishgiri']){
    const first=await signIns(store,login,10,permissions);
    assert.deepEqual(await live(store,first),Array(10).fill(true),`${login} ${permissions.application||'Fleet'}: ten people on one login all stay signed in`);
    const eleventh=await signIns(store,login,1,permissions);
    assert.deepEqual(await live(store,[...first,...eleventh]),[false,...Array(10).fill(true)],`${login} ${permissions.application||'Fleet'}: the 11th ends only the oldest`);
   }
  }
  // A list in the Azure setting that still says 3 lowers nobody.
  await initializeSingleLogin(pool,{exceptions:'siteuser=3'});
  const again=await signIns(store,'siteuser',1);
  const {rows}=await db.query("SELECT count(*)::int AS n FROM user_current_sessions WHERE login='siteuser' AND application='BDMS'");
  assert.equal(rows[0].n,10);assert.ok(await store.get(again[0]));
 }finally{await db.close();}
});
