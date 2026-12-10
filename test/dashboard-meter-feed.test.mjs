import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {breakdownMeterFields} from '../breakdown-meter-columns.mjs';
test('BD Balance retains both dashboard meter maps, zero readings and legacy fallback',async t=>{
 const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 const code=server.slice(server.indexOf('const dashboardRequestProjection='),server.indexOf('const infoPulseProjection='));
 const requestProjection='reference AS ref,meter_type AS "meterType",opening_meter_reading AS "openingMeterReading",opening_meter_readings AS "openingMeterReadings",closing_meter_readings AS "closingMeterReadings"';
 const projection=new Function('requestProjection',`${code};return dashboardRequestProjection;`)(requestProjection);
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`CREATE TABLE maintenance_requests(reference TEXT,meter_type TEXT,opening_meter_reading TEXT,opening_meter_readings JSONB,closing_meter_readings JSONB);INSERT INTO maintenance_requests VALUES ('dual','KMR','301704','{"HMR":"5000","KMR":"301704"}','{"HMR":"5001","KMR":"301710"}'),('zero','KMR','0','{"HMR":"0","KMR":"0"}','{}'),('legacy','KMR','100','{}','{}');`);
 const {rows}=await db.query(`SELECT ${projection} FROM maintenance_requests ORDER BY reference`);
 const fields=rows.map(row=>breakdownMeterFields({...row,equipmentGroup:'Tippers'}));
 assert.deepEqual(fields[0],{hmr:'5000',kmr:'301704',closingHmr:'5001',closingKmr:'301710'});
 assert.equal(fields[1].kmr,'100');assert.equal(fields[1].hmr,undefined);
 assert.equal(fields[2].hmr,'0');assert.equal(fields[2].kmr,'0');
});
