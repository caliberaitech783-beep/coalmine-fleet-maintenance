const menus=profile=>[...(profile.permissions?.misDesktopAccess||[]),...(profile.permissions?.misMobileAccess||[])];
export function installMisPulseBridge(app,{identity,readRequests,readAllRequests=null,readRequestChanges=null,readMasters,readTransfers=null,readFleet,verifyRequest,equipmentChanges=null,vehicleTransfers=null}){
 app.post('/api/integrations/mis/pulse',async(req,res,next)=>{
  res.set('Cache-Control','no-store');req.audit=false;
  try{
   const validation=Object.create(req);validation.body={grant:req.body?.grant};
   let status=200,result,failure;
   const capture={set(){return capture},status(code){status=code;return capture},json(body){result=body;return capture}};
   await identity.handlers['/api/integrations/mis/validate'](validation,capture,error=>{failure=error});
   if(failure)throw failure;
   if(status!==200||!result?.profile)return res.status(401).json({error:'Pulse sign-in expired. Sign in normally again to reconnect.'});
   const profile=result.profile,allowed=menus(profile),action=req.body?.action;
   const tripAccess=['Vehicle Log Book','Trip Card Bulk Scan'].some(menu=>allowed.includes(menu));
   if(action==='fleet'&&(tripAccess||allowed.includes('Job Card Bulk Scan')||allowed.includes('Equipment Log Book'))){
    const site=String(req.body?.site||'').trim();
    if(!site||site.length>200)return res.status(400).json({error:'A card site is required for Pulse equipment verification.'});
    return res.json(await readFleet(profile,site));
   }
   // Pulse-II Equipment master edits: Pulse stages them, sends individual Telegram OTPs and applies
   // them only after one valid OTP, exactly as for edits typed in Pulse.
   if(equipmentChanges&&['equipment-changes','equipment-changes-verify'].includes(action)&&allowed.includes('Pulse Master Sync')){
    const by=await equipmentChanges.authorize(profile);
    if(action==='equipment-changes')return res.json(await equipmentChanges.request({changes:req.body?.changes,requestedBy:by,source:'Pulse-II'}));
    return res.json(await equipmentChanges.verify(String(req.body?.id||''),req.body?.otp));
   }
   // A vehicle transfer accepted in Pulse-II is completed here first (mis-vehicle-transfer.mjs), so
   // the vehicle's site in Pulse, the master, matches; the hourly copy then never moves it back.
   if(vehicleTransfers&&action==='vehicle-transfer-complete'&&allowed.includes('Pulse Master Sync')){
    const by=await vehicleTransfers.authorize(profile);
    const result=await vehicleTransfers.complete(req.body,{by});
    vehicleTransfers.audit?.(req,profile,result);
    return res.json(result);
   }
   if(action==='transfer-history'&&readTransfers&&allowed.includes('Pulse Master Sync'))return res.json(await readTransfers(profile));
   if(action==='masters'&&allowed.includes('Pulse Master Sync'))return res.json(await readMasters(profile));
   if(action==='requests'&&(tripAccess||allowed.includes('Pulse Master Sync')))return res.json(await readRequests(profile));
   // Pulse-II keeps its own copy of the whole breakdown list (read once a minute) so BD hours on
   // VLB/ELB cards never wait on Pulse; only a Pulse Master Sync login may read every site.
   if(action==='breakdown-mirror'&&readAllRequests&&allowed.includes('Pulse Master Sync'))return res.json(await readAllRequests(profile));
   // The same copy, kept up to date with only the rows that changed since the caller's last read
   // (mis-breakdown-changes.mjs). `since` is the cursor of that read; without one the whole list is sent.
   if(action==='breakdown-mirror-changes'&&readRequestChanges&&allowed.includes('Pulse Master Sync'))return res.json(await readRequestChanges({since:typeof req.body?.since==='string'?req.body.since:null}));
   if(action==='verify'&&tripAccess){
    const reference=String(req.body?.reference||'').trim();
    const payload=req.body?.payload;
    if(!reference||reference.length>200||!payload||!String(payload.firstTripRemark||'').startsWith('Pulse II automatic MIS verification | '))return res.status(400).json({error:'A saved Pulse II trip-card verification is required.'});
    // The normal verification handler still checks the source user's assigned
    // sites, current request state, evidence, meters and timeline in a transaction.
    req.session={...profile,permissions:{...profile.permissions,separateMisCredentials:false,verifyRequests:true}};
    req.params={reference};req.body=payload;
    return verifyRequest(req,res,next);
   }
   res.status(403).json({error:'Your assigned MIS menus do not allow this Pulse connection action.'});
  }catch(error){if(error.status)return res.status(error.status).json({error:error.message});next(error)}
 });
}
