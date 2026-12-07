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
