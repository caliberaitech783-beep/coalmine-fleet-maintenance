import test from 'node:test';
import assert from 'node:assert/strict';
import {createProbeLane} from '../session-probes.mjs';
import {singleProbe,backoff} from '../src/probe-control.mjs';
import {fetchWithTransientRetry} from '../src/api-transient-retry.mjs';

test('simultaneous tabs share only outstanding status, revocation and exceptions are fresh',async()=>{
 const lane=createProbeLane();
 let reads=0;
 const all=await Promise.all(Array.from({length:500},()=>lane.status('A',()=>++reads)));
 assert.equal(reads,1);
 assert.ok(all.every(Boolean));
 assert.equal(await lane.status('A',()=>null),false);
 await assert.rejects(lane.status('A',()=>{throw Error('offline')}),/offline/);
 assert.deepEqual(await Promise.all([lane.status('A',()=>null),lane.status('B',()=>({}))]),[false,true]);
});
test('background work leaves one of three clients available and expired jobs never run',async()=>{
 const lane=createProbeLane({maxQueue:1,maxWait:15});
 const holds=[];
 const jobs=[1,2].map(()=>lane.run(()=>new Promise(done=>holds.push(done))));
 let ran=false;
 const queued=lane.run(()=>{ran=true;});
 assert.equal(lane.stats.active,2);
 await assert.rejects(lane.run(()=>{}),{code:'PROBE_BUSY'});
 await assert.rejects(queued,{code:'PROBE_BUSY'});
 holds.forEach(done=>done());
 await Promise.all(jobs);
 assert.equal(ran,false);
 assert.equal(lane.stats.waiting,0);
});
test('focus storms and transport retries cannot multiply background reads',async()=>{
 let n=0,time=0;
 const check=singleProbe(async()=>{n++;return {status:503}},()=>time);
 await Promise.all(Array.from({length:200},check));
 await check();assert.equal(n,1);
 time=7000;await check();assert.equal(n,2);
 assert.equal(backoff(10,()=>0),60000);
 for(const path of ['/api/session-status','/api/notifications?wait=1']){
   const result=await fetchWithTransientRetry(async()=>({status:503}),path,{}, {sleep:()=>assert.fail('nested retry')});
   assert.equal(result.status,503);
 }
});
