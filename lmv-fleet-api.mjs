import {accessAllows} from './admin-access.mjs';
import {generalUserCanAccessMenu} from './mobile-access.mjs';
import {canReadDashboardEquipment,dashboardEquipmentScope,dashboardEquipmentScopeIsUsable,scopeDashboardEquipmentRecords} from './dashboard-equipment-access.mjs';
import {lmvFleetSnapshot} from './lmv-fleet.mjs';
import {lmvRegistryRecords} from './fleet-registry.mjs';
import {createFeedCache} from './request-feed-cache.mjs';

export function registerLmvFleet(app,{pool,requireSession,currentDashboardAuthorization,currentDataRevisions,privateVersionEtag,sendPrivateNotModified,feedCache=createFeedCache({ttlMs:300_000})}) {
  app.get('/api/lmv-fleet',requireSession,async(req,res,next)=>{
    try {
      res.set('Cache-Control','private, no-store');res.vary('Authorization');
      const client=req.dashboardReadPool||pool;
      const authorization=await currentDashboardAuthorization(req.session,client);
      if(!authorization)return res.status(401).json({error:'Your sign-in has expired. Please sign in again.'});
      const {session,user}=authorization;
      const reportsAllowed=session.role==='super'
        ?accessAllows(session.permissions?.tabAccess,'Reports')||accessAllows(session.permissions?.mobileTabAccess,'Reports')
        :session.role==='normal'&&(['Production User','Maintenance User','MIS User'].includes(session.assignedRole)||(session.assignedRole==='General User'&&generalUserCanAccessMenu(session,'Reports')));
      if(!canReadDashboardEquipment(session)&&!reportsAllowed)return res.status(403).json({error:'You do not have access to LMV fleet reports.'});
      const scope=dashboardEquipmentScope(session,user);
      if(!dashboardEquipmentScopeIsUsable(scope))return res.status(409).json({error:'No LMV report site is assigned to this account.'});
      // Until 7 Dec 2026 every open dashboard re-read both masters and scanned the live cases on
      // each 30-second refresh, on a dashboard pool of three connections shared by the whole site.
      // Those reads queued behind one another until the 15-second client timeout fired and the
      // panel showed "LMV loading timed out". The snapshot below is identical for every caller, so
      // one read now answers them all until a write bumps its revision. Account scope is still
      // resolved per request, after the shared read, so no caller sees another account's sites.
      const revisions=typeof currentDataRevisions==='function'?await currentDataRevisions(['request-feed','master-data'],client):{};
      const etag=typeof privateVersionEtag==='function'
        ?privateVersionEtag('lmv-fleet',revisions,{scope,login:session.login,role:session.role,assignedRole:session.assignedRole}):'';
      if(etag&&typeof sendPrivateNotModified==='function'&&sendPrivateNotModified(req,res,etag))return;
      const loadFleet=async()=>{
        const {rows:masters}=await client.query("SELECT id,record_data FROM master_records WHERE master_name='LMV master' ORDER BY created_at ASC");
        const {rows:equipment}=await client.query("SELECT id,record_data FROM master_records WHERE master_name='Equipment master' ORDER BY created_at ASC");
        const records=lmvRegistryRecords(masters.map(row=>({...row.record_data,id:row.id})),equipment.map(row=>({...row.record_data,id:row.id})));
        // Resolve against every active case before applying current-site scope;
        // transferred LMVs retain live availability without exposing case details.
        const {rows:requests}=await client.query(`SELECT reference AS ref,equipment_name AS equipment,equipment_group AS "equipmentGroup",
          door_number AS door,registration_number AS reg,chassis_number AS chassis,site,status,vehicle_idle AS "vehicleIdle",
          oem_responsibility AS "oemResponsibility",delayed_reason AS "delayedReason"
          FROM maintenance_requests WHERE archived_at IS NULL AND (lower(trim(status))<>'closed' OR vehicle_idle=TRUE)`);
        return {snapshot:lmvFleetSnapshot(records,requests),generatedAt:new Date().toISOString()};
      };
      const {snapshot,generatedAt}=await feedCache.read(loadFleet,JSON.stringify(revisions),'lmv-fleet');
      const rows=scopeDashboardEquipmentRecords(snapshot,session,user,scope);
      if(etag)res.set('ETag',etag);
      res.json({records:rows,scope,generatedAt,basis:'Current live LMV status; labelled demos use sample status'});
    }catch(error){next(error);}
  });
}
