import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createNotificationFeed} from '../notification-feed.mjs';
import {preflight,ready} from '../scripts/pulse-release-readiness.mjs';
const h={status:'ok',database:'connected',commit:'trial',scheduledJobsEnabled:false,
 performance:{signInPool:{waiting:0},dashboardPool:{waiting:0},databasePool:{waiting:0}}};
test('release requires three consecutive healthy samples with correct slot, commit and free queues',async()=>{
 assert.equal(ready(h,'wrong',true),false);
 assert.equal(ready(h,'trial',false),false);
 let calls=0;
 const options={live:'live',stage:'stage',sha:'trial',wait:async()=>{},read:async url=>{
   if(url==='live')return {...h,scheduledJobsEnabled:true};
   calls++;
   if(calls===3)return {...h,performance:{...h.performance,signInPool:{waiting:1}}};
   return h;
 }};
 await preflight(options);
 assert.equal(calls,6);
 await assert.rejects(preflight({...options,read:async()=>({...h,status:'starting'}),attempts:4}),/cancelled/);
});
test('notification deadline accounts for time already queued and still receives immediate events',async()=>{
 const client=new EventEmitter();client.query=async()=>{};
 const subscribe=createNotificationFeed({connect:async()=>client});
 const response=new EventEmitter();
 const expired=await subscribe('me',response,Date.now()-5000);
 await expired.promise;expired.close();
 const active=await subscribe('me',response,Date.now()+20000);
 client.emit('notification',{channel:'bdms_notifications',payload:'me'});
 await active.promise;active.close();
 assert.equal(response.listenerCount('close'),0);
});
