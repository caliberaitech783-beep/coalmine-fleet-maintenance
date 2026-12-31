// Pulse-II coalesces identical reads and keeps their result for 15 seconds.
// Continue promptly after a timeout. Each call rechecks session and site scope.
export async function readReportMasters(params,options,fetchImpl=fetch){
  const repair=params.get('repairDrivers')==='1';
  const query=new URLSearchParams(params);
  for(let attempt=0;;attempt++){
    options.signal.throwIfAborted();
    const canWait=repair&&attempt<3;
    if(canWait)query.set('waitForRepairDrivers','1');
    else query.delete('waitForRepairDrivers');
    const response=await fetchImpl('/api/reports/master-data?'+query,options);
    if(canWait&&response.status===504)continue;
    const data=await response.json();
    if(canWait&&response.status===202&&data.repairDriversPending)continue;
    if(!response.ok)throw new Error(data.error||'Could not load report master data.');
    if(!Array.isArray(data.equipmentRecords)||!Array.isArray(data.transferRecords))throw new Error('Invalid report master data response.');
    return data;
  }
}
