/**
 * RentCast rent estimate (long-term rental AVM): the whole home for single-family, or one
 * unit for 2+ unit buildings (priced against nearby apartments with the same bedroom count).
 * https://developers.rentcast.io  ·  key in the RENTCAST_API_KEY environment variable.
 *
 * At most ONE API call per address: results are cached for 30 days per address (whatever bedroom
 * count was asked for first; a later run with a different count reuses it rather than paying again), and
 * calls stop at RENTCAST_MONTHLY_LIMIT per calendar month (default 50, the free plan) so the
 * app never runs into overage charges. The counter lives in memory, so it restarts with the server.
 */

export interface RentComp {
  address: string;
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  rent: number;
  miles: number | null;
  date: string | null; // YYYY-MM-DD listed
}

export interface RentEstimate {
  rent: number;
  low: number;
  high: number;
  /** RentCast's property record for the subject. */
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  propertyType: string | null;
  comps: RentComp[];
}

import { addressKey } from '../address';
import { rcGet, RentCastBudgetError, rentcastConfig, usageSnapshot } from './rentcastClient';

export function rentcastEnabled(): boolean {
  return rentcastConfig().enabled;
}

export function rentcastUsage() {
  return usageSnapshot();
}

/** Parse the API response (pure, for tests). */
export function parseRentcast(d: any): RentEstimate | null {
  if (!d || !(Number(d.rent) > 0)) return null;
  const s = d.subjectProperty ?? {};
  const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  return {
    rent: Math.round(Number(d.rent)),
    low: Math.round(Number(d.rentRangeLow) || Number(d.rent)),
    high: Math.round(Number(d.rentRangeHigh) || Number(d.rent)),
    beds: num(s.bedrooms),
    baths: num(s.bathrooms),
    sqft: num(s.squareFootage),
    propertyType: s.propertyType ?? null,
    comps: (Array.isArray(d.comparables) ? d.comparables : [])
      .filter((c: any) => Number(c.price) > 0)
      .map((c: any) => ({
        address: String(c.formattedAddress ?? c.addressLine1 ?? ''),
        beds: num(c.bedrooms),
        baths: num(c.bathrooms),
        sqft: num(c.squareFootage),
        rent: Math.round(Number(c.price)),
        miles: Number.isFinite(Number(c.distance)) ? Math.round(Number(c.distance) * 100) / 100 : null,
        date: typeof c.listedDate === 'string' ? c.listedDate.slice(0, 10) : null,
      }))
      .slice(0, 8),
  };
}

/** Typical unit size by bedrooms, when the record has no building area. */
const UNIT_SQFT = { 1: 650, 2: 900, 3: 1150, 4: 1400 } as const;

/** Cache key for a property's rent estimate: one per address, whatever was asked first. */
export const rentCacheKey = (address: string) => `rent|${addressKey(address)}`;

export async function rentEstimate(
  address: string,
  building: { units: number; bedsPerUnit: number; sqftPerUnit?: number | null; bedsEntered?: boolean },
  signal?: AbortSignal,
  user = 'analyzer',
): Promise<RentEstimate | null> {
  if (!rentcastEnabled()) return null;
  const multi = building.units > 1;
  const beds = Math.min(Math.max(Math.round(building.bedsPerUnit), 1), 4) as 1 | 2 | 3 | 4;
  const params: Record<string, string> = { address, compCount: '10' };
  if (!multi && building.bedsEntered) params.bedrooms = String(beds);
  if (multi) {
    params.propertyType = 'Apartment';
    params.bedrooms = String(beds);
    params.bathrooms = '1';
    params.squareFootage = String(Math.round(building.sqftPerUnit || UNIT_SQFT[beds]));
  }
  try {
    // One call per address: the cache key ignores the bedroom count, so a later run with a different
    // count reuses this answer instead of paying again.
    const r = await rcGet<any>('/avm/rent/long-term', params, { user, signal, cacheKey: rentCacheKey(address) });
    return r.data ? parseRentcast(r.data) : null;
  } catch (e) {
    if (e instanceof RentCastBudgetError) return null;
    return null;
  }
}

export interface ValueEstimate {
  value: number;
  low: number;
  high: number;
  comps: { address: string; price: number; status: string | null; beds: number | null; baths: number | null; sqft: number | null; units: null; miles: number | null; daysOnMarket: number | null; date: string | null; propertyType: string | null }[];
}

/** Parse GET /avm/value (pure, for tests). For Multi-Family / Apartment it values the whole building. */
export function parseValueEstimate(d: any): ValueEstimate | null {
  if (!d || !(Number(d.price) > 0)) return null;
  const n = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  return {
    value: Math.round(Number(d.price)),
    low: Math.round(Number(d.priceRangeLow) || Number(d.price)),
    high: Math.round(Number(d.priceRangeHigh) || Number(d.price)),
    comps: (Array.isArray(d.comparables) ? d.comparables : [])
      .filter((c: any) => Number(c.price) > 0)
      .slice(0, 8)
      .map((c: any) => ({
        address: String(c.formattedAddress ?? ''),
        price: Math.round(Number(c.price)),
        status: c.status ?? null,
        beds: n(c.bedrooms),
        baths: n(c.bathrooms),
        sqft: n(c.squareFootage),
        units: null,
        miles: Number.isFinite(Number(c.distance)) ? Math.round(Number(c.distance) * 100) / 100 : null,
        daysOnMarket: n(c.daysOnMarket),
        date: typeof (c.removedDate ?? c.lastSeenDate) === 'string' ? String(c.removedDate ?? c.lastSeenDate).slice(0, 10) : null,
        propertyType: c.propertyType ?? null,
      })),
  };
}

export async function valueEstimate(address: string, propertyType: string | null, user: string, signal?: AbortSignal): Promise<ValueEstimate | null> {
  const params: Record<string, string> = { address, compCount: '10' };
  if (propertyType) params.propertyType = propertyType;
  const r = await rcGet<any>('/avm/value', params, { user, signal, cacheKey: `value|${addressKey(address)}` });
  return r.data ? parseValueEstimate(r.data) : null;
}
