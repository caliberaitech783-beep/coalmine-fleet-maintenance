import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareEquipmentApproval,verifyEquipmentApproval} from '../equipment-master-approval.mjs';
import {equipmentRecipients} from '../telegram-approvals.mjs';

const accounts=['thakur@1990','ritik','kishor'].map((login,i)=>({login,chat:String(i+1)}));
const secret='x'.repeat(48);
test('equipment selection requires the exact linked logins in three private chats',async()=>{
  const query=async()=>({rows:[...accounts,{login:'other',chat:'4'}]});
  assert.deepEqual(await equipmentRecipients({query}),accounts);
  await assert.rejects(equipmentRecipients({query:async()=>({rows:accounts.slice(1)})}),/three/);
});
for(const {login} of accounts)test(login+' can approve once and invalidate every remaining code',()=>{
  const {request,recipients}=prepareEquipmentApproval({accounts,secret,now:0});
  const code=recipients.find(r=>r.login===login).code;
  assert.equal(verifyEquipmentApproval(request,{secret,code,now:600000}),'closed');
  assert.equal(verifyEquipmentApproval(request,{secret,code,now:1}),'approved');
  assert.equal(request.approvedBy,login);
  for(const r of recipients)assert.equal(verifyEquipmentApproval(request,{secret,code:r.code,now:2}),'closed');
});
test('legacy shared codes cannot approve',()=>{
  assert.equal(verifyEquipmentApproval({status:'pending',sharedApproval:{}},{secret,code:'123456'}),'closed');
});
