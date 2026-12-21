export const DIESEL_APPLICATION_URL = 'https://pulse-lll.cmll.in';
export const DIESEL_ALL_PERMISSIONS = ['Dashboard', 'Workspace', 'All entries', 'Master', 'Master Data', 'My approvals', 'My alerts', 'Reports', 'Administration'];
export const DIESEL_PERMISSION_OPTIONS = DIESEL_ALL_PERMISSIONS.map(key => ({key, label: key, group: ['Master', 'Master Data'].includes(key) ? 'Masters' : 'Working menus'}));
export const dieselAccessEnabled = record => record?.dieselAccess === true || ['true', 'yes', '1'].includes(String(record?.dieselAccess || '').trim().toLowerCase());
export function normalizedDieselSelection(raw) {
  return [...new Set((Array.isArray(raw) ? raw : String(raw || '').split(/\s*\|\s*/)).filter(key => DIESEL_ALL_PERMISSIONS.includes(key)))];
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
