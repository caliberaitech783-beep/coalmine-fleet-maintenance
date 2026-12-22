import {displaySiteSelection} from './region-scope.mjs';
export const DIESEL_APPLICATION_URL = 'https://pulse-lll.cmll.in';
export const DIESEL_MENUS = ['Dashboard', 'Workspace', 'All entries', 'Master', 'Master Data', 'My approvals', 'My alerts', 'Reports', 'Administration'];
// The parts of a Diesel menu that can be ticked one by one: modules, reports, masters and approver pages.
// A part is saved as "Menu › Part". Diesel treats a menu ticked with none of its parts as all of them, so older accounts keep their access.
export const DIESEL_MENU_PARTS = {
  'All entries': ['Diesel indent', 'Purchase order', 'Payment advice', 'Delivery / Diversion Schedule', 'Material In/Gate Entry', 'GRN & Department Inspection',
    'Inter Unit Transfer', 'Internal Transfer', 'Stock Journal', 'Inventory opening', 'Vehicle fuel issue', 'Purchase bill', 'Freight bill', 'Debit note', 'Voucher'],
  Reports: ['Stock Statement', 'Ledger', 'Stock Movement Dump', 'Payment Advice Report'],
  Master: ['Item Master', 'Account Master', 'Bank Master', 'Company Master', 'Cost Centre Master', 'Storage Location Master', 'Route Wise Diesel Master', 'Driver Master',
    'Tax Master (TDS)', 'Location Master', 'GST Master', 'Depot Master', 'Rate Master', 'Approval Limit Master', 'Shift Master', 'Document Type Master'],
  Administration: ['Indent approvers', 'PO approvers', 'Payment approvers', 'GRN approvers', 'Rate approvers', 'IUT approvers', 'Summary recipients', 'Payment groups'],
};
export const dieselPartKey = (menu, part) => menu + ' › ' + part;
// Modules and masters also take Create, Edit and Delete, saved as "Menu › Part › Create" and so on. Ticking the part alone is View.
export const DIESEL_ACTIONS = ['Create', 'Edit', 'Delete'];
export const DIESEL_ACTION_MENUS = ['All entries', 'Master'];
const actionsOf = (menu, part) => DIESEL_ACTION_MENUS.includes(menu) ? DIESEL_ACTIONS.map(action => dieselPartKey(menu, part) + ' › ' + action) : [];
export const DIESEL_ALL_PERMISSIONS = DIESEL_MENUS.flatMap(menu => [menu, ...(DIESEL_MENU_PARTS[menu] ?? []).flatMap(part => [dieselPartKey(menu, part), ...actionsOf(menu, part)])]);
export const DIESEL_PERMISSION_OPTIONS = DIESEL_MENUS.map(key => ({key, label: key, group: ['Master', 'Master Data'].includes(key) ? 'Masters' : 'Working menus',
  parts: (DIESEL_MENU_PARTS[key] ?? []).map(part => ({key: dieselPartKey(key, part), label: part, actions: actionsOf(key, part).map(action => ({key: action, label: action.split(' › ').pop()}))}))}));
export const dieselAccessEnabled = record => record?.dieselAccess === true || ['true', 'yes', '1'].includes(String(record?.dieselAccess || '').trim().toLowerCase());
export function normalizedDieselSelection(raw) {
  return [...new Set((Array.isArray(raw) ? raw : String(raw || '').split(/\s*\|\s*/)).filter(key => DIESEL_ALL_PERMISSIONS.includes(key)))];
}
// The selection as the form shows it: a menu saved without any of its parts shows every part ticked, and a selection
// saved before Create, Edit and Delete existed shows them ticked on every part it opens.
export function expandedDieselSelection(raw) {
  const list = normalizedDieselSelection(raw);
  for (const [menu, parts] of Object.entries(DIESEL_MENU_PARTS)) {
    const keys = parts.map(part => dieselPartKey(menu, part));
    if (list.includes(menu) && !keys.some(key => list.includes(key))) list.push(...keys);
  }
  if (!list.some(key => / › (Create|Edit|Delete)$/.test(key))) {
    for (const [menu, parts] of Object.entries(DIESEL_MENU_PARTS)) for (const part of parts) if (list.includes(dieselPartKey(menu, part))) list.push(...actionsOf(menu, part));
  }
  return DIESEL_ALL_PERMISSIONS.filter(key => list.includes(key));
}
// Ticking a menu ticks its parts and their actions; ticking a part or an action ticks what it sits under;
// unticking a part unticks its actions, and unticking the last part unticks the menu.
export function toggleDieselSelection(current, key, on) {
  const bits = key.split(' › '), menu = bits[0], part = bits.length > 1 ? dieselPartKey(menu, bits[1]) : null;
  const parts = (DIESEL_MENU_PARTS[menu] ?? []).map(name => dieselPartKey(menu, name)), under = item => item === part || item.startsWith(part + ' › ');
  let next = current.filter(item => item !== key);
  if (!part) next = on ? [...new Set([...next, menu, ...parts, ...(DIESEL_MENU_PARTS[menu] ?? []).flatMap(name => actionsOf(menu, name))])] : next.filter(item => !item.startsWith(menu + ' › '));
  else if (on) next = [...new Set([...next, key, part, menu])];
  else {
    if (key === part) next = next.filter(item => !under(item));
    if (!parts.some(item => next.includes(item))) next = next.filter(item => item !== menu);
  }
  return DIESEL_ALL_PERMISSIONS.filter(item => next.includes(item));
}
// Rights templates from the approvals and rights sheet (APPROVERS RIGHTS 4, December 2026). Picking one ticks the boxes;
// the administrator still saves the employee. C = Create, V = View, E = Edit, D = Delete.
const sheetModules = { I: 'Diesel indent', PO: 'Purchase order', PA: 'Payment advice', DS: 'Delivery / Diversion Schedule', MI: 'Material In/Gate Entry', GRN: 'GRN & Department Inspection',
  IUT: 'Inter Unit Transfer', IT: 'Internal Transfer', SJ: 'Stock Journal', VF: 'Vehicle fuel issue', PB: 'Purchase bill', FB: 'Freight bill', DN: 'Debit note', VO: 'Voucher' };
