import React, {useState} from 'react';
import {dieselStart} from './diesel-handoff.mjs';
import {DIESEL_ALL_PERMISSIONS, DIESEL_PERMISSION_OPTIONS, dieselAccessEnabled, normalizedDieselSelection} from '../diesel-permissions.mjs';

export function DieselApplicationAccessFields({record = {}, onEnabled}) {
  const [enabled, setEnabled] = useState(() => Object.hasOwn(record, 'dieselAccess') ? dieselAccessEnabled(record) : Boolean(record.id));
  const [desktop, setDesktop] = useState(() => Object.hasOwn(record, 'dieselDesktopAccess') ? normalizedDieselSelection(record.dieselDesktopAccess) : [...DIESEL_ALL_PERMISSIONS]);
  const [mobile, setMobile] = useState(() => Object.hasOwn(record, 'dieselMobileAccess') ? normalizedDieselSelection(record.dieselMobileAccess) : [...DIESEL_ALL_PERMISSIONS]);
  return <section className="view-menu-access full" aria-label="Diesel application access">
    <header>
      <div><b>Diesel application access</b><small>Uses this employee’s existing Pulse username and password.</small></div>
      <a href={dieselStart} target="_blank" rel="noopener noreferrer">Open Diesel</a>
    </header>
    <label><input type="checkbox" name="dieselAccess" checked={enabled} onChange={event => {setEnabled(event.target.checked); onEnabled?.(event.target.checked);}} /> Enable Diesel application login</label>
    {[['desktop', desktop, setDesktop], ['mobile', mobile, setMobile]].map(([view, selected, setSelected]) => <fieldset key={view} className="user-access-field access-section-card">
      <legend>Diesel · {view === 'desktop' ? 'Desktop' : 'Mobile'} menus and masters</legend>
      <input type="hidden" name={view === 'desktop' ? 'dieselDesktopAccess' : 'dieselMobileAccess'} value="" />
      <div><label><input type="checkbox" checked={selected.length === DIESEL_ALL_PERMISSIONS.length} onChange={event => setSelected(event.target.checked ? [...DIESEL_ALL_PERMISSIONS] : [])} /> Select all Diesel menus and masters</label>
        {DIESEL_PERMISSION_OPTIONS.map(option => <label key={option.key}><input type="checkbox" name={view === 'desktop' ? 'dieselDesktopAccess' : 'dieselMobileAccess'} value={option.key} checked={selected.includes(option.key)} onChange={event => setSelected(current => event.target.checked ? [...current, option.key] : current.filter(key => key !== option.key))} /><span><b>{option.label}</b><small>{option.group}</small></span></label>)}
      </div>
    </fieldset>)}
    <p>Existing site assignments and approval roles still apply. Administration does not grant administrator authority.</p>
  </section>;
}
