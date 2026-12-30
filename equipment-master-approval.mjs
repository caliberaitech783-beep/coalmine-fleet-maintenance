import {createHmac, randomUUID, timingSafeEqual} from 'node:crypto';
import {individualCodes} from './telegram-approvals.mjs';

function digest(secret, id, login, code) {
  return createHmac('sha256',secret).update(JSON.stringify([id,login,code])).digest();
}

export function prepareEquipmentApproval({change, accounts, secret, now=Date.now()}) {
  if(!secret||Buffer.byteLength(secret)<32)throw new Error('Equipment approval requires a signing secret.');
  const id=randomUUID(), codes=individualCodes();
  const recipients=accounts.map((user,i)=>({...user,code:codes[i]}));
  const entries=recipients.map(({login,code})=>({login,hash:digest(secret,id,login,code).toString('hex')}));
  return {request:{id,change:structuredClone(change),expiresAt:now+600000,status:'pending',attempts:0,telegram:entries},recipients};
}

// The caller locks the row and applies the entire change set in the same transaction.
export function verifyEquipmentApproval(request,{code,secret,now=Date.now()}) {
  if(request.status!=='pending'||now>=request.expiresAt||!request.telegram)return 'closed';
  if(request.attempts>=5)return 'unavailable';
  request.attempts++;
  if(typeof code!=='string'||!/^\d{6}$/.test(code))return 'invalid';
  const match=request.telegram.find(e=>timingSafeEqual(Buffer.from(e.hash,'hex'),digest(secret,request.id,e.login,code)));
  if(!match)return 'invalid';
  request.approvedBy=match.login;
  request.telegram=[];
  request.status='approved';
  return 'approved';
}

export const equipmentApprovalSchema = `
  CREATE TABLE IF NOT EXISTS equipment_master_approvals (
    id UUID PRIMARY KEY,
    request_data JSONB NOT NULL
  );
`;

export async function saveEquipmentApproval(pool, request) {
  await pool.query(
    'INSERT INTO equipment_master_approvals (id, request_data) VALUES ($1, $2)',
    [request.id, JSON.stringify(request)],
  );
}

export async function applyEquipmentApproval(pool, id, submission, applyChange) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const {rows} = await client.query(
      'SELECT request_data FROM equipment_master_approvals WHERE id = $1 FOR UPDATE', [id],
    );
    const request = rows[0]?.request_data;
    const status = request ? verifyEquipmentApproval(request, submission) : 'closed';
    if (status === 'approved') await applyChange(client, request.change, request.approvedBy);
    if (['invalid', 'pending', 'approved'].includes(status)) {
      await client.query(
        'UPDATE equipment_master_approvals SET request_data = $2 WHERE id = $1',
        [id, JSON.stringify(request)],
      );
    }
    await client.query('COMMIT');
    return status;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
