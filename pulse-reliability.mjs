// Bounded, per-process API measurements. Front Door timeouts are counted
// separately in Azure, including those for requests that never reach Node.
export function createReliabilityMonitor(now=Date.now){
  const buckets=new Map();
  const minute=()=>Math.floor(now()/60000);
  function expire(current){
    for(const k of buckets.keys())if(k<=current-15)buckets.delete(k);
  }
  function empty(){return {requests:0,unavailable:0,timeouts:0,other5xx:0,over3s:0,abandoned:0};}
  function record(status,workMs){
    const key=minute();
    if(!buckets.has(key)){expire(key);buckets.set(key,empty());}
    const bucket=buckets.get(key);
    if(!status){bucket.abandoned++;return;}
    bucket.requests++;
    if(status===503)bucket.unavailable++;
    else if(status===504)bucket.timeouts++;
    else if(status>=500)bucket.other5xx++;
    if(workMs>3000)bucket.over3s++;
  }
  return {record, snapshot(){
    expire(minute());
    const result=empty();
    for(const b of buckets.values())for(const k of Object.keys(result))result[k]+=b[k];
    return result;
  }};
}
