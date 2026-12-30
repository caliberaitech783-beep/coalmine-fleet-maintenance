import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {initializeSingleLogin} from '../single-login.mjs';
import {createSessionStore, deviceKind} from '../auth-session.mjs';
import {replacedDeviceNotice} from '../src/replaced-device-notice.mjs';
import {createSessionExpiryGuard} from '../src/session-expiry-guard.mjs';

// Director, 30 Dec 2026: the same login may be open many times on one PC, is signed out when it signs in on another
// laptop or mobile, and different users may be signed in on one device. His answers: "One PC + one mobile", "Nobody"
// exempt. This replaces "every login keeps its newest 10 sign-ins" (29 Dec 2026) for sign-ins that carry a device ID.
const PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const PHONE = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';

async function open() {
  const db = new PGlite();
  await db.exec(`CREATE TABLE app_metadata(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE auth_sessions(token UUID PRIMARY KEY,session_public_id TEXT UNIQUE DEFAULT gen_random_uuid()::text,
    role TEXT,employee_name TEXT,login_name TEXT,user_type TEXT,assigned_role TEXT,permissions JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW(),last_seen_at TIMESTAMPTZ DEFAULT NOW(),ip_address TEXT,device_id TEXT,user_agent TEXT);`);
  const query = (sql, args) => {
    // PGlite is single-client; PostgreSQL supplies the transaction lock in production.
    if (/^\s*SELECT pg_advisory_xact_lock/i.test(sql)) return {rows: []};
    return !args && sql.includes(';') ? db.exec(sql) : db.query(sql, args);
  };
  const pool = {query, connect: async () => ({query, release() {}})};
  await initializeSingleLogin(pool);
  const store = createSessionStore(pool);
  const signIn = (login, deviceId, userAgent = PC, permissions = {adminLevel: 'Admin'}) => store.createForVerifiedDevice(
    {token: randomUUID(), login, role: 'super', name: login, userType: 'Super User', assignedRole: '', permissions},
    {deviceId, userAgent, ipAddress: '127.0.0.1'});
  return {db, store, signIn};
}

test('a phone, a tablet and a PC are told apart by the browser\'s own words', () => {
  assert.equal(deviceKind(PC), 'computer');
  assert.equal(deviceKind(PHONE), 'mobile');
  assert.equal(deviceKind(IPHONE), 'mobile');
  assert.equal(deviceKind(''), 'computer');
});

test('one login: any number of tabs on one PC, one PC and one mobile together, another PC or mobile ends the first', async () => {
  const {db, store, signIn} = await open();
  try {
    const pc = await signIn('SiteUser', 'office-pc');
    assert.equal(await signIn('SiteUser', 'office-pc'), pc, 'a second and third tab of the same browser share the sign-in');
    assert.equal(await signIn('SiteUser', 'office-pc'), pc);
    assert.ok(await store.get(pc));

    const phone = await signIn('SiteUser', 'own-phone', PHONE);
    assert.ok(await store.get(pc), 'a mobile does not end the PC');
    assert.ok(await store.get(phone));
    assert.equal(await store.replacedByNewDevice(pc), null, 'a sign-in that is still open was not replaced');

    const laptop = await signIn('SiteUser', 'home-laptop');
    assert.equal(await store.get(pc), null, 'a second PC ends the first PC');
    assert.ok(await store.get(laptop));
    assert.ok(await store.get(phone), 'and leaves the mobile signed in');
    const told = await store.replacedByNewDevice(pc);
    assert.equal(told.kind, 'computer');
    assert.ok(Math.abs(Date.now() - new Date(told.at).getTime()) < 60_000, 'with the time it happened');

    const secondPhone = await signIn('SiteUser', 'other-phone', IPHONE);
    assert.equal(await store.get(phone), null, 'a second mobile ends the first mobile');
    assert.equal((await store.replacedByNewDevice(phone)).kind, 'mobile');
    assert.ok(await store.get(laptop), 'and leaves the PC signed in');
    assert.ok(await store.get(secondPhone));

    const back = await signIn('SiteUser', 'office-pc');
    assert.notEqual(back, pc, 'the first PC signs in again with a new sign-in, never the ended one');
    assert.equal(await store.get(laptop), null, 'and now the laptop is the one signed out');
    assert.equal(await store.replacedByNewDevice(back), null);
  } finally { await db.close(); }
});

