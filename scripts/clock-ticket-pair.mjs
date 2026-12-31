import {execFileSync} from 'node:child_process';
const scope=['-g',process.env.AZURE_RESOURCE_GROUP||'coalmine-fleet-maintenance-rg','-n',process.env.AZURE_WEBAPP_NAME||'coalmine-fleet-azure-783'];
const az=args=>JSON.parse(execFileSync('az',[...args,'--only-show-errors','-o','json'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}));
let stage='Azure authorization';
try{
  stage='Production host lookup';
  const hosts=az(['webapp','show',...scope,'--query','enabledHostNames']);
  const host=hosts.find(host=>host.includes('.scm.'));
  if(!host)throw Error('SCM unavailable');
  stage='Azure access token';
  const token=az(['account','get-access-token','--resource','https://management.azure.com/']).accessToken;
  const remote=String.raw`(async()=>{
let pool;let probeStage='dependencies';
try{
const {createRequire}=await import('node:module');
const require=createRequire('/home/site/wwwroot/server.mjs');
let pg;
try{pg=require('pg');}catch(error){
if(error.code!=='MODULE_NOT_FOUND')throw error;
// Linux App Service can relocate application node_modules outside the SCM
// container. Keep the diagnostic dependency in SCM's temporary directory;
// never install into or modify the running application's package tree.
probeStage='probe dependencies';
const {mkdirSync}=await import('node:fs');
const {execFileSync}=await import('node:child_process');
const temporary='/tmp/caliber-telegram-readiness';
mkdirSync(temporary,{recursive:true,mode:0o700});
const diagnosticRequire=createRequire(temporary+'/package.json');
try{pg=diagnosticRequire('pg');}catch{
execFileSync('npm',['install','--prefix',temporary,'--ignore-scripts','--omit=dev','--no-audit','--no-fund','pg@8.16.3'],{stdio:['ignore','pipe','pipe'],timeout:30000});
pg=diagnosticRequire('pg');
}
}
probeStage='database';
pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_SSL==='false'?false:{rejectUnauthorized:false},connectionTimeoutMillis:8000,max:1});
const refs=['REQ-1798182931547','REQ-3469689907-101477650'];
const query="SELECT reference,status,to_char(started_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD HH24:MI:SS.MS') AS opened,to_char(closed_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD HH24:MI:SS.MS') AS closed, verification_status,verified_at IS NOT NULL AS verified,archived_at IS NOT NULL AS archived,vehicle_idle,accepted_at IS NOT NULL AS accepted,first_trip_at IS NOT NULL AS trip,extract(epoch from closed_at-started_at)::float AS bd_seconds FROM maintenance_requests WHERE reference=ANY($1::text[]) ORDER BY reference";
probeStage='read';
const client=await pool.connect();
try{
await client.query("BEGIN READ ONLY");
await client.query("SET LOCAL statement_timeout='8s'");
const result=await client.query(query,[refs]);
await client.query("ROLLBACK");
console.log(JSON.stringify({ready:result.rows.length===2,records:result.rows}));
}finally{client.release(true)}
}catch(error){console.log(JSON.stringify({ready:false,stage:probeStage,code:/^[A-Z0-9_]{1,60}$/.test(String(error.code||''))?error.code:'UNAVAILABLE'}));process.exitCode=1;}
finally{await pool?.end();}
})().catch(()=>{console.log(JSON.stringify({ready:false,code:'PROBE_EXECUTION_FAILED'}));process.exitCode=1;});`;
  // Kudu's command parser does not preserve POSIX nested single-quote escaping.
  // Encode source only; database credentials remain in the runtime.
  const encoded=Buffer.from(remote).toString('base64');
  const body=JSON.stringify({command:`node --input-type=module -e "eval(Buffer.from('${encoded}','base64').toString())"`,dir:'/home/site/wwwroot'});
  stage='Production runtime probe';
  let response=await fetch(`https://${host}/api/command`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body,signal:AbortSignal.timeout(60000)});
  if(response.status===401){
    const credentials=az(['webapp','deployment','list-publishing-credentials',...scope]);
    response=await fetch(`https://${host}/api/command`,{method:'POST',headers:{Authorization:`Basic ${Buffer.from(`${credentials.publishingUserName}:${credentials.publishingPassword}`).toString('base64')}`,'Content-Type':'application/json'},body,signal:AbortSignal.timeout(60000)});
  }
  if(!response.ok)throw Error('Probe HTTP '+response.status);
  const output=await response.json();
  console.log(JSON.stringify({runtimeProbe:{exitCode:output.ExitCode,fields:Object.keys(output),nodeMissing:/node.*not found|node.*not recognized/i.test(String(output.Error||'')),moduleMissing:/Cannot find package|Cannot find module/i.test(String(output.Error||'')),syntaxError:/SyntaxError/.test(String(output.Error||''))}}));
  const result=JSON.parse(String(output.Output||'').trim().split('\n').filter(line=>line.startsWith('{')).at(-1)||'{}');
  console.log(JSON.stringify(result));
  if(result.ready!==true){
    console.error('Ticket pair check stopped.');process.exitCode=1;
  }
}catch(error){
  // Report only a provider error identifier, never command arguments, tokens,
  // publishing credentials or the raw CLI error stream.
  const code=String(error?.stderr||'').match(/\bAADSTS\d+\b/)?.[0];
  console.error(JSON.stringify({preflightFailed:true,stage,...(code?{code}:{})}));process.exitCode=1;
}
