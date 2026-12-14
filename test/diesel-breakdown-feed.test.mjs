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
    started_at TIMESTAMPTZ, archived_at TIMESTAMPTZ, complaint TEXT, driver_name TEXT)`);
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
