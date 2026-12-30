import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {initializeSingleLogin} from '../single-login.mjs';
import {installPulseApplicationIdentity, HR_ELSEWHERE} from '../pulse-application-identity.mjs';
import {createSessionStore} from '../auth-session.mjs';
import {hashPassword} from '../password-auth.mjs';

// 30 Dec 2026: "make HR form and Pulse sign-ins end each other too". HR Pulse is signed in to either on its own
// form (an HR session) or from a Pulse sign-in (a grant riding on the Pulse session). The newer of the two on
// another device of the same kind ends the older; the same device, a mobile beside a computer, another user and a
// sign-in that names no device are left alone.
const PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const PHONE = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';
const password = 'existing-pulse-password';
const person = login => ({login, employee: login, userType: 'Mobile User', userRoles: 'Production User', passwordHash: hashPassword(password),
  hrAccess: true, hrDesktopAccess: ['Dashboard'], hrMobileAccess: ['Holiday & Leave'], hrAccountStatus: 'Active'});

async function open() {
  const db = new PGlite();
  await db.exec(`CREATE TABLE app_metadata(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE master_records(id BIGSERIAL PRIMARY KEY,master_name TEXT,record_data JSONB,created_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE auth_sessions(token UUID PRIMARY KEY,session_public_id TEXT UNIQUE DEFAULT gen_random_uuid()::text,
    role TEXT,employee_name TEXT,login_name TEXT,user_type TEXT,assigned_role TEXT,permissions JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW(),last_seen_at TIMESTAMPTZ DEFAULT NOW(),ip_address TEXT,device_id TEXT,user_agent TEXT);`);
  const pool = {query: (sql, params) => !params && sql.split(';').filter(part => part.trim()).length > 1 ? db.exec(sql) : db.query(sql, params)};
  await initializeSingleLogin(pool);
  const routes = new Map();
  const store = createSessionStore(pool);
  const identity = installPulseApplicationIdentity({post: (url, handler) => routes.set(url, handler), options() {}}, {pool, sessionStore: store});
  await identity.initialize();
  const rows = {};
  for (const login of ['SITE.HR', 'OTHER.HR']) {
    await db.query("INSERT INTO master_records(master_name,record_data) VALUES('Users & employees',$1)", [JSON.stringify(person(login))]);
    rows[login] = (await db.query("SELECT id,record_data FROM master_records WHERE record_data->>'login'=$1", [login])).rows[0];
  }
  const call = async (action, body) => {
    let status = 200, value;
    const res = {set() {}, vary() {}, status(code) { status = code; return this; }, json(data) { value = data; }, end() {}};
    await routes.get('/api/integrations/hr/' + action)({body, method: 'POST', headers: {origin: 'https://hrpulse.cmll.in'}, ip: '127.0.0.1'}, res, error => { throw error; });
    return {status, value};
  };
  // Sign-ins are made one after another in real life; the test says so itself, a minute apart.
  let clock = 0;
  const stamp = async token => db.query("UPDATE auth_sessions SET created_at=NOW()-INTERVAL '1 hour'+make_interval(mins=>$2::int) WHERE token=$1", [token, ++clock]);
  // HR Pulse's own form: the device ID and the browser's words come in the body.
  const form = async (login, device) => {
    const signed = await call('authenticate', {username: login, password, ...(device ? {deviceId: device.deviceId, userAgent: device.userAgent} : {})});
    assert.equal(signed.status, 200);
    // Earlier sign-ins are stamped into the past hour, so the one just made is the newest.
    const {rows: [made]} = await db.query("SELECT token FROM auth_sessions WHERE permissions->>'application'='HR' ORDER BY created_at DESC LIMIT 1");
    return {grant: signed.value.grant, token: made.token};
  };
  // A Pulse sign-in on a device, as the Pulse sign-in page leaves it.
  const pulse = async (login, device) => {
    const token = randomUUID();
    await store.create({token, role: 'normal', name: login, login, userType: 'Mobile User', assignedRole: 'Production User', permissions: {}});
    if (device) await store.touch(token, device);
    await stamp(token);
    return token;
  };
  const ok = async grant => (await call('validate', {grant})).status === 200;
  const pulseLive = async token => Boolean(await store.get(token));
  return {db, store, identity, rows, form, pulse, stamp, ok, pulseLive};
}

const officePc = {deviceId: 'BDMS-OFFICEPC000001', userAgent: PC}, homePc = {deviceId: 'HR-HOMELAPTOP00001', userAgent: PC}, phone = {deviceId: 'HR-OWNPHONE0000001', userAgent: PHONE};

