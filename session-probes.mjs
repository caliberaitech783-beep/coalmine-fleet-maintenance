// Only background work enters this lane. Even during an outage it can
// consume at most two of the three auth clients. Never hold a DB client while queued.
export function createProbeLane({limit=2, maxQueue=64, maxWait=6500}={}) {
  const pending=new Map(), queue=new Set();
  let active=0, shared=0, expired=0;
  function drain(){
    while(active<limit && queue.size){
      const job=queue.values().next().value;
      queue.delete(job);
      clearTimeout(job.timer);
      active++;
      Promise.resolve().then(job.work).then(job.resolve,job.reject).finally(()=>{active--;drain();});
    }
  }
  function run(work){
    return new Promise((resolve,reject)=>{
      const busy=()=>{
        expired++;
        reject(Object.assign(new Error('Background session checks busy'),{code:'PROBE_BUSY'}));
      };
      if(queue.size>=maxQueue)return busy();
      const job={work,resolve,reject};
      job.timer=setTimeout(()=>{if(queue.delete(job))busy();},maxWait);
      queue.add(job);
      drain();
    });
  }
  return {
    run,
    status(token,read){
      if(pending.has(token)){shared++;return pending.get(token);}
      // This is a boolean status only, never authorization for a business request.
      const result=run(async()=>Boolean(await read())).finally(()=>pending.delete(token));
      pending.set(token,result);
      return result;
    },
    get stats(){return {active,waiting:queue.size,shared,expired};}
  };
}
export function probeFailure(error,res,next){
  if(error.code!=='PROBE_BUSY')return next(error);
  if(!res.destroyed)res.set('Retry-After','5').status(503).json({error:'Session service busy. Retry shortly.',transient:true});
}
