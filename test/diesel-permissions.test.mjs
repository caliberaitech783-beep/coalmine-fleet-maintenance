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
  assert.equal(expandedDieselSelection('All entries').filter(key => !/ › (Create|Edit|Delete)$/.test(key)).length, 1 + DIESEL_MENU_PARTS['All entries'].length);
  let picked = toggleDieselSelection(expandedDieselSelection('All entries'), 'All entries › Payment advice', false);
  assert.ok(picked.includes('All entries') && !picked.includes('All entries › Payment advice'));
  for (const part of DIESEL_MENU_PARTS['All entries']) picked = toggleDieselSelection(picked, 'All entries › ' + part, false);
  assert.deepEqual(picked, [], 'unticking the last module unticks its menu');
  assert.deepEqual(toggleDieselSelection([], 'Reports › Ledger', true), ['Reports', 'Reports › Ledger']);
});
test('Diesel modules and masters take Create, Edit and Delete; older selections show every action ticked', async () => {
  const {expandedDieselSelection, toggleDieselSelection, normalizedDieselSelection} = await import('../diesel-permissions.mjs');
  const po = 'All entries › Purchase order';
  assert.ok(expandedDieselSelection('All entries').includes(po + ' › Delete'));
  assert.deepEqual(normalizedDieselSelection(po + ' › Create | Reports › Ledger › Create'), [po + ' › Create'], 'reports take no actions');
  let picked = toggleDieselSelection([], po + ' › Edit', true);
  assert.deepEqual(picked, ['All entries', po, po + ' › Edit']);
  picked = toggleDieselSelection(picked, po, false);
  assert.deepEqual(picked, [], 'unticking View unticks its actions and the empty menu');
});
test('rights templates follow the approvals sheet', async () => {
  const {DIESEL_RIGHTS_TEMPLATES} = await import('../diesel-permissions.mjs');
  const of = name => DIESEL_RIGHTS_TEMPLATES.find(row => row.name.startsWith(name)).keys;
  const operator = of('Site operator'), indent = 'All entries › Diesel indent';
  assert.ok(operator.includes(indent + ' › Create') && !operator.includes(indent + ' › Edit'));
  assert.ok(operator.includes('All entries › Purchase order') && !operator.includes('All entries › Purchase order › Create'), 'sites view purchase orders only');
  assert.ok(!operator.includes('All entries › Payment advice'));
  assert.ok(of('Suraj Morey').includes('All entries › Voucher › Delete'));
  assert.ok(of('Pratik Bisen').includes('Master › Rate Master › Edit'));
  assert.ok(of('Pratik Bisen').includes('All entries › Delivery / Diversion Schedule › Create'), 'delivery schedules may be made by hand');
  assert.ok(!of('Naresh Pittalwar').includes('All entries › Payment advice › Edit'));
});
test('the access reader sends the sites ticked for the person', async () => {
  const read = createDieselAccessReader({query: async () => ({rows: [{record_data: {login: 'suyog', dieselAccess: true, location: 'Sasti OB | Chandrapur'}}]})});
  assert.deepEqual((await read({login: 'suyog'})).pulseSites, ['Sasti OC', 'Chandrapur']);
});
