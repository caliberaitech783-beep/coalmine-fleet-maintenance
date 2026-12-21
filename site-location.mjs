const SITE_ALIASES = new Map([
  ["sasti ii", "sasti ob"],
  ["sasti", "sasti ob"],
  ["majri", "majri ob"],
  ["majri ii", "majri ob"],
  ["majri o b", "majri ob"],
  ["dhoptala ii", "dhoptala ob 2nd"],
  ["dhoptala ob", "dhoptala ob 2nd"],
  ["gauri pauni", "gauri pauni ob 2nd"],
  ["gouri ob", "gauri pauni ob 2nd"],
  ["gouri pouni", "gauri pauni ob 2nd"],
  ["gouri pouni ob 2nd", "gauri pauni ob 2nd"],
  ["lalpeth", "lalpeth ob"],
  ["lalpeth ii", "lalpeth ob"],
  ["jayant", "jayant ob"],
  // "Jayant OB 2nd" was merged into "Jayant OB" on 2026-09-16; every old spelling of it now resolves there.
  ["jayant ob 2nd", "jayant ob"],
  ["jayant 2nd", "jayant ob"],
  ["jayant ob 2", "jayant ob"],
  ["jayant ii", "jayant ob"],
  ["jayant ob ii", "jayant ob"],
  ["dudhichua west", "dudhichua ob"],
  ["dudhichua west ob", "dudhichua ob"],
  ["dhudhichua west ob", "dudhichua ob"],
  ["dudhichua ob west", "dudhichua ob"],
  // Legacy C-Dir spelling: keep West and East as separate site identities.
  ["dudhicua west ob", "dudhichua ob"],
  ["dudhichua east", "dudhichua east ob"],
  ["dudhichua ob east", "dudhichua east ob"],
  ["dudhicua east ob", "dudhichua east ob"],
]);

// Dashboards compare every request against every site on each render, so the
// same few site spellings are normalised millions of times. The result depends
// only on the input text, so it is cached; the cap keeps a long-running server
// bounded if it ever sees many distinct spellings.
const CANONICAL_SITE_CACHE_LIMIT = 5000;
const canonicalSiteCache = new Map();

export function canonicalSiteName(value = "") {
  const text = String(value ?? "");
  const cached = canonicalSiteCache.get(text);
  if (cached !== undefined) return cached;
  const canonical = normalizeSiteName(text);
  if (canonicalSiteCache.size >= CANONICAL_SITE_CACHE_LIMIT) canonicalSiteCache.clear();
  canonicalSiteCache.set(text, canonical);
  return canonical;
}

function normalizeSiteName(text) {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/\(\s*2nd\s*\)/g, " 2nd")
    .replace(/[^a-z0-9]+/g, " ")
    // NCL master imports may spell the OC/OB suffix with periods.
    .replace(/^(jayant|dudhichua(?: east| west)?) o [bc]\b/, "$1 ob")
    // Preserve stable site identity while accepting the renamed OC labels.
    .replace(/\boc\b/g, "ob")
    .trim()
    .replace(/\s+/g, " ");
  return SITE_ALIASES.get(normalized) || normalized;
}

const firstSiteValue = (...values) => values.map((value) => String(value ?? "").trim()).find(Boolean) || "";

// Equipment follows its current master location. User assignment is a separate,
// site-first concept; neither helper changes the stored source fields.
export function equipmentSiteName(record = {}) {
  return firstSiteValue(record?.currentLocation, record?.location, record?.site);
}

export function assignedUserSiteName(user = {}) {
  return firstSiteValue(user?.site, user?.location, user?.currentLocation);
}

export function userSessionLocationName(user = {}, roleLabel = "") {
  const accessLevel = firstSiteValue(roleLabel, user?.adminLevel, user?.permissions?.adminLevel).toLowerCase();
  const designation = [user?.designation, user?.role, user?.assignedRole, user?.userGroup, user?.department, user?.managerRole]
    .flatMap((value) => Array.isArray(value) ? value : [value])
    .map((value) => String(value ?? "").trim().toLowerCase())
    .filter(Boolean)
    .join(" ");
  if (["admin", "super admin"].includes(accessLevel) || designation.includes("director")) return "All locations";

  const assignedSite = assignedUserSiteName(user);
  if (assignedSite) return assignedSite;

  const managerSites = (Array.isArray(user?.managerSites) ? user.managerSites : String(user?.managerSites ?? "").split("|"))
    .map((value) => String(value ?? "").trim())
    .filter(Boolean);
  if (managerSites.length) return managerSites.join(" | ");

  const region = firstSiteValue(user?.managerRegion, user?.region);
  if (region && region.toLowerCase() !== "all") return `${region} region`;

  return region.toLowerCase() === "all" ? "All locations" : "Not assigned";
}

export function recordBelongsToSite(record, site) {
  const selectedSite = canonicalSiteName(site);
  return Boolean(selectedSite) && canonicalSiteName(equipmentSiteName(record)) === selectedSite;
}

export function recordsForSite(records = [], site = "") {
  const sites = (Array.isArray(site) ? site : String(site || "").split("|")).map(canonicalSiteName).filter(Boolean);
  return records.filter((record) => sites.some((selectedSite) => recordBelongsToSite(record, selectedSite)));
}
