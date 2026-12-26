import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import express from 'express';
import { registerDieselSharedSignIn } from '../diesel-shared-signin.mjs';
import { protectDeletionPool } from '../deletion-approval.mjs';
import { DIESEL_BLOCKING_STATUSES, dieselBreakdownFeed, dieselBreakdownQuery } from '../diesel-breakdown-feed.mjs';

test('Diesel reads the vehicles under breakdown with the shared secret only: open, in progress and awaiting parts', async () => {
  const database = new PGlite();
  await database.exec(`CREATE TABLE maintenance_requests (reference TEXT, door_number TEXT, registration_number TEXT, status TEXT, site TEXT,
    started_at TIMESTAMPTZ, archived_at TIMESTAMPTZ, complaint TEXT, driver_name TEXT,
    owner_name TEXT, created_at TIMESTAMPTZ, closed_at TIMESTAMPTZ, verified_at TIMESTAMPTZ, running_bd_at TIMESTAMPTZ)`);
  await database.exec(`INSERT INTO maintenance_requests VALUES
    ('BD-1','B12','MH34AB1234','In progress','Jayant OC','2026-12-14T03:00:00Z',NULL,'private complaint','private driver'),
    ('BD-2','B13','MH34AB1235','Running BD','Jayant OC','2026-12-14T03:00:00Z',NULL,'',''),
    ('BD-3','B14','MH34AB1236','Closed','Jayant OC','2026-12-13T03:00:00Z',NULL,'',''),
    ('BD-4','B15','MH34AB1237','Awaiting parts','Sasti OC','2026-12-12T03:00:00Z',NULL,'',''),
    ('BD-5','B16','MH34AB1238','Open','Sasti OC','2026-12-12T03:00:00Z','2026-12-13T00:00:00Z','','')`);
  const read = async () => dieselBreakdownFeed((await database.query(dieselBreakdownQuery, [DIESEL_BLOCKING_STATUSES])).rows);
  const app = express(); app.use(express.json());
  const secret = 's'.repeat(43);
  const issuer = registerDieselSharedSignIn(app, { pool: protectDeletionPool(database), secret, enabled: '1', requireSession: (_q, _s, next) => next(),
    readSession: async () => null, checkLocation: async () => false, readEmployee: async () => null, readBreakdowns: read });
  await issuer.initialize();
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const post = token => fetch('http://127.0.0.1:' + server.address().port + '/api/diesel-sso/breakdowns', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: '{}' });
    assert.equal((await post('wrong')).status, 401);
    const { breakdowns } = await (await post(secret)).json();
    assert.deepEqual(breakdowns.map(row => [row.reference, row.door, row.reg, row.status, row.site]),
      [['BD-1', 'B12', 'MH34AB1234', 'In progress', 'Jayant OC'], ['BD-4', 'B15', 'MH34AB1237', 'Awaiting parts', 'Sasti OC']]);
    assert.equal(breakdowns[0].since, '2026-12-14T03:00:00.000Z');
    assert.ok(!JSON.stringify(breakdowns).includes('private'), 'no complaint or driver details leave Pulse');
  } finally { server.close(); await database.close(); }
});

test('a breakdown Pulse itself no longer shows or counts is not sent to Diesel', async () => {
  const database = new PGlite();
  try {
    await database.exec(`CREATE TABLE maintenance_requests (reference TEXT, door_number TEXT, registration_number TEXT DEFAULT '', status TEXT, site TEXT DEFAULT 'Sasti OC',
      started_at TIMESTAMPTZ DEFAULT '2026-09-09T03:00:00Z', archived_at TIMESTAMPTZ, owner_name TEXT DEFAULT 'Site User', created_at TIMESTAMPTZ DEFAULT '2026-12-01T03:00:00Z',
      closed_at TIMESTAMPTZ, verified_at TIMESTAMPTZ, running_bd_at TIMESTAMPTZ)`);
    const add = (reference, door, status, more = {}) => {
      const row = { reference, door_number: door, status, ...more }, keys = Object.keys(row);
      return database.query(`INSERT INTO maintenance_requests (${keys}) VALUES (${keys.map((_, index) => '$' + (index + 1))})`, Object.values(row));
    };
    await add('REQ-1788930790041', 'PL63- MH34CD4480', 'Open');
    await add('REQ-OLD-OWNER', 'T1', 'Open', { owner_name: 'Stupal Moon', created_at: '2026-09-09T12:54:44Z' });
    await add('REQ-CLOSED-TIME', 'T2', 'Open', { closed_at: '2026-12-02T03:00:00Z' });
    await add('REQ-VERIFIED', 'T3', 'In progress', { verified_at: '2026-12-02T03:00:00Z' });
    await add('REQ-NEW-OWNER', 'T4', 'Open', { owner_name: 'Stupal Moon', created_at: '2026-09-09T12:54:45Z' });
    await add('REQ-BACK-IN-REPAIR', 'T5', 'In progress', { running_bd_at: '2026-12-02T03:00:00Z', verified_at: '2026-12-03T03:00:00Z' });
    await add('REQ-PL63-NEW', 'PL63- MH34CD4480', 'Awaiting parts');
    const sent = dieselBreakdownFeed((await database.query(dieselBreakdownQuery, [DIESEL_BLOCKING_STATUSES])).rows);
    assert.deepEqual(sent.map(row => row.reference).sort(), ['REQ-BACK-IN-REPAIR', 'REQ-NEW-OWNER', 'REQ-PL63-NEW'], 'real breakdowns stay, stale ones go');
    assert.deepEqual(Object.keys(sent[0]).sort(), ['door', 'reference', 'reg', 'since', 'site', 'status'], 'nothing more leaves Pulse');
  } finally { await database.close(); }
});
