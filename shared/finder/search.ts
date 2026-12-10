import { rcGet, RentCastBudgetError, remainingBudget, type RcResult } from '../sources/rentcastClient';
import { indexListings, isUnitRecord, toFinderProperty, type FinderProperty, type RcPropertyRecord, type RcSaleListing } from './property';
import { scoringConfig } from './scoring';

/**
 * Off-market search over RentCast property records (not just listings).
 *
 * Sent to RentCast (narrows what we pay for): location, property type, year built and
 * minimum years since the last sale (saleDateRange). Everything else is filtered here, on data
 * RentCast returned, so changing those filters re-uses the cached records at no cost.
 *
 * Cost per new search: 1 request per 500 property records scanned (pages), plus 1 request for
 * active sale listings and 1 for inactive (recently delisted) sale listings in the same area.
 * Repeating a search, or any search that maps to the same RentCast queries, is free while cached.
 */

export const PAGE_SIZE = 500;
export const MAX_PAGES = Math.max(1, Math.min(10, Number(process.env.FINDER_MAX_PAGES) || 4));

export type PropertyTypeOpt = 'Single Family' | 'Multi-Family' | 'Apartment';

/** Largest building the "Multifamily (5–50)" category includes. */
export const MAX_MF_UNITS = 50;

/**
 * Which category a building belongs to: by unit count when the record has it (RentCast types some
 * 2–4 unit buildings as "Apartment"), otherwise by its RentCast property type.
 */
export function categoryOf(p: { units: number | null; propertyType: string }): PropertyTypeOpt | null {
  if (p.units) return p.units === 1 ? 'Single Family' : p.units <= 4 ? 'Multi-Family' : p.units <= MAX_MF_UNITS ? 'Apartment' : null;
  return p.propertyType === 'Single Family' || p.propertyType === 'Multi-Family' || p.propertyType === 'Apartment' ? p.propertyType : null;
}

export interface SearchCriteria {
  location:
    | { mode: 'city'; city: string; state: string }
    | { mode: 'zip'; zip: string }
    | { mode: 'radius'; address: string; radius: number };
  propertyTypes: PropertyTypeOpt[];
  minUnits?: number | null;
  maxUnits?: number | null;
  minYearsSinceSale?: number | null;
  yearBuiltMin?: number | null;
  yearBuiltMax?: number | null;
  absenteeOnly?: boolean;
  outOfStateOnly?: boolean;
  ownerType?: 'any' | 'Individual' | 'Organization';
  minLastPrice?: number | null;
  maxLastPrice?: number | null;
  previouslyListedOnly?: boolean;
  /** Include properties that have an active sale listing (default false: off-market only). */
  includeListed?: boolean;
  /** How many pages of 500 records to scan (1 RentCast request each). */
  pages?: number;
}

export interface SearchMeta {
  /** Records RentCast reports for the location + type query (X-Total-Count), when known. */
  totalAvailable: number | null;
  recordsScanned: number;
  pagesUsed: number;
  pagesRequested: number;
  buildings: number;
  unitRecordsSkipped: number;
  duplicatesRemoved: number;
  matched: number;
  partial: boolean;
  notes: string[];
  requests: { made: number; fromCache: number };
  listings: { active: number | null; inactive: number | null; inactivePartial: boolean };
  dataAsOf: string | null;
  budget: { global: number; user: number };
}

export interface SearchResult {
  properties: FinderProperty[];
  meta: SearchMeta;
}

const clean = (s: string) => s.trim().replace(/\s+/g, ' ');

