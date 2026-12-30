import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {createSessionStore} from '../auth-session.mjs';
import * as tabs from '../public/one/one-tabs.mjs';

async function portal() {
  const timers=[], logouts=[], messages=[];
  const storage=()=>new Map();
  const local=storage(), session=storage();
  for(const s of [local,session]){s.getItem=s.get.bind(s);s.removeItem=s.delete.bind(s);}
  const login=(token,store=session)=>store.set(tabs.PULSE_SESSION_KEY,JSON.stringify({token}));
  login('first');
  const el=()=>({dataset:{},style:{setProperty(){}},classList:{toggle(){}},setAttribute(){},
    querySelector:el,append(){},addEventListener(){},contentWindow:{postMessage:m=>messages.push(m.type)}});
  const context={...tabs,localStorage:local,sessionStorage:session,location:{hash:'#mis'},history:{replaceState(){}},
    document:{visibilityState:'visible',querySelector:el,createElement:el,addEventListener(){}},
    addEventListener(){},setTimeout:f=>timers.push(f),Date:{now:()=>context.now},now:1,
    fetch:async(url,opts)=>{
      if(url==='/api/logout'){logouts.push(opts.headers.Authorization);context.onLogout?.();}
      if(url==='/api/caliber-one/session')return context.check();
      return {ok:true};
    }};
  context.window=context.top=context.self=context;
  const script=readFileSync(new URL('../public/one/one.js',import.meta.url),'utf8');
  await runInNewContext(script.replace(/^import .*$/m,''),context);
  await new Promise(resolve=>setImmediate(resolve));
  const poll=async()=>{context.now+=6000;await timers.shift()();};
  return {context,login,poll,logouts,messages,local,session};
}
const ended={ok:true,json:async()=>({signedIn:false})};
test('storage failure alone cannot sign out, but server revocation still works',async()=>{
  const p=await portal();
  p.session.getItem=()=>{throw Error('storage unavailable');};
  p.context.check=()=>({ok:true,json:async()=>({signedIn:true})});
  await p.poll();
  assert.deepEqual(p.logouts,[]);
  p.context.check=()=>ended;
  await p.poll();
  assert.deepEqual(p.logouts,['Bearer first']);
});
test('explicit removal still signs out the open session',async()=>{
  const p=await portal();
  p.session.clear();
  await p.poll();
  assert.deepEqual(p.logouts,['Bearer first']);
});
test('an old check cannot revoke a replacement login',async()=>{
  const p=await portal();
  p.context.check=()=>{p.login('second');return ended;};
  await p.poll();
  assert.deepEqual(p.logouts,[]);
  assert.ok(!p.messages.includes(tabs.SIGN_OUT_MESSAGE));
  assert.equal(tabs.pulseTokenFrom([p.session]),'second');
});
test('a login saved during logout survives cleanup',async()=>{
  const p=await portal();
  p.context.check=()=>ended;
  p.context.onLogout=()=>p.login('second',p.local);
  await p.poll();
  assert.deepEqual(p.logouts,['Bearer first']);
  assert.equal(tabs.pulseTokenFrom([p.local]),'second');
  assert.equal(tabs.pulseTokenFrom([p.session]),'');
});
test('a failed check leaves the session intact and confirmed revocation signs out',async()=>{
  const p=await portal();
  p.context.check=()=>({ok:false,status:503});
  await p.poll();
  assert.deepEqual(p.logouts,[]);
  p.context.check=()=>ended;
  await p.poll();
  assert.deepEqual(p.logouts,['Bearer first']);
  assert.ok(p.messages.includes(tabs.SIGN_OUT_MESSAGE));
});

test('verified login replaces a nearly expired token and reuses a recent one',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`CREATE TABLE auth_sessions(token uuid primary key, session_public_id uuid default gen_random_uuid(),
    login_name text, role text, employee_name text, user_type text, assigned_role text, permissions jsonb,
    created_at timestamptz default now(), last_seen_at timestamptz default now(), device_id text, ip_address text,user_agent text);
    CREATE TABLE user_current_sessions(login text, application text, session_id uuid);
    CREATE FUNCTION track() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      INSERT INTO user_current_sessions VALUES(NEW.login_name,'BDMS',NEW.session_public_id); RETURN NEW; END $$;
    CREATE TRIGGER track AFTER INSERT ON auth_sessions FOR EACH ROW EXECUTE FUNCTION track();`);
  const store=createSessionStore({connect:async()=>({query:db.query.bind(db),release(){}}),query:db.query.bind(db)});
  const login=()=>store.createForVerifiedDevice({login:'user',role:'admin',name:'Test',token:randomUUID()},{deviceId:'this browser'});
  const first=await login();
  assert.equal(await login(),first);
  await db.exec("UPDATE auth_sessions SET created_at=now()-interval '7 days'+interval '2 minutes'");
  const second=await login();
  assert.notEqual(second,first);
  assert.equal(await store.get(first),null);
  assert.ok(await store.get(second));
});
