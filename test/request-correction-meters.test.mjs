import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {requestCorrectionSnapshot,normalizeRequestCorrectionChanges,requestCorrectionAssignments} from '../request-correction-policy.mjs';
test('meter corrections prefill typed and legacy readings without mixing HMR and KMR',()=>{
 const row={meterType:'KMR',closingMeterReading:'150',closingMeterReadings:{HMR:'0'}};
 const snapshot=requestCorrectionSnapshot(row,'onRoad');
 assert.equal(snapshot.closingHmr,'0');assert.equal(snapshot.closingKmr,'150');
 assert.deepEqual(normalizeRequestCorrectionChanges('onRoad',{closingHmr:'2.50',closingKmr:'151'},snapshot),{closingHmr:'2.50',closingKmr:'151'});
 assert.throws(()=>normalizeRequestCorrectionChanges('onRoad',{closingHmr:'-1'},snapshot),/number/);
});
test('approved dual-meter corrections persist both counters and the matching legacy scalar',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`CREATE TABLE maintenance_requests(reference TEXT,closing_meter_readings JSONB,closing_meter_reading TEXT);INSERT INTO maintenance_requests VALUES ('r','{"HMR":"10","KMR":"100","extra":"kept"}','100');`);
 const values=[];const assignments=requestCorrectionAssignments('onRoad',{closingHmr:'11',closingKmr:'105'},{meterType:'KMR'},values);values.push('r');
 await db.query(`UPDATE maintenance_requests SET ${assignments.join(',')} WHERE reference=$${values.length}`,values);
 const {rows}=await db.query('SELECT * FROM maintenance_requests');
 assert.deepEqual(rows[0].closing_meter_readings,{HMR:'11',KMR:'105',extra:'kept'});assert.equal(rows[0].closing_meter_reading,'105');
 const snapshot=requestCorrectionSnapshot({meterType:'HMR',openingMeterReadings:{HMR:'25',KMR:'300'}},'maintenanceAcceptance');
 assert.equal(snapshot.openingHmr,'25');assert.equal(snapshot.openingKmr,'300');
});
