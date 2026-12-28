import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createReliabilityMonitor} from '../pulse-reliability.mjs';
test('rolling API counters age out, separate disconnects and do not count normal waits as slow',()=>{
 let time=0;const monitor=createReliabilityMonitor(()=>time);
 monitor.record(503,4000);monitor.record(504,31000);monitor.record(502,1);monitor.record(0,40000);
 time=60000;monitor.record(200,20);
 assert.deepEqual(monitor.snapshot(),{requests:4,unavailable:1,timeouts:1,other5xx:1,over3s:2,abandoned:1});
 time=900000;assert.deepEqual(monitor.snapshot(),{requests:1,unavailable:0,timeouts:0,other5xx:0,over3s:0,abandoned:0});
 time*=2;assert.equal(monitor.snapshot().requests,0);
});
