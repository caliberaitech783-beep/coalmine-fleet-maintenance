import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildClosureFollowupReport} from '../src/closure-followup-report.mjs';

const parent={ref:'P',door:'D1',chassis:'C1',site:'Mine',category:'WGM',start:'2026-12-01 08:00:00',closedAt:'2026-12-01 10:00:00',closedBy:'Mechanic',linkedRequestReferences:['N']};
const child={ref:'N',door:'D1',chassis:'C1',site:'Mine',category:'SCHEDULED SERVICE',start:'2026-12-01 10:00:00',status:'Open',complaint:'250 hour service',linkedRequestReferences:['P']};
test('both service directions and other follow-up repairs retain the original and new details',()=>{
  for(const [source,target] of [['WGM','Scheduled'],['Scheduled','WGM'],['WGM','Breakdown']]){
    const report=buildClosureFollowupReport([{...parent,classification:{repairType:source}},{...child,classification:{repairType:target,breakdownCategory:target,breakdownSubCategory:'Component'}}]);
    assert.equal(report.category,'maintenance');assert.equal(report.rows.length,1);
    const row=report.rows[0];assert.equal(row.originalRef,'P');assert.equal(row.ref,'N');
    assert.equal(row.followupRepairType,target);assert.equal(row.originalRepairType,source);
    assert.equal(row.followupSubCategory,'Component');assert.equal(report.dateValue(row),child.start);
    assert.equal(report.columns.find(c=>c.key==='complaint').value(row),child.complaint);
  }
});
test('concurrent links, missing parents, wrong vehicles, invalid dates and unrelated closures are excluded',()=>{
  for(const changed of [{start:'2026-12-01 09:00:00'},{start:'invalid'},{door:'OTHER',chassis:'OTHER'},{linkedRequestReferences:[]},{linkedRequestReferences:['MISSING']}])assert.equal(buildClosureFollowupReport([parent,{...child,...changed}]).rows.length,0);
  assert.equal(buildClosureFollowupReport([{...parent,category:'Breakdown'},child]).rows.length,0);
  assert.equal(buildClosureFollowupReport([{...parent,linkedRequestReferences:[]},child]).rows.length,0);
});
test('chains produce one row per follow-up, without duplicating reciprocal or repeated links',()=>{
  const middle={...child,category:'Scheduled Service',closedAt:'2026-12-01 11:00:00',linkedRequestReferences:['P','P','LAST']};
  const last={...child,ref:'LAST',category:'ENGINE',start:middle.closedAt,linkedRequestReferences:['N']};
  const rows=buildClosureFollowupReport([parent,middle,last]).rows;
  assert.deepEqual(rows.map(r=>[r.originalRef,r.ref]),[['N','LAST'],['P','N']]);
  assert.equal(buildClosureFollowupReport([middle,last]).rows.length,1);
});
test('report is registered with the shared maintenance filters and exports',()=>{
  const source=readFileSync(new URL('../src/main.jsx',import.meta.url),'utf8');
  assert.match(source,/const reportGroups = \[\s*buildClosureFollowupReport\(reportRequests,equipmentRecords\)/);
});
