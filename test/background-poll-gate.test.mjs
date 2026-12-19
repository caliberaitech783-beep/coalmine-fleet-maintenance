import {EventEmitter} from 'node:events';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createBackgroundPollGate} from '../background-poll-gate.mjs';

test('a burst of background polls leaves user writes and other routes free to run',()=>{
  const gate=createBackgroundPollGate();
  const started=[];
  const request=(path,method='GET')=>{
    const res=new EventEmitter();
    const id=Symbol(path);
    gate.middleware({path,method},res,()=>started.push(id));
    return {res,id};
  };
  const polls=Array.from({length:50},()=>request('/api/session-messages'));
  assert.equal(started.length,3);
  assert.deepEqual(gate.stats,{slots:3,active:3,waiting:47});
  assert.ok(started.includes(request('/api/requests','POST').id));
  assert.ok(started.includes(request('/api/remote-assistance/id/commands').id));
  polls[3].res.destroyed=true;
  polls[3].res.emit('close');
  polls[0].res.emit('finish');
  polls[0].res.emit('close');
  assert.ok(started.includes(polls[4].id));
  assert.ok(!started.includes(polls[3].id));
  assert.deepEqual(gate.stats,{slots:3,active:3,waiting:45});
  for(const {res} of polls.slice(1))res.emit('finish');
  assert.deepEqual(gate.stats,{slots:3,active:0,waiting:0});
});

test('notification long polls release their slot before waiting for an event',()=>{
  const gate=createBackgroundPollGate({concurrency:1});
  const first={method:'GET',path:'/api/notifications'};
  const firstRes=new EventEmitter();
  const secondRes=new EventEmitter();
  let secondStarted=false;
  gate.middleware(first,firstRes,()=>{});
  gate.middleware({method:'GET',path:'/api/notifications'},secondRes,()=>{secondStarted=true;});
  assert.equal(secondStarted,false);
  first.releaseBackgroundPoll();
  assert.equal(secondStarted,true);
  firstRes.emit('finish');
  assert.equal(gate.stats.active,1);
  secondRes.emit('close');
  assert.equal(gate.stats.active,0);
});
