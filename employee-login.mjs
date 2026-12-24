import {isTrueSuperAdmin} from './admin-lock-policy.mjs';
import {userLoginCandidates} from './mobile-access.mjs';

export const blockedMessage='Your account has been blocked. Please contact your administrator.';

// Keep login access out of editable/imported employee JSON. Lock the same
// account on session creation and blocking so a concurrent login cannot survive.
export const employeeLoginSchema=`
  ALTER TABLE master_records ADD COLUMN IF NOT EXISTS login_blocked BOOLEAN NOT NULL DEFAULT false;
  CREATE OR REPLACE FUNCTION guard_employee_login() RETURNS trigger LANGUAGE plpgsql AS $guard$
  DECLARE account RECORD;
  BEGIN
    FOR account IN
      SELECT login_blocked FROM master_records
      WHERE master_name='Users & employees'
        AND lower(trim(NEW.login_name)) <> ''
        AND lower(trim(NEW.login_name)) = lower(COALESCE(NULLIF(trim(record_data->>'login'),''),
          CASE NEW.user_type
            WHEN 'HR Application User' THEN trim(record_data->>'hrLogin')
            WHEN 'MIS Application User' THEN trim(record_data->>'misLogin')
            ELSE split_part(trim(record_data->>'employee'),' ',1) END))
      FOR SHARE
    LOOP
      IF account.login_blocked THEN
        RAISE EXCEPTION 'Employee login blocked' USING ERRCODE='PL403';
      END IF;
    END LOOP;
    RETURN NEW;
  END $guard$;
  CREATE OR REPLACE TRIGGER check_employee_login BEFORE INSERT ON auth_sessions
    FOR EACH ROW EXECUTE FUNCTION guard_employee_login();
`;

export function employeeLoginHandler(pool){
  return async (req,res,next)=>{
    const id=Number(req.params.id),level=req.session.permissions?.adminLevel;
    const blocked=req.body?.blocked,reason=typeof req.body?.reason==='string'?req.body.reason.trim():'';
    if(req.params.master!=='Users & employees'||!Number.isSafeInteger(id)||id<1||typeof blocked!=='boolean')
      return res.status(400).json({error:'A valid employee and login status are required.'});
    if(req.session.role!=='super'||!['Admin','Super Admin'].includes(level))
      return res.status(403).json({error:'Only Admins and Super Admins can change login access.'});
    if(blocked&&(!reason||reason.length>500))
      return res.status(400).json({error:'Enter a blocking reason of up to 500 characters.'});
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const {rows:[row]}=await client.query("SELECT record_data,login_blocked FROM master_records WHERE id=$1 AND master_name='Users & employees' FOR UPDATE",[id]);
      const user=row?.record_data;
      const reject=async(status,error)=>{
        await client.query('ROLLBACK');
        return res.status(status).json({error});
      };
      if(!user)return await reject(404,'Employee account not found.');
      if(isTrueSuperAdmin(user)&&level!=='Super Admin')return await reject(403,'Only a Super Admin can manage Super Admin accounts.');
      const login=userLoginCandidates(user)[0];
      const logins=user.login?.trim()?[login]:[login,user.hrLogin,user.misLogin].filter(Boolean).map(value=>value.trim().toLowerCase());
      if(blocked&&logins.includes(String(req.session.login||'').trim().toLowerCase()))return await reject(403,'You cannot block your own account.');
      if(row.login_blocked===blocked)return await reject(409,'Login status already changed. Refresh the employee list.');
      await client.query('UPDATE master_records SET login_blocked=$1 WHERE id=$2',[blocked,id]);
      if(blocked){
        await client.query('DELETE FROM auth_sessions WHERE lower(trim(login_name))=ANY($1::text[])',[logins]);
        await client.query('DELETE FROM password_change_sessions WHERE master_record_id=$1',[id]);
      }
      await client.query('COMMIT');
      req.audit={eventType:'Security',module:'Users & employees',action:blocked?'Block login':'Activate login',
        targetType:'User account',targetReference:user.login||user.employee||String(id),reason:blocked?reason:'Login access restored',
        changedFields:[{field:'Login status',before:blocked?'Active':'Blocked',after:blocked?'Blocked':'Active'}]};
      res.json({loginBlocked:blocked});
    }catch(error){
      await client.query('ROLLBACK').catch(()=>{});
      next(error);
    }finally{client.release()}
  };
}