/** Validate and normalize criteria from the browser. Throws Error with a user-facing message. */
export function parseCriteria(body: any): SearchCriteria {
  const loc = body?.location ?? {};
  let location: SearchCriteria['location'];
  if (loc.mode === 'city') {
    const city = clean(String(loc.city ?? ''));
    const state = clean(String(loc.state ?? '')).toUpperCase();
    if (!city || !/^[A-Z]{2}$/.test(state)) throw new Error('Enter a city and a 2-letter state.');
    // RentCast matches city names case-sensitively; use title case ("Saint Louis").
    location = { mode: 'city', city: city.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()), state };
  } else if (loc.mode === 'zip') {
    const zip = String(loc.zip ?? '').trim();
    if (!/^\d{5}$/.test(zip)) throw new Error('Enter a 5-digit ZIP code.');
    location = { mode: 'zip', zip };
  } else if (loc.mode === 'radius') {
    const address = clean(String(loc.address ?? ''));
    const radius = Number(loc.radius);
    if (address.length < 8) throw new Error('Enter a full address for a radius search.');
    if (!(radius > 0 && radius <= 25)) throw new Error('Choose a radius between 0.1 and 25 miles.');
    location = { mode: 'radius', address, radius };
  } else throw new Error('Choose how to search: city, ZIP code or radius.');

  const types = (Array.isArray(body?.propertyTypes) ? body.propertyTypes : []).filter((t: string) => t === 'Single Family' || t === 'Multi-Family' || t === 'Apartment');
  if (!types.length) throw new Error('Choose at least one property type.');
  const n = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const ownerType = body?.ownerType === 'Individual' || body?.ownerType === 'Organization' ? body.ownerType : 'any';
  return {
    location,
    propertyTypes: [...new Set(types)] as PropertyTypeOpt[],
    minUnits: n(body?.minUnits),
    maxUnits: n(body?.maxUnits),
    minYearsSinceSale: n(body?.minYearsSinceSale),
    yearBuiltMin: n(body?.yearBuiltMin),
    yearBuiltMax: n(body?.yearBuiltMax),
    absenteeOnly: !!body?.absenteeOnly,
    outOfStateOnly: !!body?.outOfStateOnly,
    ownerType,
    minLastPrice: n(body?.minLastPrice),
    maxLastPrice: n(body?.maxLastPrice),
    previouslyListedOnly: !!body?.previouslyListedOnly,
    includeListed: !!body?.includeListed,
    pages: Math.max(1, Math.min(MAX_PAGES, Math.round(n(body?.pages) ?? 1))),
  };
}

/** Location + type parameters shared by the property and listing queries. */
export function locationParams(c: SearchCriteria): Record<string, string> {
  const p: Record<string, string> = { propertyType: c.propertyTypes.join('|') };
  if (c.location.mode === 'city') Object.assign(p, { city: c.location.city, state: c.location.state });
  else if (c.location.mode === 'zip') p.zipCode = c.location.zip;
  else Object.assign(p, { address: c.location.address, radius: String(c.location.radius) });
  return p;
}

/** Parameters for GET /properties (the RentCast-side filters). */
export function propertyParams(c: SearchCriteria): Record<string, string> {
  const p = { ...locationParams(c), limit: String(PAGE_SIZE), includeTotalCount: 'true' };
  if (c.yearBuiltMin || c.yearBuiltMax) (p as any).yearBuilt = `${c.yearBuiltMin ?? '*'}:${c.yearBuiltMax ?? '*'}`;
  // saleDateRange = days since the last sale; "N:*" = sold at least N days ago. Records with no
  // recorded sale are excluded by RentCast when this is set.
  if (c.minYearsSinceSale && c.minYearsSinceSale > 0) (p as any).saleDateRange = `${Math.round(c.minYearsSinceSale * 365)}:*`;
  return p;
}

/** Filters applied on our side, on the data RentCast returned. Unknown values never pass an "only" filter. */
export function passesLocalFilters(p: FinderProperty, c: SearchCriteria): boolean {
  if (!c.includeListed && p.listing.status === 'active') return false;
  const cat = categoryOf(p);
  if (!cat || !c.propertyTypes.includes(cat)) return false;
  if (c.minUnits && !(p.units !== null && p.units >= c.minUnits)) return false;
  if (c.maxUnits && !(p.units !== null && p.units <= c.maxUnits)) return false;
  if (c.minYearsSinceSale && !(p.yearsSinceSale !== null && p.yearsSinceSale >= c.minYearsSinceSale)) return false;
  if (c.yearBuiltMin && !(p.yearBuilt !== null && p.yearBuilt >= c.yearBuiltMin)) return false;
  if (c.yearBuiltMax && !(p.yearBuilt !== null && p.yearBuilt <= c.yearBuiltMax)) return false;
  if (c.absenteeOnly && p.absentee !== true) return false;
  if (c.outOfStateOnly && p.outOfState !== true) return false;
  if (c.ownerType && c.ownerType !== 'any' && p.owner.type !== c.ownerType) return false;
  if (c.minLastPrice && !(p.lastSalePrice !== null && p.lastSalePrice >= c.minLastPrice)) return false;
  if (c.maxLastPrice && !(p.lastSalePrice !== null && p.lastSalePrice <= c.maxLastPrice)) return false;
  if (c.previouslyListedOnly && p.listing.status !== 'previously-listed') return false;
  return true;
}

/** Shared, deduplicated store of buildings seen in searches, so a details or analysis view needs no new request. */
const store = new Map<string, FinderProperty>();
export const storedProperty = (id: string) => store.get(id) ?? null;

