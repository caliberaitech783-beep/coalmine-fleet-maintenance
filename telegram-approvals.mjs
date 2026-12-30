import {randomInt, randomUUID} from 'node:crypto';
import {hashPassword,verifyPassword} from './password-auth.mjs';
import {sendTelegramText} from './telegram.mjs';

export const equipmentLogins = ['thakur@1990','ritik','kishor'];
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};

export function individualCodes(){
  const codes=new Set();
  while(codes.size<3) codes.add(String(randomInt(100000,1000000)));
  return [...codes];
}

// Bind selections to the underlying user record as well as the login.
// Ambiguous logins and blocked users cannot receive approval codes.
async function eligible(db){
  const {rows}=await db.query(`
    WITH users AS (
      SELECT id::text AS id, lower(trim(record_data->>'login')) AS login,
        trim(record_data->>'employee') AS name, login_blocked,
        count(*) OVER (PARTITION BY lower(trim(record_data->>'login'))) AS matches
      FROM master_records WHERE master_name='Users & employees'
    )
    SELECT u.id,u.login,coalesce(nullif(u.name,''),u.login) AS name,l.chat_id::text AS chat
    FROM users u JOIN telegram_user_links l ON l.login=u.login
    WHERE u.matches=1 AND u.login<>'' AND NOT coalesce(u.login_blocked,false)
      AND l.chat_id::text ~ '^[1-9][0-9]*$' ORDER BY name,u.login`);
  return rows;
}

function distinct(users){
  return users.length===3 && users.every(Boolean) && new Set(users.map(u=>u.chat)).size===3;
}

export async function equipmentRecipients(db){
  const users=await eligible(db);
  const selected=equipmentLogins.map(login=>users.find(u=>u.login===login));
  if(!distinct(selected))fail(409,'All three equipment approvers need active accounts and distinct private Telegram links.');
  return selected;
}

async function settings(db,lock=false){
  const {rows:[saved]}=await db.query('SELECT revision,members FROM deletion_approver_settings WHERE id=1'+(lock?' FOR SHARE':''));
  const users=await eligible(db);
  const selected=(saved?.members||[]).map(m=>users.find(u=>u.id===m.id&&u.login===m.login));
  return {users,selected,revision:saved?.revision,ready:distinct(selected)};
}

export function registerApprovalSettings(app,{pool,ready,requireSuper,requireTrueSuperAdmin}){
  const route='/api/admin/deletion-approvers';
  app.get(route,requireSuper,requireTrueSuperAdmin,async(req,res)=>{
    await ready();
    const {users,selected,ready:configured}=await settings(pool);
    res.set('Cache-Control','no-store').json({users:users.map(({id,name,login})=>({id,name,login})),selected:selected.map(u=>u?.id||''),configured});
  });
  app.put(route,requireSuper,requireTrueSuperAdmin,async(req,res)=>{
    await ready();
    const ids=req.body?.ids;
    const users=await eligible(pool);
    const selected=Array.isArray(ids)&&ids.length===3?ids.map(id=>users.find(u=>u.id===id)):[];
    if(!distinct(selected))return res.status(400).json({error:'Select three active users with different private Telegram chats.'});
    const members=selected.map(({id,login})=>({id,login}));
    await pool.query(`INSERT INTO deletion_approver_settings(id,revision,members) VALUES(1,$1,$2::jsonb)
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,members=excluded.members`,[randomUUID(),JSON.stringify(members)]);
    req.audit={eventType:'Security',module:'Admin settings',action:'Set deletion approvers',details:{members}};
    res.json({configured:true});
  });
}

export function deletionTelegram(send=sendTelegramText){
  return {
    async preview(db){
      const {ready,selected,revision}=await settings(db);
      return {deliveryConfigured:ready,approvers:selected.filter(Boolean).map(u=>u.name),revision};
    },
    async send(db,row,actor,reason){
      const {ready,selected,revision}=await settings(db);
      if(!ready||revision!==row.preview.revision)fail(409,'Review the deletion again after configuring three Telegram approvers.');
      const codes=individualCodes();
      const entries=await Promise.all(selected.map(async({login,chat},i)=>{
        const code=codes[i];
        try{
          await send({purpose:'deletionApprovalOtp',privateChat:true,chatId:chat,
            message:`Caliber Pulse deletion approval\nRequested by ${actor}\n${row.operation} (${row.preview.items.length} items)\nReason: ${reason}\nRequest: ${row.id}\nOTP: ${code}\nValid for 10 minutes. Release this code only if you approve the listed deletion.`});
          return {login,hash:hashPassword([row.id,revision,login,chat,code].join('|'))};
        }catch{return null}
      }));
      const delivered=entries.filter(Boolean);
      if(!delivered.length)fail(503,'Telegram delivery failed. Deletion remains blocked.');
      return JSON.stringify(delivered);
    },
    async check(db,row,code){
      if(!/^\d{6}$/.test(code)||row.provider_sid!=='telegram:'+row.id)return '';
      const {ready,selected,revision}=await settings(db,true);
      if(!ready||revision!==row.preview.revision)return '';
      const entries=JSON.parse(row.otp_hash);
      return selected.find(({login,chat})=>entries.some(e=>e.login===login&&
        verifyPassword([row.id,revision,login,chat,code].join('|'),e.hash)))?.login||'';
    },
    async current(db,row){
      const {ready,selected,revision}=await settings(db,true);
      return ready&&revision===row.preview.revision&&selected.some(u=>u.login===row.approved_by);
    }
  };
}
