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
  Administration: ['Indent approvers', 'PO approvers', 'Payment approvers', 'IUT approvers', 'Summary recipients', 'Payment groups'],
};
export const dieselPartKey = (menu, part) => menu + ' › ' + part;
export const DIESEL_ALL_PERMISSIONS = DIESEL_MENUS.flatMap(menu => [menu, ...(DIESEL_MENU_PARTS[menu] ?? []).map(part => dieselPartKey(menu, part))]);
export const DIESEL_PERMISSION_OPTIONS = DIESEL_MENUS.map(key => ({key, label: key, group: ['Master', 'Master Data'].includes(key) ? 'Masters' : 'Working menus',
  parts: (DIESEL_MENU_PARTS[key] ?? []).map(part => ({key: dieselPartKey(key, part), label: part}))}));
export const dieselAccessEnabled = record => record?.dieselAccess === true || ['true', 'yes', '1'].includes(String(record?.dieselAccess || '').trim().toLowerCase());
export function normalizedDieselSelection(raw) {
  return [...new Set((Array.isArray(raw) ? raw : String(raw || '').split(/\s*\|\s*/)).filter(key => DIESEL_ALL_PERMISSIONS.includes(key)))];
}
// The selection as the form shows it: a menu saved without any of its parts shows every part ticked.
export function expandedDieselSelection(raw) {
  const list = normalizedDieselSelection(raw);
  for (const [menu, parts] of Object.entries(DIESEL_MENU_PARTS)) {
    const keys = parts.map(part => dieselPartKey(menu, part));
    if (list.includes(menu) && !keys.some(key => list.includes(key))) list.push(...keys);
  }
  return list;
}
// Ticking a menu ticks its parts; ticking a part ticks its menu; the last part unticked unticks the menu.
export function toggleDieselSelection(current, key, on) {
  const menu = key.includes(' › ') ? key.split(' › ')[0] : key, keys = (DIESEL_MENU_PARTS[menu] ?? []).map(part => dieselPartKey(menu, part));
  let next = current.filter(item => item !== key);
  if (key === menu) next = on ? [...new Set([...next, menu, ...keys])] : next.filter(item => !keys.includes(item));
  else if (on) next = [...new Set([...next, key, menu])];
  else if (!keys.some(item => next.includes(item))) next = next.filter(item => item !== menu);
  return DIESEL_ALL_PERMISSIONS.filter(item => next.includes(item));
}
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
    return matches.length === 1 ? dieselProfilePermissions(matches[0].record_data) : {dieselAccess: false, dieselDesktopAccess: [], dieselMobileAccess: []};
  };
}
