import test from 'node:test';
import assert from 'node:assert/strict';
import {REGION_DATA} from '../region-scope.mjs';
import {dashboardSiteIsVisible,dashboardVisibleRecords,dashboardVisibleRegions} from '../dashboard-site-visibility.mjs';

test('Lalpeth stays in masters but is hidden from every fleet dashboard scope',()=>{
  assert.equal(REGION_DATA.find(({code})=>code==='WCL').sites.includes('Lalpeth OC'),true);
  assert.equal(dashboardSiteIsVisible('Lalpeth OC'),false);
  assert.equal(dashboardSiteIsVisible('Lalpeth OB'),false);
  const wcl=dashboardVisibleRegions(REGION_DATA).find(({code})=>code==='WCL');
  assert.deepEqual(wcl.sites,['Sasti OC','Majri OC','Dhoptala OC (2nd)','Gauri Pauni OC (2nd)']);
  const records=[{id:1,currentLocation:'Lalpeth OC'},{id:2,currentLocation:'Sasti OC'}];
  assert.deepEqual(dashboardVisibleRecords(records,(record)=>record.currentLocation).map(({id})=>id),[2]);
});
