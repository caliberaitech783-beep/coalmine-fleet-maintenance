import {createHash,randomBytes} from 'node:crypto';
import {MIS_APPLICATION_URL} from './mis-permissions.mjs';
import {equipmentSiteName,canonicalSiteName} from './site-location.mjs';

const digest=value=>createHash('sha256').update(value).digest('hex');
export const repairDriverSchema=`CREATE TABLE IF NOT EXISTS repair_driver_grants (
  grant_hash TEXT PRIMARY KEY, scope JSONB NOT NULL, expires_at TIMESTAMPTZ NOT NULL
)`;

// The two requests can reach different Pulse workers. Redeem once, atomically.
export function redeemRepairDrivers(pool){
  return async(req,res,next)=>{
    req.audit=false;
    res.set('Cache-Control','private, no-store');
    const grant=req.body?.grant;
    if(typeof grant!=='string'||!/^[-\w]{43}$/.test(grant))return res.status(401).end();
    try{
      const {rows}=await pool.query('DELETE FROM repair_driver_grants WHERE grant_hash=$1 AND expires_at>NOW() RETURNING scope',[digest(grant)]);
      return rows.length?res.json(rows[0].scope):res.status(401).end();
    }catch(error){next(error);}
  };
}

export async function repairDriverEquipment(pool,records,allowedSites=null,fetchImpl=fetch){
  const ids=records.map(row=>String(row.id)).filter(id=>/^\d+$/.test(id));
  const sites=[...new Set((allowedSites??records.map(equipmentSiteName)).map(canonicalSiteName).filter(Boolean))];
  const names=new Map();
  let warning='';
  try{
    if(ids.length&&sites.length){
      const grant=randomBytes(32).toString('base64url');
      await pool.query(`WITH expired AS (DELETE FROM repair_driver_grants WHERE expires_at<=NOW())
        INSERT INTO repair_driver_grants VALUES ($1,$2::jsonb,NOW()+interval '20 seconds')`,
        [digest(grant),JSON.stringify({ids,sites})]);
      const response=await fetchImpl(MIS_APPLICATION_URL+'/api/integrations/pulse/repair-drivers',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{'Content-Type':'application/json'},body:JSON.stringify({grant})
      });
      if(!response.ok)throw new Error('Pulse-II returned '+response.status);
      const rows=await response.json();
      if(!Array.isArray(rows))throw new Error('Invalid Pulse-II driver response');
      for(const row of rows)if(typeof row?.name==='string')names.set(String(row.id),row.name.trim());
    }
  }catch(error){
    names.clear();
    console.warn('Repair driver lookup failed',error.message);
    warning='Latest Pulse-II drivers are temporarily unavailable. Reopen the report to retry.';
  }
  return {records:records.map(row=>({...row,pulseIIRepairDriver:names.get(String(row.id))||''})),warning};
}