export async function runSearch(c: SearchCriteria, user: string): Promise<SearchResult> {
  const notes: string[] = [];
  let made = 0;
  let cached = 0;
  let partial = false;
  let oldest: string | null = null;
  const track = <T>(r: RcResult<T>) => {
    if (r.fromCache) cached++;
    else made++;
    if (!oldest || r.fetchedAt < oldest) oldest = r.fetchedAt;
    return r;
  };

  // 1) Property records, page by page (500 each).
  const base = propertyParams(c);
  const records = new Map<string, RcPropertyRecord>();
  let total: number | null = null;
  let scanned = 0;
  let pagesUsed = 0;
  let unitRecords = 0;
  let dupes = 0;
  const pages = c.pages ?? 1;
  for (let page = 0; page < pages; page++) {
    if (total !== null && page * PAGE_SIZE >= total) break;
    let r: RcResult<RcPropertyRecord[]>;
    try {
      r = track(await rcGet<RcPropertyRecord[]>('/properties', { ...base, offset: String(page * PAGE_SIZE) }, { user }));
    } catch (e) {
      if (e instanceof RentCastBudgetError) {
        partial = true;
        notes.push(`${e.message} Showing what was scanned before the limit.`);
        break;
      }
      throw e;
    }
    pagesUsed++;
    if (r.total !== null) total = r.total;
    const rows = r.data ?? [];
    scanned += rows.length;
    for (const row of rows) {
      if (isUnitRecord(row)) {
        unitRecords++;
        continue;
      }
      if (records.has(row.id)) dupes++;
      else records.set(row.id, row);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  if (total !== null && scanned < total) {
    partial = true;
    notes.push(`Scanned ${scanned.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} property records in this area. Scan more pages, narrow the area, or add year-built / years-since-sale filters to see the rest.`);
  }

  // 2) Sale listings in the same area, to classify each property (1 request each, cached ~1 day).
  const lp = { ...locationParams(c), limit: String(PAGE_SIZE), includeTotalCount: 'true' };
  let active: RcSaleListing[] = [];
  let inactive: RcSaleListing[] | null = null;
  let activeCount: number | null = null;
  let inactiveCount: number | null = null;
  let inactivePartial = false;
  try {
    const a = track(await rcGet<RcSaleListing[]>('/listings/sale', { ...lp, status: 'Active' }, { user }));
    active = a.data ?? [];
    activeCount = a.total ?? active.length;
    if (activeCount > active.length) notes.push(`Only the ${active.length} most recent of ${activeCount} active listings were checked, so a few listed properties may show as off-market.`);
  } catch (e) {
    if (!(e instanceof RentCastBudgetError)) throw e;
    partial = true;
    notes.push('Active listings could not be checked (request limit reached), so some of these properties may be on the market.');
  }
  try {
    const i = track(await rcGet<RcSaleListing[]>('/listings/sale', { ...lp, status: 'Inactive' }, { user }));
    inactive = i.data ?? [];
    inactiveCount = i.total ?? inactive.length;
    inactivePartial = inactiveCount > inactive.length;
    if (inactivePartial) notes.push(`"Previously listed" checks the ${inactive.length} most recently seen of ${inactiveCount} inactive listings here.`);
  } catch (e) {
    if (!(e instanceof RentCastBudgetError)) throw e;
    partial = true;
    notes.push('Inactive listings could not be checked (request limit reached), so "previously listed" is unknown.');
  }

  // 3) Classify, score, filter.
  const cfg = scoringConfig();
  const idx = { active: indexListings(active), inactive: inactive ? indexListings(inactive) : null };
  const all = [...records.values()].map((r) => toFinderProperty(r, idx, cfg));
  for (const p of all) store.set(p.id, p);
  if (store.size > 20000) for (const k of [...store.keys()].slice(0, store.size - 20000)) store.delete(k);
  const matched = all.filter((p) => passesLocalFilters(p, c)).sort((a, b) => b.opportunity.score - a.opportunity.score);

  if (unitRecords) notes.push(`${unitRecords.toLocaleString('en-US')} records for individual units inside buildings were skipped; results are whole properties.`);
  if (c.minYearsSinceSale) notes.push('Years since sale was filtered by RentCast, so properties with no recorded sale (common in non-disclosure states) are not included.');

  return {
    properties: matched,
    meta: {
      totalAvailable: total,
      recordsScanned: scanned,
      pagesUsed,
      pagesRequested: pages,
      buildings: all.length,
      unitRecordsSkipped: unitRecords,
      duplicatesRemoved: dupes,
      matched: matched.length,
      partial,
      notes,
      requests: { made, fromCache: cached },
      listings: { active: activeCount, inactive: inactiveCount, inactivePartial },
      dataAsOf: oldest,
      budget: remainingBudget(user),
    },
  };
}
