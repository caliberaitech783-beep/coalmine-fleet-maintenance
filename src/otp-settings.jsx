import React,{useEffect,useState} from 'react';
import SearchableSelect from './searchable-select.jsx';
import './otp-settings.css';

const endpoint='/api/admin/deletion-approvers';
export default function OtpSettings({session}){
  const [users,setUsers]=useState([]);
  const [ids,setIds]=useState(['','','']);
  const [saved,setSaved]=useState([]);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [revision,reload]=useState(0);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  async function request(method,body){
    const response=await fetch(endpoint,{method,cache:'no-store',signal:AbortSignal.timeout(20000),headers:{
      Authorization:'Bearer '+session.token,'Content-Type':'application/json'
    },body:JSON.stringify(body)});
    const data=await response.json().catch(()=>null);
    if(!data)throw new Error('Pulse did not return approval settings. Check your connection and sign-in.');
    if(!response.ok)throw new Error(data.error||'Unable to load approval settings.');
    return data;
  }
  useEffect(()=>{
    let active=true;
    setLoading(true);setError('');setNotice('');
    request('GET').then(data=>{
      if(!active)return;
      if(!Array.isArray(data.users))throw new Error('Could not load the employee list.');
      const selection=[0,1,2].map(i=>String(data.selected?.[i]??''));
      setUsers(data.users.map(user=>({value:String(user.id),label:user.name+' ('+user.login+')'})));
      setSaved(selection);
      setIds(selection);
      if(!data.configured)setNotice('Deletion is blocked until three eligible approvers are saved.');
    }).catch(e=>{if(active)setError(e.message)}).finally(()=>{if(active)setLoading(false)});
    return ()=>{active=false};
  },[session.token,revision]);
  const count=ids.filter(Boolean).length;
  const canSave=!saving&&!loading&&count===3&&new Set(ids).size===3&&
    ids.every(id=>users.some(user=>user.value===id))&&ids.some((id,i)=>saved[i]!==id);
  async function save(event){
    event.preventDefault();
    if(!canSave)return;
    setSaving(true);setError('');setNotice('');
    try{
      await request('PUT',{ids});
      setSaved(ids);
      setNotice('Deletion approvers saved. Pending requests need a new approval.');
    }catch(e){setError(e.message)}
    finally{setSaving(false)}
  }
  return <section className="otp-settings">
    <h1>OTP settings</h1>
    <p>Codes go only to private Telegram chats. One code approves the request and expires the other codes.</p>
    <form onSubmit={save} className="panel">
      <h2>Deletion approvers</h2>
      <p>Select three active users with linked Telegram accounts for deletions, backup removal and cleanup. Saving changes invalidates pending approvals.</p>
      {loading?<p role="status">Loading linked employees…</p>:users.length===0?<div>
        {!error&&<p>No eligible employees found. Check that employees are active and have connected Telegram in their Pulse profiles.</p>}
        <button type="button" onClick={()=>reload(n=>n+1)}>Retry employee list</button>
      </div>:<>
        <p role="status">{users.length} eligible employees · {count} of 3 selected</p>
        {ids.map((id,i)=><SearchableSelect key={i} label={'Approver '+(i+1)}
          value={id} required disabled={saving} placeholder="Search by employee name or login"
          options={users.filter(user=>user.value===id||!ids.includes(user.value))}
          emptyText="No match. Check the spelling, Telegram connection and other selections."
          onChange={next=>{
            setIds(current=>current.map((value,index)=>index===i?next:value));
            setError('');setNotice('');
          }}/>)}
      </>}
      {error&&<p role="alert">{error}</p>}
      {notice&&<p role="status">{notice}</p>}
      <button className="primary" type="submit" disabled={!canSave}>{saving?'Saving…':'Save approvers'}</button>
    </form>
    <div className="panel"><h2>Equipment master</h2><p>Ashish Thakur, Ritik Jagtap and Kishor Dhandre approve changes for Pulse and Pulse-II separately from deletion requests.</p></div>
  </section>;
}
