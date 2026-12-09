import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {requestWithEquipmentMasterDetails} from '../request-equipment.mjs';
import {requestsWithDoorNumbers} from '../equipment-door.mjs';

test('LMV doors survive API enrichment and every workspace request status', async () => {
  const server = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const start = server.indexOf('async function attachDailyRemarks(');
  const body = server.slice(start, server.indexOf('\n}', start) + 2);
  const lmv = {equipmentName:'LMV12 - MH34AB1234', reg:'MH34AB1234', chassisNo:'LMV-CH12', currentLocation:'Mine', group:'LMV'};
  const equipment = {door:'EX1', chassisNo:'EX-CH1', currentLocation:'Mine'};
  const client = {async query(sql) {
    if (sql.includes('FROM master_records')) {
      assert.match(sql, /master_name IN \('Equipment master','LMV master'\)/);
      return {rows:[equipment,lmv].map(record_data => ({record_data}))};
    }
    return {rows:[]};
  }};
  const attach = new Function('requestsWithDoorNumbers', 'approvedDelayedReason', `${body}; return attachDailyRemarks;`)(requestsWithDoorNumbers, value => value);
  for (const status of ['Pending','Accepted','In progress','Closed']) {
    const original = {ref:'REQ-LMV', status, door:'MH34AB1234', chassis:'LMV-CH12', site:'Mine'};
    const [apiRow] = await attach([original], client);
    const row = requestWithEquipmentMasterDetails(apiRow, [equipment,lmv]);
    assert.equal(row.door, lmv.equipmentName);
    assert.equal(row.status, status);
    assert.equal(original.door, 'MH34AB1234');
  }
});

test('workspace resolves LMV doors with both master feeds', () => {
  const source = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
  const normal = source.slice(source.indexOf('function Normal('));
  assert.match(normal, /const \[lmvRequestRecords\] = useMasterRecords\("LMV master"\)/);
  assert.match(normal, /\[\.\.\.equipmentRecords, \.\.\.lmvRequestRecords\]/);
  assert.match(normal, /siteRequests\.map\(\(request\)=>requestWithEquipmentMasterDetails\(request,requestFleetRecords\)\)/);
});

test('manager, administrator and report lookups include the scoped LMV fleet', () => {
  const source = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
  for (const [start, end] of [
    ['function ManagerDashboard(', 'function Dashboard('],
    ['function StandardReportsPage(', 'function WhatsAppReport('],
    ['Breakdown = function BreakdownWithMasterEntry(', 'const OriginalEquipment'],
  ]) {
    const offset = source.indexOf(start);
    const section = source.slice(offset, source.indexOf(end, offset + start.length));
    assert.match(section, /useLmvFleet\(/, start);
    assert.match(section, /\[\.\.\.equipmentRecords, \.\.\.lmvRequestRecords\]/, start);
    assert.doesNotMatch(section, /(?:requestWithEquipmentMasterDetails|requestsWithDoorNumbers)\(request[s]?, equipmentRecords\)/, start);
  }
  assert.match(source, /requestsWithDoorNumbers\(scopedBreakdowns,\[\.\.\.scopedEquipment, \.\.\.lmvFleet.records\]\)/);
});
