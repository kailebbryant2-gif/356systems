import { addressKey } from '../address';
import { scoreProperty, type OpportunityScore, type ScoringConfig } from './scoring';

/** Raw RentCast shapes we read (only documented fields; every one may be missing). */
export interface RcPropertyRecord {
  id: string;
  formattedAddress?: string;
  addressLine1?: string;
  addressLine2?: string | null;
  city?: string;
  state?: string;
  zipCode?: string;
  county?: string;
  latitude?: number;
  longitude?: number;
  propertyType?: string;
  bedrooms?: number;
  bathrooms?: number;
  squareFootage?: number;
  lotSize?: number;
  yearBuilt?: number;
  assessorID?: string;
  zoning?: string;
  lastSaleDate?: string;
  lastSalePrice?: number;
  features?: { unitCount?: number; floorCount?: number; architectureType?: string; [k: string]: unknown };
  taxAssessments?: Record<string, { year?: number; value?: number; land?: number; improvements?: number }>;
  propertyTaxes?: Record<string, { year?: number; total?: number }>;
  history?: Record<string, { event?: string; date?: string; price?: number }>;
  owner?: {
    names?: string[];
    type?: string;
    mailingAddress?: { formattedAddress?: string; addressLine1?: string; city?: string; state?: string; zipCode?: string };
  };
  ownerOccupied?: boolean;
}

export interface RcSaleListing {
  id: string;
  formattedAddress?: string;
  addressLine1?: string;
  zipCode?: string;
  status?: string;
  price?: number;
  listingType?: string;
  listedDate?: string | null;
  removedDate?: string | null;
  lastSeenDate?: string | null;
  daysOnMarket?: number;
}

export type ListingStatus = 'active' | 'previously-listed' | 'sold-after-listing' | 'none-found';

export interface ListingInfo {
  status: ListingStatus;
  price: number | null;
  listedDate: string | null;
  removedDate: string | null;
  daysOnMarket: number | null;
  listingType: string | null;
}

/** One building, as shown in the finder. Every field is from the RentCast record or derived from it. */
export interface FinderProperty {
  id: string;
  address: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  county: string | null;
  lat: number | null;
  lon: number | null;
  propertyType: 'Multi-Family' | 'Apartment' | string;
  units: number | null;
  yearBuilt: number | null;
  sqft: number | null;
  lotSize: number | null;
  beds: number | null;
  baths: number | null;
  floors: number | null;
  zoning: string | null;
  assessorId: string | null;
  owner: {
    names: string[];
    type: 'Individual' | 'Organization' | null;
    mailing: { address: string | null; city: string | null; state: string | null; zip: string | null } | null;
    occupied: boolean | null;
  };
  /** Derived: not owner-occupied (from the record's flag, or a mailing address elsewhere when the flag is missing). */
  absentee: boolean | null;
  absenteeBasis: 'record' | 'mailing-address' | null;
  outOfState: boolean | null;
  lastSaleDate: string | null; // YYYY-MM-DD
  lastSalePrice: number | null;
  yearsSinceSale: number | null;
  tax: { year: number; total: number } | null;
  assessment: { year: number; value: number } | null;
  saleHistory: { date: string; price: number | null }[];
  taxHistory: { year: number; total: number }[];
  listing: ListingInfo;
  opportunity: OpportunityScore;
}

const iso = (s?: string | null) => (s ? s.slice(0, 10) : null);
const pos = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);

/** A record for one unit inside a building ("Unit 3920B"), not the building itself. */
export const isUnitRecord = (r: RcPropertyRecord) => !!(r.addressLine2 && r.addressLine2.trim());

export interface ListingIndex {
  byId: Map<string, RcSaleListing>;
  byAddr: Map<string, RcSaleListing>;
}

export function indexListings(listings: RcSaleListing[]): ListingIndex {
  const byId = new Map<string, RcSaleListing>();
  const byAddr = new Map<string, RcSaleListing>();
  // Most recently seen first, so the newest listing for an address wins.
  const sorted = [...listings].sort((a, b) => String(b.lastSeenDate ?? '').localeCompare(String(a.lastSeenDate ?? '')));
  for (const l of sorted) {
    if (!byId.has(l.id)) byId.set(l.id, l);
    const k = addressKey(l.addressLine1 ?? l.formattedAddress ?? '', l.zipCode);
    if (!byAddr.has(k)) byAddr.set(k, l);
  }
  return { byId, byAddr };
}

export function matchListing(r: RcPropertyRecord, idx: ListingIndex): RcSaleListing | null {
  return idx.byId.get(r.id) ?? idx.byAddr.get(addressKey(r.addressLine1 ?? r.formattedAddress ?? '', r.zipCode)) ?? null;
}

function latest<T extends { year?: number }>(o: Record<string, T> | undefined): T | null {
  if (!o) return null;
  const ys = Object.keys(o).sort();
  return ys.length ? o[ys[ys.length - 1]] : null;
}

