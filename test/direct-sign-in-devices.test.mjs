import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {initializeSingleLogin} from '../single-login.mjs';
import {createSessionStore} from '../auth-session.mjs';
import {grantDevice} from '../pulse-application-identity.mjs';

// 30 Dec 2026, after one computer and one mobile went live for the Pulse sign-in page: "cover the direct MIS and HR
// sign-ins too". An MIS or HR sign-in is a grant on a session made with create(); it now names its device, and the
// same rule ends the login's other devices of that kind in that application.
const PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const PHONE = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';

async function open() {
  const db = new PGlite();
  await db.exec(`CREATE TABLE app_metadata(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE auth_sessions(token UUID PRIMARY KEY,session_public_id TEXT UNIQUE DEFAULT gen_random_uuid()::text,
    role TEXT,employee_name TEXT,login_name TEXT,user_type TEXT,assigned_role TEXT,permissions JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW(),last_seen_at TIMESTAMPTZ DEFAULT NOW(),ip_address TEXT,device_id TEXT,user_agent TEXT);`);
  const query = (sql, args) => !args && sql.includes(';') ? db.exec(sql) : db.query(sql, args);
  const pool = {query, connect: async () => ({query, release() {}})};
  await initializeSingleLogin(pool);
  const store = createSessionStore(pool);
  // As issueGrant does it: the session first, then its device.
  const signIn = async (login, application, device) => {
    const token = randomUUID();
    await store.create({token, login, name: login, role: 'normal', permissions: {application}});
    const ended = device ? await store.claimDevice(token, device) : 0;
    return {token, ended};
  };
  const live = async token => (await db.query(`SELECT 1 FROM auth_sessions s JOIN user_current_sessions c ON c.session_id=s.session_public_id WHERE s.token=$1`, [token])).rows.length === 1;
  return {db, store, signIn, live};
}

test('an HR or MIS sign-in on another computer ends the first; the same computer, a mobile and another user stay', async () => {
  const {db, store, signIn, live} = await open();
  try {
    for (const application of ['HR', 'MIS']) {
      const first = await signIn('SiteHr', application, {deviceId: 'BDMS-OFFICEPC000001', userAgent: PC, ipAddress: '10.0.0.1'});
      const sameAgain = await signIn('SiteHr', application, {deviceId: 'BDMS-OFFICEPC000001', userAgent: PC});
      assert.equal(sameAgain.ended, 0);
      assert.ok(await live(first.token), `${application}: a second sign-in on the same computer keeps the first`);
      const phone = await signIn('SiteHr', application, {deviceId: 'BDMS-OWNPHONE000001', userAgent: PHONE});
      assert.ok(await live(first.token), `${application}: a mobile does not end the computer`);
      const other = await signIn('OtherUser', application, {deviceId: 'BDMS-OFFICEPC000001', userAgent: PC});
      const second = await signIn('SiteHr', application, {deviceId: 'BDMS-HOMELAPTOP0001', userAgent: PC});
      assert.equal(second.ended, 2, `${application}: both sign-ins of the first computer are ended`);
      assert.deepEqual([await live(first.token), await live(sameAgain.token), await live(phone.token), await live(other.token), await live(second.token)],
        [false, false, true, true, true], `${application}: only that login's other computer is signed out`);
      assert.equal((await store.replacedByNewDevice(first.token)).kind, 'computer');
    }
    // One application never ends another: after all of the above the HR sign-in on the laptop is still open.
    const {rows} = await db.query(`SELECT application,count(*)::int AS open FROM user_current_sessions WHERE login='sitehr' GROUP BY 1 ORDER BY 1`);
    assert.deepEqual(rows, [{application: 'HR', open: 2}, {application: 'MIS', open: 2}]);
  } finally { await db.close(); }
});

test('a sign-in that names no device ends nobody and is not ended (the leave workspace opened inside Pulse)', async () => {
  const {db, store, signIn, live} = await open();
  try {
    const leave = await signIn('SiteHr', 'HR', null);
    const pc = await signIn('SiteHr', 'HR', {deviceId: 'BDMS-OFFICEPC000001', userAgent: PC});
    assert.equal(pc.ended, 0);
    assert.ok(await live(leave.token));
    assert.equal(await store.claimDevice(randomUUID(), {deviceId: ''}), 0);
    assert.equal(await store.claimDevice('not-a-token', {deviceId: 'BDMS-OFFICEPC000001'}), 0);
  } finally { await db.close(); }
});

test('the device of a sign-in request: Pulse\'s header first, else HR Pulse\'s body, never a malformed one', () => {
  const req = (headers, body) => ({headers, body, ip: '10.1.2.3'});
  assert.deepEqual(grantDevice(req({'x-bdms-device-id': 'BDMS-ABCDEF0123456789', 'user-agent': PC}, {deviceId: 'other-device-id', userAgent: PHONE})),
    {deviceId: 'BDMS-ABCDEF0123456789', userAgent: PC, ipAddress: '10.1.2.3'}, 'Pulse\'s own page: its header and its own browser');
  assert.deepEqual(grantDevice(req({'user-agent': 'node'}, {deviceId: 'BDMS-ABCDEF0123456789', userAgent: PHONE})),
    {deviceId: 'BDMS-ABCDEF0123456789', userAgent: PHONE, ipAddress: '10.1.2.3'}, 'passed on by Pulse-II\'s server: the browser\'s words come in the body');
  assert.equal(grantDevice(req({'user-agent': PC}, {deviceId: 'BDMS-ABCDEF0123456789'})).userAgent, PC, 'HR Pulse\'s own address without the words: the request\'s browser');
  for (const bad of ['', 'short', 'has space in it', 'x'.repeat(81), "a';DROP TABLE x;--"]) assert.equal(grantDevice(req({}, {deviceId: bad})), null, bad);
  assert.equal(grantDevice(req({}, {deviceId: 12345678})), null);
  assert.equal(grantDevice(req({}, undefined)), null);
});

test('every MIS and HR sign-in names its device, and the browser shares one ID across the Caliber addresses', async () => {
  const [identity, handoff, one, ui] = await Promise.all(['pulse-application-identity.mjs', 'mis-login-handoff.mjs', 'caliber-one-signin.mjs', 'src/main.jsx']
    .map(file => readFile(new URL('../' + file, import.meta.url), 'utf8')));
  assert.match(identity, /issueGrant\(row,application,profile,\{remember:req\.body\?\.remember===true,device:grantDevice\(req\)\}\)/, 'password sign-in');
  assert.equal(handoff.match(/device:identity\.grantDevice\?\.\(req\)/g)?.length, 2, 'Telegram approval and Telegram code');
  assert.match(one, /FROM auth_sessions WHERE token=\$1',\[pulseToken\]\)[\s\S]{0,200}issueGrant\(row,'MIS',profile,\{remember:rememberDevice,device\}\)/, 'MIS opened from a Pulse sign-in');
  // The leave workspace inside Pulse rides beside the person's HR sign-in: it must not name a device.
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(server, /issueGrant\(row,'HR',profile,\{scope:'leave'\}\)/);
  assert.match(ui, /caliber_device=\$\{encodeURIComponent\(id\)\}; Domain=\.cmll\.in; Path=\/; Max-Age=31536000; Secure; SameSite=Lax/);
});
