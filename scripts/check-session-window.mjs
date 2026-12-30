// Run read-only checks in the production App Service environment. Staging has
// its own database, and the deployment runner cannot resolve the private DB.
// Azure credentials remain in memory; runtime secrets are never exported.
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
await pool.query("BEGIN READ ONLY");
await pool.query("SET LOCAL statement_timeout='8s'");
const {rows}=await pool.query("WITH candidates AS (\n SELECT h.session_id,h.started_at,h.last_seen_at,h.login,h.device_id\n FROM user_login_history h\n WHERE h.started_at<'2026-12-30T05:49:30Z' AND h.last_seen_at BETWEEN '2026-12-30T05:44:00Z' AND '2026-12-30T06:05:00Z'\n AND h.device_id<>''\n AND EXISTS (SELECT 1 FROM user_login_history n WHERE n.login=h.login AND n.device_id=h.device_id AND n.started_at BETWEEN '2026-12-30T06:14:45Z' AND '2026-12-30T06:17:30Z')\n), outcomes AS (\n SELECT h.started_at BETWEEN '2026-12-30T05:24Z' AND '2026-12-30T05:30Z' AS recent,\n h.last_seen_at>='2026-12-30T06:01Z' AS near_window,\n h.started_at<'2026-12-23T06:05Z' AS age_limit,\n CASE WHEN s.token IS NULL THEN 'removed' WHEN c.session_id IS NULL THEN 'displaced' ELSE 'retained' END AS state,\n EXISTS (SELECT 1 FROM user_login_history n WHERE n.login=h.login AND n.started_at BETWEEN '2026-12-30T06:02Z' AND '2026-12-30T06:05Z' AND n.device_id=h.device_id) AS same_device_login,\n EXISTS (SELECT 1 FROM audit_events a WHERE a.occurred_at BETWEEN '2026-12-30T06:02Z' AND '2026-12-30T06:05Z' AND a.device_id=h.device_id AND a.status_code=401) AS unauthorized,\n EXISTS (SELECT 1 FROM audit_events a WHERE a.occurred_at BETWEEN '2026-12-30T06:02Z' AND '2026-12-30T06:05Z' AND lower(a.target_reference)=h.login AND a.action IN ('Complete password reset','Change initial password','Force close session')) AS administrative\n FROM candidates h LEFT JOIN auth_sessions s ON s.session_public_id=h.session_id LEFT JOIN user_current_sessions c ON c.session_id=h.session_id\n) SELECT *,count(*)::int AS total FROM outcomes GROUP BY 1,2,3,4,5,6,7 LIMIT 20");
const audit=await pool.query("SELECT count(*) FILTER (WHERE action='Force close session')::int AS forced,count(*) FILTER (WHERE status_code=401)::int AS denied,count(*) FILTER (WHERE request_path='/api/logout')::int AS logout,count(*) FILTER (WHERE request_path LIKE '%/logout' AND request_path<>'/api/logout')::int AS other_logout,count(*) FILTER (WHERE status_code>=500)::int AS errors FROM audit_events WHERE occurred_at BETWEEN '2026-12-30T06:02:00Z' AND '2026-12-30T06:05:00Z'");
const history=await pool.query("SELECT count(*)::int AS observed,count(*) FILTER (WHERE s.token IS NULL)::int AS removed,count(*) FILTER(WHERE s.token IS NOT NULL AND c.session_id IS NULL)::int AS displaced,count(*) FILTER(WHERE EXISTS(SELECT 1 FROM user_login_history n WHERE n.login=h.login AND n.started_at BETWEEN '2026-12-30T06:14:45Z' AND '2026-12-30T06:17:30Z'))::int AS later_login FROM user_login_history h LEFT JOIN auth_sessions s ON h.session_id=s.session_public_id LEFT JOIN user_current_sessions c ON c.session_id=h.session_id WHERE h.started_at BETWEEN '2026-12-30T05:25Z' AND '2026-12-30T05:29Z' AND h.last_seen_at BETWEEN '2026-12-30T05:46Z' AND '2026-12-30T06:05Z'");
await pool.query('ROLLBACK');
probeStage='log summary';
const fs=await import('node:fs');
const totals={lines:0,logout:0,sessions:0,errors:0};
for(const file of (fs.existsSync('/home/LogFiles')?fs.readdirSync('/home/LogFiles'):[]).filter(x=>/^2026_12_30.*docker\.log$/.test(x)).slice(-6)){
 const path='/home/LogFiles/'+file;
 if(fs.statSync(path).size>16000000)continue;
 for(const line of fs.readFileSync(path,'utf8').split('\n')){
  if(!/^2026-12-30T06:0[234]:/.test(line))continue;
  totals.lines++;
  if(/\/logout\b/.test(line))totals.logout++;
  if(/session|sign.in/i.test(line))totals.sessions++;
  if(/error|fatal/i.test(line))totals.errors++;
 }
}
console.log(JSON.stringify({ready:true,rows,totals,audit:audit.rows,history:history.rows}));
}catch{console.log(JSON.stringify({ready:false,probeStage}));}finally{await pool?.end();}
})();`;
  // Kudu's command parser does not preserve POSIX nested single-quote escaping.
  // Encode source only; database and bot credentials remain in the runtime.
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
  if(result.ready!==true)process.exitCode=1;
}catch(error){
  // Report only a provider error identifier, never command arguments, tokens,
  // publishing credentials or the raw CLI error stream.
  const code=String(error?.stderr||'').match(/\bAADSTS\d+\b/)?.[0];
  console.error(JSON.stringify({preflightFailed:true,stage,...(code?{code}:{})}));process.exitCode=1;
}


