import React, {useState} from 'react';
import {dieselStart} from './diesel-handoff.mjs';
import {DIESEL_ALL_PERMISSIONS, DIESEL_PERMISSION_OPTIONS, DIESEL_RIGHTS_TEMPLATES, dieselAccessEnabled, normalizedDieselSelection} from '../diesel-permissions.mjs';

// The parts of each menu, and their Create / Edit / Delete, from the options: the form needs nothing more than the permission list.
const optionOf = menu => DIESEL_PERMISSION_OPTIONS.find(option => option.key === menu);
const partsOf = menu => (optionOf(menu)?.parts ?? []).map(part => part.key);
const actionsOf = part => (optionOf(part.split(' › ')[0])?.parts ?? []).find(row => row.key === part)?.actions?.map(action => action.key) ?? [];
const isAction = key => / › (Create|Edit|Delete)$/.test(key);
// A menu saved without any of its parts shows every part ticked; a selection saved before Create, Edit and Delete
// existed shows them ticked on the parts it opens. Diesel reads both the same way.
function expanded(raw) {
  const list = normalizedDieselSelection(raw);
  for (const option of DIESEL_PERMISSION_OPTIONS) if (list.includes(option.key) && option.parts?.length && !partsOf(option.key).some(key => list.includes(key))) list.push(...partsOf(option.key));
  if (!list.some(isAction)) for (const key of [...list]) list.push(...actionsOf(key));
  return DIESEL_ALL_PERMISSIONS.filter(key => list.includes(key));
}
// Ticking a menu ticks its parts and their actions; ticking a part or an action ticks what it sits under;
// unticking a part unticks its actions, and unticking the last part unticks the menu.
function toggled(current, key, on) {
  const bits = key.split(' › '), menu = bits[0], part = bits.length > 1 ? bits[0] + ' › ' + bits[1] : null, keys = partsOf(menu);
  let next = current.filter(item => item !== key);
  if (!part) next = on ? [...new Set([...next, menu, ...keys, ...keys.flatMap(actionsOf)])] : next.filter(item => !item.startsWith(menu + ' › '));
  else if (on) next = [...new Set([...next, key, part, menu])];
  else {
    if (key === part) next = next.filter(item => item !== part && !item.startsWith(part + ' › '));
    if (!keys.some(item => next.includes(item))) next = next.filter(item => item !== menu);
  }
  return DIESEL_ALL_PERMISSIONS.filter(item => next.includes(item));
}

// A template sets the modules, masters and reports in the sheet; what the sheet leaves out (Administration pages,
// Inventory opening, Stock Movement Dump, Payment Advice Report) stays as it was.
const keptOutsideSheet = key => /^(Administration|All entries › Inventory opening|Reports › (Stock Movement Dump|Payment Advice Report))/.test(key);
function withTemplate(current, keys) {
  const kept = current.filter(keptOutsideSheet), menus = kept.map(key => key.split(' › ')[0]);
  return DIESEL_ALL_PERMISSIONS.filter(key => keys.includes(key) || kept.includes(key) || menus.includes(key) && key === key.split(' › ')[0]);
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
    {typeof DIESEL_RIGHTS_TEMPLATES !== 'undefined' && DIESEL_RIGHTS_TEMPLATES.length ? <label style={{display: 'flex', gap: 10, alignItems: 'center', margin: '6px 0'}}><span>Rights template</span>
      <select defaultValue="" onChange={event => { const template = DIESEL_RIGHTS_TEMPLATES.find(row => row.name === event.target.value); if (template) { setDesktop(current => withTemplate(current, template.keys)); setMobile(current => withTemplate(current, template.keys)); } event.target.value = ''; }}>
        <option value="">Choose to tick the boxes from the approvals sheet…</option>
        {DIESEL_RIGHTS_TEMPLATES.map(template => <option key={template.name} value={template.name}>{template.name}</option>)}
      </select></label> : null}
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
          {parts.length ? <div hidden={!shown} style={{display: shown ? 'grid' : 'none', gap: 4, padding: '8px 0 2px 26px'}}>
            {parts.map(part => <div key={part.key} style={{display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 18px', padding: '3px 0', borderTop: '1px solid #f0eff5'}}>
              <label style={{margin: 0, minWidth: 230, fontWeight: 500}}><input type="checkbox" name={name} value={part.key} checked={selected.includes(part.key)} onChange={event => setSelected(current => toggled(current, part.key, event.target.checked))} /> {part.label}{part.actions?.length ? ' · View' : ''}</label>
              {(part.actions ?? []).map(action => <label key={action.key} style={{margin: 0, fontWeight: 400}}><input type="checkbox" name={name} value={action.key} checked={selected.includes(action.key)} onChange={event => setSelected(current => toggled(current, action.key, event.target.checked))} /> {action.label}</label>)}
            </div>)}
          </div> : null}
        </div>;
      })}
    </fieldset>;})}
    <p>Tick a module or master for View, and Create, Edit or Delete beside it for those rights. Untick it to hide it in Diesel for this employee. Existing site assignments and approval roles still apply. Administration does not grant administrator authority.</p>
  </section>;
}
