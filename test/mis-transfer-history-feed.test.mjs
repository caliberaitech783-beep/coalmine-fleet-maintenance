import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const source=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const implementation=source.split('readMasters:async profile=>')[1].split('},')[0]+'}';
const create=(pool,isBdmsAdministrator=()=>true)=>new Function('pool','currentUserRecord','resolveMobileAccess','isBdmsAdministrator','masterAccessAllows','publicUserRecord','equipmentMasterWithDoor','return async profile=>'+implementation)(pool,async()=>({}),()=>({permissions:{}}),isBdmsAdministrator,()=>true,r=>r,r=>r);
test('MIS master feed reads transfer history with Pulse IDs and never writes it',async()=>{
 let reads=0;
 const read=create({query:async(sql,[names])=>{reads++;assert.match(sql,/^SELECT /);assert.ok(names.includes('Vehicle transfers'));return {rows:[{id:8,master_name:'Vehicle transfers',record_data:{equipmentMasterId:700,transferDate:'2026-12-10',status:'Completed'}}]};}});
 const result=await read({});assert.equal(reads,1);assert.deepEqual(result['Vehicle transfers'],[{id:8,equipmentMasterId:700,transferDate:'2026-12-10',status:'Completed'}]);
});
test('the transfer feed retains the administrator authorization',async()=>{
 const read=create({query(){throw Error('must not read');}},()=>false);
 await assert.rejects(read({}),/not authorised/);
});