export function toFinderProperty(
  r: RcPropertyRecord,
  listings: { active: ListingIndex; inactive: ListingIndex | null },
  cfg?: ScoringConfig,
  now = new Date(),
): FinderProperty {
  const street = r.addressLine1 ?? r.formattedAddress?.split(',')[0] ?? '';
  const state = r.state ?? '';
  const mail = r.owner?.mailingAddress;
  const mailing = mail && (mail.formattedAddress || mail.city || mail.state)
    ? { address: mail.formattedAddress ?? mail.addressLine1 ?? null, city: mail.city ?? null, state: mail.state ?? null, zip: mail.zipCode ?? null }
    : null;
  const ownerType = r.owner?.type === 'Individual' || r.owner?.type === 'Organization' ? r.owner.type : null;

  // Absentee: the record's owner-occupied flag; if it's missing, a mailing address that isn't the property.
  let absentee: boolean | null = null;
  let absenteeBasis: FinderProperty['absenteeBasis'] = null;
  if (typeof r.ownerOccupied === 'boolean') {
    absentee = !r.ownerOccupied;
    absenteeBasis = 'record';
  } else if (mailing?.address) {
    absentee = addressKey(mailing.address, mailing.zip) !== addressKey(street, r.zipCode);
    absenteeBasis = 'mailing-address';
  }
  const outOfState = mailing?.state && state ? mailing.state.toUpperCase() !== state.toUpperCase() : null;

  const lastSaleDate = iso(r.lastSaleDate);
  const yearsSinceSale = lastSaleDate ? (now.getTime() - new Date(lastSaleDate).getTime()) / (365.25 * 86400e3) : null;

  const t = latest(r.propertyTaxes);
  const a = latest(r.taxAssessments);

  // Listing status: active listing → on market. Else an inactive listing with no sale recorded after it
  // was listed → previously listed. Absence of a listing doesn't prove a property was never listed.
  const act = matchListing(r, listings.active);
  const inact = !act && listings.inactive ? matchListing(r, listings.inactive) : null;
  let listing: ListingInfo;
  const fromListing = (l: RcSaleListing, status: ListingStatus): ListingInfo => ({
    status,
    price: pos(l.price),
    listedDate: iso(l.listedDate),
    removedDate: iso(l.removedDate),
    daysOnMarket: pos(l.daysOnMarket),
    listingType: l.listingType ?? null,
  });
  if (act) listing = fromListing(act, 'active');
  else if (inact) {
    const soldAfter = !!(lastSaleDate && inact.listedDate && lastSaleDate >= inact.listedDate.slice(0, 10));
    listing = fromListing(inact, soldAfter ? 'sold-after-listing' : 'previously-listed');
  } else listing = { status: 'none-found', price: null, listedDate: null, removedDate: null, daysOnMarket: null, listingType: null };

  const previouslyListed = listings.inactive === null ? null : listing.status === 'previously-listed';

  return {
    id: r.id,
    address: r.formattedAddress ?? `${street}, ${r.city ?? ''}, ${state} ${r.zipCode ?? ''}`,
    street,
    city: r.city ?? '',
    state,
    zip: r.zipCode ?? '',
    county: r.county ?? null,
    lat: typeof r.latitude === 'number' ? r.latitude : null,
    lon: typeof r.longitude === 'number' ? r.longitude : null,
    propertyType: r.propertyType ?? '',
    units: pos(r.features?.unitCount),
    yearBuilt: pos(r.yearBuilt),
    sqft: pos(r.squareFootage),
    lotSize: pos(r.lotSize),
    beds: pos(r.bedrooms),
    baths: pos(r.bathrooms),
    floors: pos(r.features?.floorCount),
    zoning: r.zoning ?? null,
    assessorId: r.assessorID ?? null,
    owner: { names: (r.owner?.names ?? []).filter(Boolean), type: ownerType, mailing, occupied: typeof r.ownerOccupied === 'boolean' ? r.ownerOccupied : null },
    absentee,
    absenteeBasis,
    outOfState,
    lastSaleDate,
    lastSalePrice: pos(r.lastSalePrice),
    yearsSinceSale: yearsSinceSale === null ? null : Math.round(yearsSinceSale * 10) / 10,
    tax: t && pos(t.total) ? { year: t.year ?? 0, total: t.total! } : null,
    assessment: a && pos(a.value) ? { year: a.year ?? 0, value: a.value! } : null,
    saleHistory: Object.values(r.history ?? {})
      .filter((h) => h.event === 'Sale' && h.date)
      .map((h) => ({ date: iso(h.date)!, price: pos(h.price) }))
      .sort((x, y) => y.date.localeCompare(x.date)),
    taxHistory: Object.values(r.propertyTaxes ?? {})
      .filter((x) => x.year && pos(x.total))
      .map((x) => ({ year: x.year!, total: x.total! }))
      .sort((x, y) => y.year - x.year),
    listing,
    opportunity: scoreProperty(
      { yearsSinceSale, absentee, outOfState, previouslyListed, yearBuilt: pos(r.yearBuilt) },
      cfg,
    ),
  };
}
