import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';

const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const client=readFileSync(new URL('../src/main.jsx',import.meta.url),'utf8');

test('initial dashboard feed skips daily remarks and drilldowns load them on demand',()=>{
  const route=server.slice(server.indexOf("app.get('/api/requests',requireSession"),server.indexOf("app.get('/api/requests/conflict'"));
  assert.match(route,/dashboardScope\?prepareDashboardRequests\(requestRows,client\):attachDailyRemarks\(requestRows,client\)/);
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
