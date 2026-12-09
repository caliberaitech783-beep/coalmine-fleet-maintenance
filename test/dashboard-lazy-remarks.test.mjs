import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';

const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const client=readFileSync(new URL('../src/main.jsx',import.meta.url),'utf8');

test('active dashboard breakdowns carry daily remarks and historical drilldowns retain on-demand loading',()=>{
  const route=server.slice(server.indexOf("app.get('/api/requests',requireSession"),server.indexOf("app.get('/api/requests/conflict'"));
  const preparation=server.slice(server.indexOf('async function prepareDashboardRequests'),server.indexOf('// Site and role routing'));
  assert.match(route,/dashboardScope\?prepareDashboardRequests\(requestRows,client\):attachDailyRemarks\(requestRows,client\)/);
  assert.match(preparation,/String\(row\.status\|\|''\)\.trim\(\)\.toLowerCase\(\)!=='closed'\|\|row\.vehicleIdle===true/);
  assert.match(preparation,/FROM maintenance_daily_remarks WHERE request_reference=ANY\(\$1::text\[\]\)/);
  assert.match(preparation,/dailyRemarks:grouped\.get\(row\.ref\)\|\|\[\]/);
  assert.match(server,/app\.post\('\/api\/dashboard\/request-remarks',requireSession/);
  assert.match(client,/fetch\("\/api\/dashboard\/request-remarks"/);
  assert.match(client,/dashboardRemarks\[row\.requestReference\]/);
});

test('dashboard daily remarks use live dashboard authority and the identical site scope',()=>{
  const route=server.slice(server.indexOf("app.post('/api/dashboard/request-remarks'"),server.indexOf("app.get('/api/requests',requireSession"));
  assert.match(route,/currentDashboardAuthorization\(req\.session,client\)/);
  assert.match(route,/canReadDashboardEquipment\(authorization\.session\)/);
  assert.match(route,/dashboardEquipmentScope\(authorization\.session,authorization\.user\)/);
  assert.match(route,/scope\.restrictToScope[\s\S]*reportScopeIncludesSite\(\{sites:scope\.allowedSites\},row\.site\)/);
  assert.match(route,/requestsVisibleToSession\(siteVisibleRows,authorization\.session\)/);
  assert.doesNotMatch(route,/permissions\?\.readRequests/);
});
