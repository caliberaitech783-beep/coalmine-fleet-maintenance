import {createHash,randomBytes} from 'node:crypto';
import {MIS_APPLICATION_URL} from './mis-permissions.mjs';
import {equipmentSiteName,canonicalSiteName} from './site-location.mjs';
import {issueRepairDriverGrantSql,redeemRepairDriverGrantSql} from './repair-driver-grant-sql.mjs';

const digest=value=>createHash('sha256').update(value).digest('hex');

// The two requests can reach different Pulse workers. Redeem once, atomically.
export function redeemRepairDrivers(pool){
  return async(req,res,next)=>{
    req.audit=false;
    res.set('Cache-Control','private, no-store');
    const grant=req.body?.grant;
    if(typeof grant!=='string'||!/^[-\w]{43}$/.test(grant))return res.status(401).end();
    try{
      const {rows}=await pool.query(redeemRepairDriverGrantSql,[digest(grant)]);
      return rows.length?res.json(rows[0].scope):res.status(401).end();
    }catch(error){next(error);}
  };
}

async function readDrivers(pool,scope,fetchImpl){
  // A slow first read can still finish in Pulse-II's report lane. A retry
  // can join that read, but must always have its own single-use grant.
  for(let attempt=0;attempt<2;attempt++){
    const grant=randomBytes(32).toString('base64url');
    await pool.query(issueRepairDriverGrantSql,[digest(grant),scope]);
    try{
      const response=await fetchImpl(MIS_APPLICATION_URL+'/api/integrations/pulse/repair-drivers',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(attempt===0?15000:10000),
        headers:{'Content-Type':'application/json'},body:JSON.stringify({grant})
      });
      if(response.ok)return await response.json();
      await response.body?.cancel();
      throw Object.assign(new Error('Pulse-II returned '+response.status),{status:response.status});
    }catch(error){
      const transient=[408,500,502,503,504].includes(error.status)||
        error.name==='TimeoutError'||['ECONNRESET','ETIMEDOUT','UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT'].includes(error.cause?.code);
      if(attempt||!transient)throw error;
      console.warn('Retrying temporary Pulse-II driver lookup failure',error.message);
    }
  }
}

export async function repairDriverEquipment(pool,records,allowedSites=null,fetchImpl=fetch){
  const ids=records.map(row=>String(row.id)).filter(id=>/^\d+$/.test(id));
  const sites=[...new Set((allowedSites??records.map(equipmentSiteName)).map(canonicalSiteName).filter(Boolean))];
  const names=new Map();
  let warning='',timedOut=false;
  try{
    if(ids.length&&sites.length){
      const rows=await readDrivers(pool,JSON.stringify({ids,sites}),fetchImpl);
      if(!Array.isArray(rows))throw new Error('Invalid Pulse-II driver response');
      for(const row of rows)if(typeof row?.name==='string')names.set(String(row.id),row.name.trim());
    }
  }catch(error){
    names.clear();
    timedOut=error.name==='TimeoutError'||[408,504].includes(error.status);
    console.warn('Repair driver lookup failed',error.message);
    warning='Latest Pulse-II drivers are temporarily unavailable. Reopen the report to retry.';
  }
  return {records:records.map(row=>({...row,pulseIIRepairDriver:names.get(String(row.id))||''})),warning,timedOut};
}