test('a password typed on HR Pulse\'s form on another computer ends the HR opened from Pulse, not the Pulse sign-in', async () => {
  const {db, identity, rows, form, pulse, stamp, ok, pulseLive} = await open();
  try {
    const office = await pulse('SITE.HR', officePc);
    const riding = (await identity.attachPulseSessionGrant(rows['SITE.HR'], 'HR', office)).grant;
    assert.ok(await ok(riding), 'HR is open from the Pulse sign-in at the office');
    const otherUser = await pulse('OTHER.HR', officePc);
    const otherRiding = (await identity.attachPulseSessionGrant(rows['OTHER.HR'], 'HR', otherUser)).grant;

    const home = await form('SITE.HR', homePc);
    await stamp(home.token);
    assert.equal(await ok(riding), false, 'the office HR is signed out');
    assert.ok(await pulseLive(office), 'Pulse itself stays signed in at the office');
    assert.ok(await ok(home.grant), 'the form sign-in at home is in');
    assert.ok(await ok(otherRiding), 'another user on the office computer is not touched');

    // The office page asks Pulse for HR again by itself: refused, so it cannot sign the home laptop out.
    await assert.rejects(identity.attachPulseSessionGrant(rows['SITE.HR'], 'HR', office), error => error.code === HR_ELSEWHERE && error.status === 409);
    assert.ok(await ok(home.grant), 'the home sign-in still stands after the office asked again');
    const {rows: left} = await db.query("SELECT 1 FROM application_identity_grants WHERE pulse_session AND user_id=$1", [rows['SITE.HR'].id]);
    assert.equal(left.length, 0, 'no HR grant was left on the office Pulse sign-in');
  } finally { await db.close(); }
});

test('HR opened from a newer Pulse sign-in on another computer ends the form sign-in, and that device is told why', async () => {
  const {db, store, identity, rows, form, pulse, stamp, ok} = await open();
  try {
    const home = await form('SITE.HR', homePc);
    await stamp(home.token);
    const mobile = await form('SITE.HR', phone);
    await stamp(mobile.token);
    const otherUser = await form('OTHER.HR', homePc);
    const noDevice = await form('SITE.HR', null);
    const office = await pulse('SITE.HR', officePc);
    const riding = (await identity.attachPulseSessionGrant(rows['SITE.HR'], 'HR', office)).grant;
    assert.ok(await ok(riding), 'HR opens from the newer Pulse sign-in');
    assert.equal(await ok(home.grant), false, 'the form sign-in on the other computer is ended');
    assert.equal((await store.replacedByNewDevice(home.token)).kind, 'computer');
    assert.ok(await ok(mobile.grant), 'the mobile stays: one computer and one mobile');
    assert.ok(await ok(otherUser.grant), 'another user on the home laptop stays');
    assert.ok(await ok(noDevice.grant), 'a sign-in that named no device stays');
  } finally { await db.close(); }
});

test('the same computer keeps both kinds; a mobile and a computer do not end each other; no device ends nobody', async () => {
  const {db, identity, rows, form, pulse, stamp, ok} = await open();
  try {
    const office = await pulse('SITE.HR', officePc);
    const riding = (await identity.attachPulseSessionGrant(rows['SITE.HR'], 'HR', office)).grant;
    const sameMachine = await form('SITE.HR', {deviceId: officePc.deviceId, userAgent: PC});
    await stamp(sameMachine.token);
    const mobile = await form('SITE.HR', phone);
    await stamp(mobile.token);
    const bare = await form('SITE.HR', null);
    await stamp(bare.token);
    assert.deepEqual([await ok(riding), await ok(sameMachine.grant), await ok(mobile.grant), await ok(bare.grant)], [true, true, true, true]);
    // Opening HR again on the office computer is allowed: nothing newer was typed on another computer.
    const again = (await identity.attachPulseSessionGrant(rows['SITE.HR'], 'HR', office)).grant;
    assert.deepEqual([await ok(again), await ok(sameMachine.grant), await ok(mobile.grant)], [true, true, true]);
    // A Pulse sign-in that names no device opens HR and ends nobody.
    const nameless = await pulse('SITE.HR', null);
    const opened = (await identity.attachPulseSessionGrant(rows['SITE.HR'], 'HR', nameless)).grant;
    assert.deepEqual([await ok(opened), await ok(sameMachine.grant), await ok(mobile.grant)], [true, true, true]);
  } finally { await db.close(); }
});
