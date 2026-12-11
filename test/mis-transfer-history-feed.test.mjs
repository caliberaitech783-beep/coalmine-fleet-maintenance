import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const source=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const implementation=source.split('readTransfers:async profile=>')[1].split('},')[0]+'}';
const create=(pool,context)=>new Function('pool','vehicleTransferAccessContext','transferVisibleToContext','return async profile=>'+implementation)(pool,async()=>context,(record,scope)=>scope.administrator||[record.source,record.destination].includes(scope.site));
test('transfer feed reads only native-workflow-visible history and never writes',async()=>{
 const read=create({query:async sql=>{assert.match(sql,/^SELECT /);return {rows:[{id:8,record_data:{equipmentMasterId:700,source:'Gauri',destination:'Sasti',transferDate:'2026-12-10'}},{id:9,record_data:{source:'Other',destination:'Elsewhere'}}]};}},{canView:true,site:'Sasti'});
 assert.deepEqual(await read({}),[{id:8,equipmentMasterId:700,source:'Gauri',destination:'Sasti',transferDate:'2026-12-10'}]);
});
test('native transfer visibility denial prevents every database read',async()=>{
 await assert.rejects(create({query(){throw Error('must not read');}},{canView:false})({}),/cannot view/);
});
