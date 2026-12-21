import React, {useState} from 'react';
import {dieselStart} from './diesel-handoff.mjs';
import {DIESEL_ALL_PERMISSIONS, DIESEL_PERMISSION_OPTIONS, dieselAccessEnabled, normalizedDieselSelection} from '../diesel-permissions.mjs';

// The parts of each menu, from the options, so the form needs nothing more than the permission list.
const partsOf = menu => (DIESEL_PERMISSION_OPTIONS.find(option => option.key === menu)?.parts ?? []).map(part => part.key);
// A menu saved without any of its parts shows every part ticked: Diesel gives such a menu all of them.
function expanded(raw) {
  const list = normalizedDieselSelection(raw);
  for (const option of DIESEL_PERMISSION_OPTIONS) if (list.includes(option.key) && option.parts?.length && !partsOf(option.key).some(key => list.includes(key))) list.push(...partsOf(option.key));
  return list;
}
// Ticking a menu ticks its parts; ticking a part ticks its menu; unticking the last part unticks the menu.
function toggled(current, key, on) {
  const menu = key.includes(' › ') ? key.split(' › ')[0] : key, keys = partsOf(menu);
  let next = current.filter(item => item !== key);
  if (key === menu) next = on ? [...new Set([...next, menu, ...keys])] : next.filter(item => !keys.includes(item));
  else if (on) next = [...new Set([...next, key, menu])];
  else if (!keys.some(item => next.includes(item))) next = next.filter(item => item !== menu);
  return DIESEL_ALL_PERMISSIONS.filter(item => next.includes(item));
}

export function DieselApplicationAccessFields({record = {}, onEnabled}) {
  const [enabled, setEnabled] = useState(() => Object.hasOwn(record, 'dieselAccess') ? dieselAccessEnabled(record) : Boolean(record.id));
  const [desktop, setDesktop] = useState(() => Object.hasOwn(record, 'dieselDesktopAccess') ? expanded(record.dieselDesktopAccess) : [...DIESEL_ALL_PERMISSIONS]);
  const [mobile, setMobile] = useState(() => Object.hasOwn(record, 'dieselMobileAccess') ? expanded(record.dieselMobileAccess) : [...DIESEL_ALL_PERMISSIONS]);
  const [open, setOpen] = useState(() => ({}));
  return <section className="view-menu-access full" aria-label="Diesel application access">
    <header>
      <div><b>Diesel application access</b><small>Uses this employee’s existing Pulse username and password.</small></div>
      <a href={dieselStart} target="_blank" rel="noopener noreferrer">Open Diesel</a>
    </header>
    <label><input type="checkbox" name="dieselAccess" checked={enabled} onChange={event => {setEnabled(event.target.checked); onEnabled?.(event.target.checked);}} /> Enable Diesel application login</label>
    {[['desktop', desktop, setDesktop], ['mobile', mobile, setMobile]].map(([view, selected, setSelected]) => {
      const name = view === 'desktop' ? 'dieselDesktopAccess' : 'dieselMobileAccess';
      return <fieldset key={view} className="user-access-field access-section-card diesel-access-tree">
      <legend>Diesel · {view === 'desktop' ? 'Desktop' : 'Mobile'} menus, modules and masters</legend>
      <input type="hidden" name={name} value="" />
      <div className="diesel-access-all"><label><input type="checkbox" checked={selected.length === DIESEL_ALL_PERMISSIONS.length} onChange={event => setSelected(event.target.checked ? [...DIESEL_ALL_PERMISSIONS] : [])} /> <span><b>Select all Diesel menus, modules and masters</b></span></label></div>
      {DIESEL_PERMISSION_OPTIONS.map(option => {
        const parts = option.parts ?? [], ticked = parts.filter(part => selected.includes(part.key)).length, shown = open[view + option.key] ?? false;
        return <div key={option.key} className="diesel-access-group" style={{border: '1px solid #e3e2ec', borderRadius: 10, padding: '8px 12px', margin: '8px 0'}}>
          <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12}}>
            <label style={{margin: 0}}><input type="checkbox" name={name} value={option.key} checked={selected.includes(option.key)} onChange={event => setSelected(current => toggled(current, option.key, event.target.checked))} /> <span><b>{option.label}</b> <small>{option.group}{parts.length ? ` · ${ticked} of ${parts.length}` : ''}</small></span></label>
            {parts.length ? <button type="button" className="diesel-access-more" aria-expanded={shown} onClick={() => setOpen(current => ({...current, [view + option.key]: !shown}))} style={{border: '1px solid #d6d5e0', background: '#fff', borderRadius: 8, padding: '4px 10px', cursor: 'pointer'}}>{shown ? 'Hide' : 'Show'} {parts.length} {option.key === 'Master' ? 'masters' : option.key === 'Reports' ? 'reports' : option.key === 'Administration' ? 'pages' : 'modules'}</button> : null}
          </div>
          {parts.length ? <div hidden={!shown} style={{display: shown ? 'grid' : 'none', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '4px 16px', padding: '8px 0 2px 26px'}}>
            {parts.map(part => <label key={part.key} style={{margin: 0, fontWeight: 400}}><input type="checkbox" name={name} value={part.key} checked={selected.includes(part.key)} onChange={event => setSelected(current => toggled(current, part.key, event.target.checked))} /> {part.label}</label>)}
          </div> : null}
        </div>;
      })}
    </fieldset>;})}
    <p>Untick a module, report, master or page to hide it in Diesel for this employee. Existing site assignments and approval roles still apply. Administration does not grant administrator authority.</p>
  </section>;
}
