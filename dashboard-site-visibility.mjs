import {canonicalSiteName} from './site-location.mjs';

const HIDDEN_DASHBOARD_SITES = new Set([canonicalSiteName('Lalpeth OC')]);

export function dashboardSiteIsVisible(site = '') {
  return !HIDDEN_DASHBOARD_SITES.has(canonicalSiteName(site));
}

export function dashboardVisibleRegions(regions = []) {
  return regions
    .map((region) => ({...region, sites: (region.sites || []).filter(dashboardSiteIsVisible)}))
    .filter((region) => region.sites.length > 0);
}

export function dashboardVisibleRecords(records = [], siteForRecord = (record) => record?.site) {
  return records.filter((record) => dashboardSiteIsVisible(siteForRecord(record)));
}