function templateOf(spec, {reports = [], masters = '', allMasters = false, admin = []} = {}) {
  const keys = ['Dashboard', 'Workspace', 'My approvals', 'My alerts'];
  for (const [code, rights] of Object.entries(spec)) {
    const part = dieselPartKey('All entries', sheetModules[code]);
    keys.push('All entries', part, ...[['C', 'Create'], ['E', 'Edit'], ['D', 'Delete']].filter(([letter]) => rights.includes(letter)).map(([, action]) => part + ' › ' + action));
  }
  for (const report of reports) keys.push('Reports', dieselPartKey('Reports', report));
  if (allMasters || masters) for (const master of DIESEL_MENU_PARTS.Master) {
    const part = dieselPartKey('Master', master);
    keys.push('Master', 'Master Data', part, ...['C', 'E', 'D'].filter(letter => masters.includes(letter) || allMasters).map(letter => part + ' › ' + {C: 'Create', E: 'Edit', D: 'Delete'}[letter]));
  }
  for (const page of admin) keys.push('Administration', dieselPartKey('Administration', page));
  return DIESEL_ALL_PERMISSIONS.filter(key => keys.includes(key));
}
const site = {I: 'CV', PO: 'V', DS: 'V', MI: 'CV', GRN: 'CV', IUT: 'CV', IT: 'CV', VF: 'CV', VO: 'V'};
export const DIESEL_RIGHTS_TEMPLATES = [
  {name: 'Site operator (all OC sites)', keys: templateOf(site, {reports: ['Stock Statement']})},
  {name: 'Naresh Pittalwar', keys: templateOf({I: 'CVED', PO: 'CVED', PA: 'CV', DS: 'VE', MI: 'CVED', GRN: 'CVED', IUT: 'CVED', IT: 'CVED', SJ: 'CVED', VF: 'CVED', PB: 'CVED', FB: 'CVED', DN: 'CVED', VO: 'CVED'}, {reports: ['Stock Statement', 'Ledger'], masters: 'CED'})},
  {name: 'Palash Katkar', keys: templateOf({...site, PO: 'CV', SJ: 'V', PB: 'CV'}, {reports: ['Stock Statement', 'Ledger']})},
  {name: 'Suraj Morey', keys: templateOf({...site, PO: 'CV', PA: 'CV', DS: 'CVE', SJ: 'V', PB: 'CV', DN: 'V', VO: 'CVED'}, {reports: ['Stock Statement', 'Ledger']})},
  {name: 'Prahlad Singh', keys: templateOf({...site, PO: 'CV', PA: 'CV', DS: 'CVE', MI: 'CVE', SJ: 'CVED', PB: 'CVE', FB: 'CV', DN: 'V'}, {reports: ['Stock Statement', 'Ledger'], masters: 'CED'})},
  {name: 'Pratik Bisen', keys: templateOf({...site, PO: 'CV', PA: 'CV', DS: 'CVE', MI: 'CVE', SJ: 'V', PB: 'CVE', FB: 'CV', DN: 'V'}, {reports: ['Stock Statement', 'Ledger'], masters: 'CED'})},
  {name: 'Tushar Wankar', keys: templateOf({...site, PO: 'CV', SJ: 'V', PB: 'V'}, {reports: ['Stock Statement', 'Ledger']})},
  {name: 'Full rights (Akshay Dixit)', keys: [...DIESEL_ALL_PERMISSIONS]},
];

export const dieselAccessManaged = record => ['dieselAccess', 'dieselDesktopAccess', 'dieselMobileAccess'].some(key => Object.hasOwn(record || {}, key));
export function dieselProfilePermissions(record) {
  if (!dieselAccessManaged(record)) return {};
  return {dieselAccess: dieselAccessEnabled(record), dieselDesktopAccess: normalizedDieselSelection(record.dieselDesktopAccess), dieselMobileAccess: normalizedDieselSelection(record.dieselMobileAccess)};
}
export function createDieselAccessReader(pool) {
  return async profile => {
    const login = String(profile?.login || '').trim().toLowerCase();
    if (!login) return {dieselAccess: false, dieselDesktopAccess: [], dieselMobileAccess: []};
    const {rows} = await pool.query("SELECT record_data FROM master_records WHERE master_name='Users & employees' AND (lower(trim(record_data->>'login'))=$1 OR (coalesce(trim(record_data->>'login'),'')='' AND lower(split_part(trim(record_data->>'employee'),' ',1))=$1))", [login]);
    const exact = rows.filter(row => String(row.record_data.login || '').trim().toLowerCase() === login);
    const matches = exact.length ? exact : rows;
    // The sites ticked for this person in Users & employees, shown on their Diesel profile card.
    const sites = matches.length === 1 ? displaySiteSelection(matches[0].record_data.location) : [];
    return matches.length === 1 ? {...dieselProfilePermissions(matches[0].record_data), ...(sites.length ? {pulseSites: sites} : {})} : {dieselAccess: false, dieselDesktopAccess: [], dieselMobileAccess: []};
  };
}
