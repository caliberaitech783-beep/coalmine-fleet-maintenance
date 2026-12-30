import {loadHrDirectory} from './hr-directory-bridge.mjs';
import {CDIR_MASTER_NAMES,cdirDirectoryFromMasters} from './cdir-masters.mjs';
import {cdirViewerContext,cdirDirectoryForViewer} from './cdir-access.mjs';
import {mergeCdirReportingSuperiors} from './cdir-organisation.mjs';
import {hrAccessEnabled,hrProfilePermissions,HR_ALL_PERMISSIONS} from './hr-permissions.mjs';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {verifyPassword} from './password-auth.mjs';
import {loginRecordCandidates} from './mobile-access.mjs';
import {misAccessEnabled,misProfilePermissions,MIS_ALL_PERMISSIONS} from './mis-permissions.mjs';
import {normalizeHrTrialAssignments} from './hr-trial-access.mjs';
import {MOBILE_AGENT} from './auth-session.mjs';
const digest=value=>createHash('sha256').update(String(value)).digest('hex');
// A remembered MIS sign-in lasts REMEMBER_DAYS. Logins in ALWAYS_REMEMBER_LOGINS (default: the
// owner) are remembered on every MIS sign-in, ticked or not; everyone else needs the tick.
export const REMEMBER_DAYS=40;
export function alwaysRemembered(login,env=process.env){
 const wanted=String(login??'').trim().toLowerCase();
 return Boolean(wanted)&&String(env.ALWAYS_REMEMBER_LOGINS??'mohitchadda').split(/[,;\s]+/).map(x=>x.trim().toLowerCase()).includes(wanted);
}
const valid=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value);
// One computer and one mobile (Director, 30 Dec 2026), for MIS and HR sign-ins too ("cover the direct MIS and HR
// sign-ins too"). The device a sign-in request names: Pulse's own page sends its device ID as a header; HR Pulse's
// sign-in form, on another address, sends it in the body with the browser's own words (inside Pulse-II the request is
// passed on by Pulse-II's server, so the header would be that server's). Null when none is named: such a sign-in
// stays under the count only.
const DEVICE_ID=/^[A-Za-z0-9._:-]{8,80}$/;
export function grantDevice(req){
 const header=String(req?.headers?.['x-bdms-device-id']||'').trim(),body=typeof req?.body?.deviceId==='string'?req.body.deviceId.trim():'';
 const deviceId=DEVICE_ID.test(header)?header:DEVICE_ID.test(body)?body:'';
 if(!deviceId)return null;
 const told=deviceId!==header&&typeof req.body?.userAgent==='string'?req.body.userAgent:'';
 return {deviceId,userAgent:String(told||req.headers?.['user-agent']||'').slice(0,500),ipAddress:String(req.ip||'').slice(0,80)};
}
// HR Pulse has two kinds of sign-in: one typed on its own form (an HR session) and one opened from a Pulse sign-in
// (a grant riding on the Pulse session). "make HR form and Pulse sign-ins end each other too" (30 Dec 2026): the
// newer of the two on another device of the same kind (computer / mobile) ends the older. Sessions that name no
// device are never ended and end nobody, as everywhere in this rule.
const OTHER_DEVICE_SAME_KIND="COALESCE(s.device_id,'')<>'' AND COALESCE(mine.device_id,'')<>'' AND s.device_id<>mine.device_id AND (COALESCE(s.user_agent,'') ~* $3)=(COALESCE(mine.user_agent,'') ~* $3)";
const HR_FORM_SESSION="s.permissions->>'application'='HR' AND EXISTS(SELECT 1 FROM application_identity_grants g WHERE g.session_token=s.token AND g.application='HR' AND g.user_id=$2 AND NOT g.pulse_session AND g.expires_at>NOW())";
export const HR_ELSEWHERE='HR_ELSEWHERE';
const hrOrigin='https://hrpulse.cmll.in';
const hrTrialPermissions=user=>({hrAccountStatus:user.hrAccountStatus||'Active',hrTrialAssignments:normalizeHrTrialAssignments(user.hrTrialAssignments)});
const version=(user,application,scope='full')=>digest(application==='HR'
 ?`${scope}:${user.login}:${user.passwordHash}:${scope==='leave'?JSON.stringify({site:user.site||user.location||'',assignedRole:user.userRoles||user.userGroup||user.userType||''}):JSON.stringify({...hrProfilePermissions(user),...hrTrialPermissions(user)})}`
 :`${user.login}:${user.passwordHash}`);
