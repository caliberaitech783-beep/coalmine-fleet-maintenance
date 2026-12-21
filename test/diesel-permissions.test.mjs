import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dieselProfilePermissions,createDieselAccessReader,dieselAccessEnabled} from '../diesel-permissions.mjs';
import {resolveMobileAccess} from '../mobile-access.mjs';
import {initializeUserCredentials,verifyPassword} from '../password-auth.mjs';

test('Diesel selections preserve explicit empty menus and legacy accounts', () => {
  assert.deepEqual(dieselProfilePermissions({login:'old'}), {});
  assert.deepEqual(dieselProfilePermissions({dieselAccess:true,dieselDesktopAccess:'Dashboard | unknown | Dashboard',dieselMobileAccess:''}), {dieselAccess:true,dieselDesktopAccess:['Dashboard'],dieselMobileAccess:[]});
  assert.equal(dieselProfilePermissions({dieselAccess:false}).dieselAccess, false);
});
test('Diesel reads the current exact account and denies missing or ambiguous identities', async () => {
  let accounts = [{record_data:{login:'operator',dieselAccess:true,dieselDesktopAccess:'Reports'}}];
  const read = createDieselAccessReader({query:async (_sql,params) => {assert.deepEqual(params,['operator']);return {rows:accounts};}});
  assert.deepEqual((await read({login:' OPERATOR '})).dieselDesktopAccess,['Reports']);
  accounts[0].record_data.dieselAccess=false;
  assert.equal((await read({login:'operator'})).dieselAccess,false);
  accounts.push(accounts[0]);
  assert.equal((await read({login:'operator'})).dieselAccess,false);
  accounts=[];
  assert.equal((await read({login:'operator'})).dieselAccess,false);
});
test('Diesel-only accounts cannot gain fleet or Accounts authority', () => {
  const user={userType:'Diesel Application User',dieselAccess:true,userRoles:''};
  const profile=resolveMobileAccess({user});
  assert.equal(profile.userType,'Diesel Application User');
  for(const key of ['readRequests','createRequests','editRequests','deleteRequests','closeRequests','verifyRequests','viewEquipment'])assert.equal(profile.permissions[key],false);
  assert.equal(resolveMobileAccess({user,portal:'accounts'}).userType,'');
  assert.equal(resolveMobileAccess({user:{...user,dieselAccess:false}}).userType,'');
});
test('new Diesel-only users follow the standard mandatory first-password change',()=>{
  const user=initializeUserCredentials({userType:'Diesel Application User',phone:'9000000001'});
  assert.equal(user.mustChangePassword,true);
  assert.equal(verifyPassword('9000000001',user.passwordHash),true);
});
test('Diesel-only form saves a role while retaining existing roles and menu selections', () => {
  const source=readFileSync(new URL('../src/main.jsx',import.meta.url),'utf8');
  const defaults=source.match(/function applyUserRoleDefaults\(record\) \{[\s\S]*?\n\}/)[0];
  const apply=new Function('dieselAccessEnabled',`${defaults};return applyUserRoleDefaults;`)(dieselAccessEnabled);
  const record={userType:'',userGroup:'',userRoles:'',dieselAccess:true,dieselDesktopAccess:'Dashboard',dieselMobileAccess:''};
  apply(record);
  assert.equal(record.userType,'Diesel Application User');
  assert.equal(record.userGroup,'Diesel Application User');
  assert.equal(record.dieselDesktopAccess,'Dashboard');
  assert.equal(record.dieselMobileAccess,'');
});
test('Diesel menus can be narrowed to modules, reports, masters and pages, and older menu-only accounts keep every part', async () => {
  const {normalizedDieselSelection, expandedDieselSelection, toggleDieselSelection, DIESEL_MENU_PARTS} = await import('../diesel-permissions.mjs');
  assert.deepEqual(normalizedDieselSelection('All entries | All entries › Purchase order | Bogus'), ['All entries', 'All entries › Purchase order']);
  assert.equal(expandedDieselSelection('All entries').length, 1 + DIESEL_MENU_PARTS['All entries'].length);
  let picked = toggleDieselSelection(expandedDieselSelection('All entries'), 'All entries › Payment advice', false);
  assert.ok(picked.includes('All entries') && !picked.includes('All entries › Payment advice'));
  for (const part of DIESEL_MENU_PARTS['All entries']) picked = toggleDieselSelection(picked, 'All entries › ' + part, false);
  assert.deepEqual(picked, [], 'unticking the last module unticks its menu');
  assert.deepEqual(toggleDieselSelection([], 'Reports › Ledger', true), ['Reports', 'Reports › Ledger']);
});