test('nobody is exempt: a login on the list of 3 also keeps one PC and one mobile', async () => {
  const {db, store, signIn} = await open();
  try {
    const first = await signIn('MohitChadda', 'pc-1');
    const second = await signIn('MohitChadda', 'pc-2');
    assert.equal(await store.get(first), null);
    assert.ok(await store.get(second));
  } finally { await db.close(); }
});

test('different users on one device do not end each other, and one application does not end another', async () => {
  const {db, store, signIn} = await open();
  try {
    const one = await signIn('UserOne', 'shared-pc');
    const two = await signIn('UserTwo', 'shared-pc');
    assert.ok(await store.get(one), 'a second user on the same PC leaves the first signed in');
    assert.ok(await store.get(two));
    // The same login in another application (its own sign-ins) is not touched by a Pulse sign-in on another PC.
    await signIn('UserOne', 'mis-pc', PC, {application: 'MIS'});
    await signIn('UserOne', 'other-pc');
    const {rows} = await db.query(`SELECT count(*)::int AS open FROM user_current_sessions WHERE login='userone' AND application='MIS'`);
    assert.equal(rows[0].open, 1, 'the MIS sign-in stays');
    assert.equal(await store.get(one), null, 'the Pulse sign-in on the shared PC is the one replaced');
    assert.ok(await store.get(two), 'the other user on that PC is still signed in');
  } finally { await db.close(); }
});

test('a sign-in whose device is not known is neither ended by this rule nor ends another', async () => {
  const {db, store, signIn} = await open();
  try {
    const known = await signIn('SiteUser', 'office-pc');
    const unknown = await signIn('SiteUser', '');
    assert.ok(await store.get(known), 'no device ID: nobody is signed out for it');
    await signIn('SiteUser', 'home-laptop');
    assert.ok(await store.get(unknown), 'and it is not judged as another PC');
    assert.equal(await store.get(known), null);
  } finally { await db.close(); }
});

test('the device that was signed out reads why on the sign-in page', async () => {
  assert.equal(replacedDeviceNotice('computer~2026-12-30T08:35:00.000Z'),
    'This login was signed in on another computer at 30/12/2026, 02:05 pm, so it was signed out here. One computer and one mobile can stay signed in at a time.');
  assert.match(replacedDeviceNotice('mobile~'), /^This login was signed in on another mobile, so it was signed out here\./);
  assert.equal(replacedDeviceNotice('1'), '', 'an ordinary expiry keeps the ordinary words');
  assert.equal(replacedDeviceNotice('tablet~2026-12-30T08:35:00.000Z'), '');

  // The browser's expiry check hands the reason on, and only a reason the server may give.
  const seen = [];
  const answer = body => ({status: 401, redirected: false, headers: {get: () => 'application/json'}, json: async () => body});
  const guard = token => createSessionExpiryGuard({fetch: async () => answer(token.body), getToken: () => token.value, onExpired: (...args) => seen.push(args)});
  const error = 'Your sign-in has expired. Please sign in again.';
  const replaced = {value: 'a', body: {error, replaced: {kind: 'computer', at: '2026-12-30T08:35:00.000Z'}}};
  assert.equal(await guard(replaced).check({status: 401}, {token: 'a'}), true);
  const plain = {value: 'b', body: {error}};
  assert.equal(await guard(plain).check({status: 401}, {token: 'b'}), true);
  const odd = {value: 'c', body: {error, replaced: {kind: 'somewhere'}}};
  assert.equal(await guard(odd).check({status: 401}, {token: 'c'}), true);
  assert.deepEqual(seen, [['a', {kind: 'computer', at: '2026-12-30T08:35:00.000Z'}], ['b', null], ['c', null]]);
});