export function pulseLeaveProfile(row){
 const user=row?.record_data||{};
 if(!row||!user.passwordHash||user.mustChangePassword===true||user.active===false||['false','inactive','disabled','terminated'].includes(String(user.status||user.active||'').toLowerCase()))return null;
 return {role:'normal',userType:'Pulse Leave User',assignedRole:'Pulse Leave User',userId:String(row.id),login:String(user.login),name:user.employee||user.name||user.login,permissions:{application:'HR',hrDesktopAccess:['Leave / OD / Gatepass'],hrMobileAccess:['Leave / OD / Gatepass'],site:user.site||user.location||'',sharedPulseCredentials:true,leaveOnly:true}};
}
export function pulseApplicationProfile(row,application){
 const user=row?.record_data||{};
 if(!row||!user.passwordHash||user.mustChangePassword===true||user.active===false||['false','inactive','disabled','terminated'].includes(String(user.status||user.active||'').toLowerCase()))return null;
 if(application==='HR'&&hrAccessEnabled(user)){
  const permissions=hrProfilePermissions(user);
  if(!permissions.hrDesktopAccess.length&&!permissions.hrMobileAccess.length)return null;
  return {role:'normal',userType:'HR Application User',assignedRole:'HR Application User',userId:String(row.id),login:String(user.login),name:user.employee||user.name||user.login,permissions:{...permissions,...hrTrialPermissions(user),sharedPulseCredentials:true}};
 }
 const admin=/super/i.test(user.userType||'')&&['admin','super admin'].includes(String(user.adminLevel||'Admin').toLowerCase());
 if(application==='MIS'){
  if(!admin&&!misAccessEnabled(user))return null;
  const access=admin&&!misAccessEnabled(user)?{...user,misDesktopAccess:MIS_ALL_PERMISSIONS,misMobileAccess:MIS_ALL_PERMISSIONS}:user;
  return {role:'super',userType:'MIS Application User',assignedRole:'MIS Application User',login:String(user.login),name:user.employee||user.name||user.login,permissions:{...misProfilePermissions(access),sharedPulseCredentials:true}};
 }
 if(application!=='HR'||!admin||Object.hasOwn(user,'hrAccess')||user.hrLogin)return null;
 const hrPermissions=hrProfilePermissions({hrDesktopAccess:HR_ALL_PERMISSIONS,hrMobileAccess:HR_ALL_PERMISSIONS});
 return {role:'super',userType:'Super Admin',assignedRole:'Admin',login:String(user.login),name:user.employee||user.name||user.login,permissions:{...hrPermissions,sharedPulseCredentials:true,adminLevel:user.adminLevel||'Admin',site:user.site||user.location||''}};
}
export function installPulseApplicationIdentity(app,{pool,sessionStore}){
 const handlers={};
 // Set by Caliber One: told which sign-ins a person just signed out of (owner, 28 Nov 2026: signing
 // out in one application signs out of all).
 const hooks={signedOut:null};
 // One place issues an application grant, whichever way the person proved who they are
 // (password, or a Telegram sign-in code). "Remember me" on the MIS sign-in page makes
 // the grant last REMEMBER_DAYS (40) instead of 7; the owner's MIS grant always does.
 async function issueGrant(row,application,profile,{remember=false,scope='full',device=null}={}){
  const token=randomUUID(),grant=randomBytes(32).toString('base64url');
  const grantDays=application==='MIS'&&(remember===true||alwaysRemembered(profile?.login))?REMEMBER_DAYS:7;
  await sessionStore.create({token,...profile});
  // This device takes the place of the login's other devices of its kind in this application. Never fails a sign-in.
  if(device?.deviceId&&typeof sessionStore.claimDevice==='function')try{await sessionStore.claimDevice(token,device);}catch(error){console.error('The device rule could not be applied to a sign-in:',error.message);}
  await pool.query("INSERT INTO application_identity_grants(grant_hash,application,user_id,credential_version,session_token,expires_at) VALUES($1,$2,$3,$4,$5,NOW()+make_interval(days=>$6::int))",[digest(grant),application,row.id,version(row.record_data,application,scope),token,grantDays]);
  await pool.query('DELETE FROM application_identity_grants WHERE expires_at<=NOW()');
  // An HR sign-in typed on HR Pulse's form ends the HR opened from the login's Pulse sign-in on another device of
  // this kind. Only that HR grant: the Pulse sign-in itself stays. Never fails a sign-in.
  if(application==='HR'&&scope==='full'&&device?.deviceId)try{await pool.query(`DELETE FROM application_identity_grants g USING auth_sessions s, auth_sessions mine
   WHERE mine.token=$1::uuid AND g.session_token=s.token AND g.pulse_session AND g.application='HR' AND g.user_id=$2
    AND COALESCE(NULLIF(s.permissions->>'application',''),'BDMS')='BDMS' AND ${OTHER_DEVICE_SAME_KIND}`,[token,row.id,MOBILE_AGENT]);}catch(error){console.error('The HR device rule could not be applied to a sign-in:',error.message);}
  return {grant,token};
 }
 // Caliber One (28 Nov 2026): an HR grant opened from a Pulse sign-in rides on that Pulse session, as
 // Diesel does, instead of starting an HR session of its own. A new HR session would end the person's
 // HR sign-in everywhere else (one session per application), and that HR would sign in again and end
 // this one, round and round. It ends with the Pulse session, at most 7 days after Pulse sign-in.
 async function attachPulseSessionGrant(row,application,sessionToken){
  if(application!=='HR')throw new Error('Only HR rides on a Pulse session.');
  const grant=randomBytes(32).toString('base64url');
  // A form sign-in on another device of this kind, typed after this Pulse sign-in was made, is the newer one: HR
  // is not opened here over it. Opening is often done by the page itself (a new HR tab asks Pulse without a press),
  // and that must never sign out the person who has just typed a password elsewhere (two HR screens signing each
  // other out, 28 Nov 2026). Typing the password on HR Pulse's form here is how this device takes HR over.
  const newer=await pool.query(`SELECT 1 FROM auth_sessions mine JOIN auth_sessions s ON s.token<>mine.token
   JOIN user_current_sessions c ON c.session_id=s.session_public_id
   WHERE mine.token=$1::uuid AND ${HR_FORM_SESSION} AND ${OTHER_DEVICE_SAME_KIND} AND s.created_at>mine.created_at LIMIT 1`,[sessionToken,row.id,MOBILE_AGENT]).catch(()=>({rows:[]}));
  if(newer.rows?.length)throw Object.assign(new Error('This login is signed in to HR Pulse on another device. Sign in on the HR Pulse page to use it here.'),{status:409,code:HR_ELSEWHERE});
  const result=await pool.query(`INSERT INTO application_identity_grants(grant_hash,application,user_id,credential_version,session_token,expires_at,pulse_session)
   SELECT $1,'HR',$2,$3,token,LEAST(created_at+INTERVAL '7 days',NOW()+INTERVAL '7 days'),true FROM auth_sessions
   WHERE token=$4 AND COALESCE(NULLIF(permissions->>'application',''),'BDMS')='BDMS'`,[digest(grant),row.id,version(row.record_data,application),sessionToken]);
  if(!result.rowCount)throw Object.assign(new Error('Pulse sign-in expired.'),{status:401});
  // This Pulse sign-in is the newer one: the login's HR form sign-ins on other devices of this kind end.
  try{
   const {rows}=await pool.query(`DELETE FROM user_current_sessions c USING auth_sessions s, auth_sessions mine
    WHERE mine.token=$1::uuid AND s.session_public_id=c.session_id AND s.token<>mine.token AND ${HR_FORM_SESSION} AND ${OTHER_DEVICE_SAME_KIND}
    RETURNING c.session_id,c.login,c.application,(COALESCE(mine.user_agent,'') ~* $3) AS mobile`,[sessionToken,row.id,MOBILE_AGENT]);
   if(rows.length)await pool.query(`INSERT INTO session_device_replacements(session_id,login,application,kind)
    SELECT unnest($1::text[]),$2,$3,$4 ON CONFLICT(session_id) DO UPDATE SET replaced_at=NOW(),kind=EXCLUDED.kind`,
    [rows.map(item=>item.session_id),rows[0].login,rows[0].application,rows[0].mobile?'mobile':'computer']);
  }catch(error){console.error('The HR device rule could not be applied to an HR opening:',error.message);}
  return {grant,token:sessionToken};
 }
 const cors=(req,res)=>{
  const origin=req.headers?.origin;
  if(origin&&origin!==hrOrigin){res.status(403).json({error:'Origin is not allowed.'});return false;}
  if(origin)res.set({'Access-Control-Allow-Origin':hrOrigin,'Vary':'Origin','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization'});
  return true;
 };
 app.options('/api/integrations/hr/:action',(req,res)=>{if(cors(req,res))res.status(204).end();});
 for(const application of ['MIS','HR']){
  const prefix=`/api/integrations/${application.toLowerCase()}`;
  const route=(action,handler)=>{
   const wrapped=async(req,res,next)=>{res.set('Cache-Control','no-store');req.audit=false;if(application==='HR'&&!cors(req,res))return;try{await handler(req,res);}catch(error){next(error);}};
   handlers[`${prefix}/${action}`]=wrapped;app.post(`${prefix}/${action}`,wrapped);
  };
  route('authenticate',async(req,res)=>{
   const username=String(req.body?.username||'').trim().toLowerCase(),password=req.body?.password;
   if(!username||username.length>200||typeof password!=='string'||!password||password.length>1024)return res.status(401).json({error:'Enter your Pulse username and password.'});
   const bucket=Math.floor(Date.now()/600000),key=digest(`pulse-app:${application}:${req.ip}:${username}:${bucket}`);
   const {rows:attempts}=await pool.query('SELECT attempts FROM application_login_attempts WHERE key=$1',[key]);
   if(Number(attempts[0]?.attempts||0)>=10)return res.status(429).json({error:'Too many unsuccessful attempts. Try again in ten minutes.'});
   const {rows}=await pool.query("SELECT id,record_data FROM master_records WHERE master_name='Users & employees'");
   let matches=loginRecordCandidates(rows,username);
   const exact=matches.filter(row=>String(row.record_data.login||'').trim().toLowerCase()===username);if(exact.length)matches=exact;
   const row=matches.length===1?matches[0]:null;
   if(!row||!verifyPassword(password,row.record_data.passwordHash)){
    await pool.query(`INSERT INTO application_login_attempts(key,attempts,created_at) VALUES($1,1,NOW()) ON CONFLICT(key) DO UPDATE SET attempts=application_login_attempts.attempts+1`,[key]);
    return res.status(401).json({error:'Pulse username or password is incorrect.'});
   }
   const profile=pulseApplicationProfile(row,application);
   if(!profile)return res.status(403).json({error:`Your Pulse account is not enabled for ${application}, is inactive, or requires its first password change. Contact your administrator.`});
   await pool.query('DELETE FROM application_login_attempts WHERE key=$1',[key]);
   await pool.query("DELETE FROM application_login_attempts WHERE created_at<NOW()-INTERVAL '20 minutes'");
   const {grant,token}=await issueGrant(row,application,profile,{remember:req.body?.remember===true,device:grantDevice(req)});
   req.audit={eventType:'Security',module:'Authentication',action:`${application} login`,actorLogin:profile.login,actorName:profile.name,actorRole:profile.assignedRole,targetType:'User account',targetReference:String(row.id),changedFields:[]};req.auditSessionToken=token;
   res.json({grant,profile});
  });
  if(application==='MIS')route('open-hr',async(req,res)=>{
   const parent=req.body?.grant;
   if(!valid(parent))return res.status(401).json({error:'Pulse sign-in expired.'});
   const parentHash=digest(parent);
   const {rows}=await pool.query(`SELECT u.id,u.record_data,g.credential_version,g.session_token,s.permissions->>'application' AS session_application FROM application_identity_grants g
   JOIN master_records u ON u.id=g.user_id AND u.master_name='Users & employees'
   JOIN auth_sessions s ON s.token=g.session_token
   JOIN user_current_sessions c ON c.session_id=s.session_public_id
   WHERE g.grant_hash=$1 AND g.application='MIS' AND g.expires_at>NOW() AND s.permissions->>'application'='MIS'`,[parentHash]);
   const row=rows[0];
   if(!pulseApplicationProfile(row,'MIS')||row.credential_version!==version(row.record_data,'MIS'))return res.status(401).json({error:'Pulse sign-in expired.'});
   const profile=pulseApplicationProfile(row,'HR');
   if(!profile)return res.status(403).json({error:'HR access is not assigned to your Pulse account.'});
   const grant=randomBytes(32).toString('base64url');
   const result=await pool.query(`INSERT INTO application_identity_grants(grant_hash,application,user_id,credential_version,session_token,expires_at)
     SELECT $1,'HR',user_id,$2,session_token,LEAST(expires_at,NOW()+INTERVAL '1 hour')
     FROM application_identity_grants WHERE grant_hash=$3 AND application='MIS' AND expires_at>NOW()`,
     [digest(grant),version(row.record_data,'HR'),parentHash]);
   if(!result.rowCount)return res.status(401).json({error:'Pulse sign-in expired.'});
   res.json({grant,profile});
  });
  route('validate',async(req,res)=>{
   const grant=req.body?.grant;if(!valid(grant))return res.status(401).json({error:'Sign-in expired.'});
   const {rows}=await pool.query(`SELECT u.id,u.record_data,g.credential_version,g.session_token,s.permissions->>'application' AS session_application FROM application_identity_grants g JOIN master_records u ON u.id=g.user_id AND u.master_name='Users & employees' JOIN auth_sessions s ON s.token=g.session_token WHERE g.grant_hash=$1 AND g.application=$2 AND g.expires_at>NOW() AND EXISTS(SELECT 1 FROM user_current_sessions c WHERE c.session_id=s.session_public_id) AND s.created_at>NOW()-INTERVAL '40 days' AND (s.permissions->>'application'=$2 OR ($2='HR' AND g.pulse_session AND COALESCE(NULLIF(s.permissions->>'application',''),'BDMS')='BDMS' AND s.created_at>NOW()-INTERVAL '7 days') OR ($2='HR' AND s.permissions->>'application'='MIS'
   AND EXISTS(SELECT 1 FROM application_identity_grants parent WHERE parent.session_token=g.session_token
    AND parent.user_id=g.user_id AND parent.application='MIS' AND parent.expires_at>NOW()
    AND parent.credential_version=encode(sha256(convert_to(concat(u.record_data->>'login',':',u.record_data->>'passwordHash'),'UTF8')),'hex'))))`,[digest(grant),application]);
   const row=rows[0],leaveScope=application==='HR'&&Boolean(row)&&row.credential_version===version(row.record_data,'HR','leave'),profile=leaveScope?pulseLeaveProfile(row):pulseApplicationProfile(row,application);
   if(!profile||(row.session_application==='MIS'&&application==='HR'&&!pulseApplicationProfile(row,'MIS'))||row.credential_version!==version(row.record_data,application,leaveScope?'leave':'full'))return res.status(401).json({error:'Sign-in expired or account access changed. Sign in again.'});
   await pool.query("UPDATE auth_sessions SET last_seen_at=NOW() WHERE token=$1 AND last_seen_at<NOW()-INTERVAL '30 seconds'",[row.session_token]);
   res.json({profile});
  });
  if(application==='HR')route('directory',async(req,res)=>{
   const grant=req.body?.grant;if(!valid(grant))return res.status(401).json({error:'Sign-in expired.'});
   const {rows}=await pool.query(`SELECT u.id,u.record_data,g.credential_version,g.session_token,s.permissions->>'application' AS session_application FROM application_identity_grants g JOIN master_records u ON u.id=g.user_id AND u.master_name='Users & employees' JOIN auth_sessions s ON s.token=g.session_token WHERE g.grant_hash=$1 AND g.application=$2 AND g.expires_at>NOW() AND EXISTS(SELECT 1 FROM user_current_sessions c WHERE c.session_id=s.session_public_id) AND s.created_at>NOW()-INTERVAL '40 days' AND (s.permissions->>'application'=$2 OR ($2='HR' AND g.pulse_session AND COALESCE(NULLIF(s.permissions->>'application',''),'BDMS')='BDMS' AND s.created_at>NOW()-INTERVAL '7 days') OR ($2='HR' AND s.permissions->>'application'='MIS'
   AND EXISTS(SELECT 1 FROM application_identity_grants parent WHERE parent.session_token=g.session_token
    AND parent.user_id=g.user_id AND parent.application='MIS' AND parent.expires_at>NOW()
    AND parent.credential_version=encode(sha256(convert_to(concat(u.record_data->>'login',':',u.record_data->>'passwordHash'),'UTF8')),'hex'))))`,[digest(grant),application]);
   const row=rows[0],profile=pulseApplicationProfile(row,application);
   if(!profile||(row.session_application==='MIS'&&application==='HR'&&!pulseApplicationProfile(row,'MIS'))||row.credential_version!==version(row.record_data,application))return res.status(401).json({error:'Pulse sign-in expired or account access changed. Sign in again.'});
   await pool.query("UPDATE auth_sessions SET last_seen_at=NOW() WHERE token=$1 AND last_seen_at<NOW()-INTERVAL '30 seconds'",[row.session_token]);
   res.json(await loadHrDirectory({pool,profile,user:row.record_data,masterNames:CDIR_MASTER_NAMES,buildDirectory:cdirDirectoryFromMasters,mergeSuperiors:mergeCdirReportingSuperiors,viewerContext:cdirViewerContext,forViewer:cdirDirectoryForViewer}));
  });
  route('logout',async(req,res)=>{
   if(valid(req.body?.grant)){
    const {rows}=await pool.query('DELETE FROM application_identity_grants WHERE grant_hash=$1 AND application=$2 RETURNING session_token,pulse_session',[digest(req.body.grant),application]);
    // A grant riding on a Pulse sign-in has no session of its own to end.
    const own=rows.filter(row=>!row.pulse_session).map(row=>row.session_token);
    if(own.length)await pool.query('DELETE FROM auth_sessions WHERE token=ANY($1::uuid[]) AND permissions->>\'application\'=$2',[own,application]);
    if(rows.length&&hooks.signedOut)await hooks.signedOut({application,sessions:own,pulseSessions:rows.filter(row=>row.pulse_session).map(row=>row.session_token)});
   }
   res.json({ok:true});
  });
 }
 return {handlers,hooks,issueGrant,grantDevice,attachPulseSessionGrant,profile:row=>pulseApplicationProfile(row,'MIS'),initialize:()=>pool.query(`CREATE TABLE IF NOT EXISTS application_identity_grants(grant_hash TEXT PRIMARY KEY,application TEXT NOT NULL,user_id BIGINT NOT NULL,credential_version TEXT NOT NULL,session_token UUID NOT NULL,expires_at TIMESTAMPTZ NOT NULL);CREATE INDEX IF NOT EXISTS application_identity_grants_expiry ON application_identity_grants(expires_at);CREATE TABLE IF NOT EXISTS application_login_attempts(key TEXT PRIMARY KEY,attempts INTEGER NOT NULL,created_at TIMESTAMPTZ NOT NULL);DO $grant_column$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='application_identity_grants'::regclass AND attname='pulse_session' AND NOT attisdropped) THEN
   SET LOCAL lock_timeout='2s';
   ALTER TABLE application_identity_grants ADD COLUMN IF NOT EXISTS pulse_session BOOLEAN NOT NULL DEFAULT false;
 END IF;
END $grant_column$;`)};
}
