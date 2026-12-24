import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {employeeLoginHandler,employeeLoginSchema} from '../employee-login.mjs';

test('login-only blocking protects employee data and revokes all sessions for the selected login',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    CREATE TABLE master_records(id bigint PRIMARY KEY,master_name text,record_data jsonb);
    CREATE TABLE auth_sessions(login_name text,user_type text);
    CREATE TABLE password_change_sessions(master_record_id bigint);
    INSERT INTO master_records VALUES
      (1,'Users & employees','{"employee":"Alex One","login":"alex1","passwordHash":"unchanged","active":true,"site":"A"}'),
      (2,'Users & employees','{"employee":"Alex Two","login":"alex","adminLevel":"Super Admin"}');
    INSERT INTO auth_sessions VALUES ('Alex1','Mobile User'),(' ALEX1 ','HR Application User'),('Alex','Super User');
    INSERT INTO password_change_sessions VALUES(1);
    ${employeeLoginSchema}
  `);
  const handler=employeeLoginHandler({connect:async()=>({query:db.query.bind(db),release(){}})});
  async function change({id=1,login='owner',level='Admin',blocked=true,reason='Temporary suspension'}={}){
    const req={params:{id,master:'Users & employees'},session:{role:'super',login,permissions:{adminLevel:level}},body:{blocked,reason}};
    const res={code:200,status(code){this.code=code;return this},json(body){this.body=body}};
    await handler(req,res,error=>{throw error});
    return {...res,audit:req.audit};
  }
  const account=async()=> (await db.query('SELECT * FROM master_records WHERE id=1')).rows[0];
  const before=await account();
  assert.equal(before.login_blocked,false);
  assert.equal((await change({login:' ALEX1 '})).code,403);
  assert.equal((await change({level:'Manager'})).code,403);
  assert.equal((await change({id:2})).code,403);
  assert.equal((await change({reason:'   '})).code,400);
  assert.equal((await change({reason:{}})).code,400);
  const result=await change();
  assert.equal(result.code,200);
  assert.equal(result.audit.reason,'Temporary suspension');
  assert.equal((await change()).code,409);
  assert.deepEqual(await account(),{...before,login_blocked:true});
  assert.deepEqual((await db.query('SELECT login_name FROM auth_sessions')).rows,[{login_name:'Alex'}]);
  assert.equal((await db.query('SELECT * FROM password_change_sessions')).rows.length,0);
  const login=()=>db.query("INSERT INTO auth_sessions VALUES ('ALEX1','Mobile User')");
  await assert.rejects(login(),{code:'PL403'});
  const restored=await change({blocked:false,level:'Super Admin'});
  assert.equal(restored.audit.action,'Activate login');
  assert.deepEqual(await account(),before);
  await login();
});
