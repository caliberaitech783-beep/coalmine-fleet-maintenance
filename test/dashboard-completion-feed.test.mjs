import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
test('dashboard projection retains saved work completion for closed requests',async t=>{
 const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 const code=server.slice(server.indexOf('const dashboardRequestProjection='),server.indexOf('const infoPulseProjection='));
 const requestProjection='reference AS ref,status,maintenance_work AS "maintenanceWork"';
 const projection=new Function('requestProjection',`${code};return dashboardRequestProjection;`)(requestProjection);
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`CREATE TABLE maintenance_requests(reference TEXT,status TEXT,maintenance_work TEXT);INSERT INTO maintenance_requests VALUES ('closed','Closed','Engine repaired and tested'),('open','Open','');`);
 const {rows}=await db.query(`SELECT ${projection} FROM maintenance_requests ORDER BY reference`);
 assert.deepEqual(rows,[{ref:'closed',status:'Closed',maintenanceWork:'Engine repaired and tested'},{ref:'open',status:'Open',maintenanceWork:''}]);
});
