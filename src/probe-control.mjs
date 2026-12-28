export function backoff(failures,random=Math.random){
  return Math.min(60000,5000*2**Math.min(4,failures-1)) + Math.floor(random()*1500);
}
export function singleProbe(read,now=Date.now){
  let pending=false, failures=0, next=0;
  return async function check(){
    if(pending || now()<next)return;
    pending=true;
    try {
      const response=await read();
      if(!response.ok && response.status!==401)throw new Error('Probe unavailable');
      failures=0;
    } catch {
      next=now()+backoff(++failures);
    } finally {pending=false;}
  };
}
