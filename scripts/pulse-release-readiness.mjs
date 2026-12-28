import {setTimeout as pause} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

export function ready(h,expected,staging){
  if(h?.status!=='ok'||h.database!=='connected'||h.scheduledJobsEnabled!==!staging)return false;
  if(!h.commit || (staging && h.commit!==expected))return false;
  const p=h.performance;
  return ['signInPool','dashboardPool','databasePool'].every(k=>p?.[k]?.waiting===0)
    && (!p.sessionProbes || p.sessionProbes.waiting===0);
}

export async function preflight({live,stage,sha,read,wait=pause,attempts=24}){
  let healthy=0;
  for(let i=0;i<attempts;i++){
    try {
      const [prod,candidate]=await Promise.all([read(live),read(stage)]);
      healthy=ready(prod,sha,false)&&ready(candidate,sha,true)?healthy+1:0;
      if(healthy===3)return;
    } catch {healthy=0;}
    await wait(5000);
  }
  throw Error('Production or staging has database pressure or is not ready. Swap cancelled.');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {LIVE_URL:live,STAGING_URL:stage,DEPLOY_SHA:sha}=process.env;
  if(!live||!stage||!sha)throw Error('Missing release target');
  await preflight({live,stage,sha,read:async origin=>{
    const response=await fetch(origin+'/api/health?deployment='+sha+'&check='+Date.now(),{signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw Error('Unhealthy');
    return response.json();
  }});
}
