import React,{useEffect,useState} from 'react';
import './otp-settings.css';

const endpoint='/api/admin/deletion-approvers';
export default function OtpSettings({session}){
  const [users,setUsers]=useState([]);
  const [ids,setIds]=useState(['','','']);
  const [saved,setSaved]=useState([]);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  async function request(method,body){
    const response=await fetch(endpoint,{method,cache:'no-store',headers:{
      Authorization:'Bearer '+session.token,'Content-Type':'application/json'
    },body:JSON.stringify(body)});
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||'Unable to load approval settings.');
    return data;
  }
  useEffect(()=>{
    let active=true;
    request('GET').then(data=>{
      if(!active)return;
      setUsers(data.users);
      setSaved(data.selected);
      if(data.selected.length)setIds(data.selected);
      if(!data.configured)setNotice('Deletion is blocked until three eligible approvers are saved.');
    }).catch(e=>{if(active)setError(e.message)}).finally(()=>{if(active)setBusy(false)});
    return ()=>{active=false};
  },[session.token]);
  async function save(event){
    event.preventDefault();
    setBusy(true);setError('');setNotice('');
    try{
      await request('PUT',{ids});
      setSaved(ids);
      setNotice('Deletion approvers saved. Pending requests need a new approval.');
    }catch(e){setError(e.message)}
    finally{setBusy(false)}
  }
  return <section className="otp-settings">
    <h1>OTP settings</h1>
    <p>Codes go only to private Telegram chats. One code approves the request and expires the other codes.</p>
    <form onSubmit={save} className="panel">
      <h2>Deletion approvers</h2>
      <p>Select three active users with linked Telegram accounts for deletions, backup removal and cleanup. Saving changes invalidates pending approvals.</p>
      {ids.map((id,i)=><label key={i}>Approver {i+1}
        <select value={id} required disabled={busy} onChange={event=>{
          setIds(ids.map((value,index)=>index===i?event.target.value:value));
          setError('');setNotice('');
        }}>
          <option value="">Select an employee</option>
          {users.map(user=><option key={user.id} value={user.id} disabled={id!==user.id&&ids.includes(user.id)}>
            {user.name} ({user.login})
          </option>)}
        </select>
      </label>)}
      {error&&<p role="alert">{error}</p>}
      {notice&&<p role="status">{notice}</p>}
      <button className="primary" type="submit" disabled={busy||ids.includes('')||ids.every((id,i)=>saved[i]===id)}>Save approvers</button>
    </form>
    <div className="panel"><h2>Equipment master</h2><p>Ashish Thakur, Ritik Jagtap and Kishor Dhandre approve changes for Pulse and Pulse-II separately from deletion requests.</p></div>
  </section>;
}
