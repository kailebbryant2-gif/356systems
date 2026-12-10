import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressKey } from '../shared/address';
import { indexListings, isUnitRecord, toFinderProperty, type RcPropertyRecord, type RcSaleListing } from '../shared/finder/property';
import { DEFAULT_SCORING, scoreProperty, scoringConfig } from '../shared/finder/scoring';
import { categoryOf, parseCriteria, passesLocalFilters, propertyParams, runSearch } from '../shared/finder/search';
import { defaultAssumptions, mergeAssumptions, underwrite } from '../shared/finder/underwrite';
import { __resetRentcastForTests } from '../shared/sources/rentcastClient';

// Synthetic records shaped like RentCast responses (no real owner data).
const NOW = new Date('2026-12-01T00:00:00Z');
const rec = (o: Partial<RcPropertyRecord> = {}): RcPropertyRecord => ({
  id: '100-Test-Ave,-Saint-Louis,-MO-63118',
  formattedAddress: '100 Test Ave, Saint Louis, MO 63118',
  addressLine1: '100 Test Ave',
  city: 'Saint Louis',
  state: 'MO',
  zipCode: '63118',
  propertyType: 'Multi-Family',
  yearBuilt: 1910,
  squareFootage: 2400,
  bedrooms: 4,
  bathrooms: 2,
  lastSaleDate: '2008-05-01T00:00:00.000Z',
  lastSalePrice: 90000,
  features: { unitCount: 2 },
  propertyTaxes: { '2024': { year: 2024, total: 1700 }, '2025': { year: 2025, total: 1800 } },
  owner: { names: ['Test Owner'], type: 'Individual', mailingAddress: { formattedAddress: '1 Elsewhere Rd, Austin, TX 78701', city: 'Austin', state: 'TX', zipCode: '78701' } },
  ownerOccupied: false,
  ...o,
}) as RcPropertyRecord;
const none = { active: indexListings([]), inactive: indexListings([]) };

describe('address keys', () => {
  it('normalizes suffixes and case so listings and records match', () => {
    expect(addressKey('100 Test Avenue', '63118')).toBe(addressKey('100 TEST AVE', '63118'));
    expect(addressKey('5 North Main Street', '1')).toBe(addressKey('5 N Main St', '1'));
  });
});

describe('opportunity score', () => {
  it('adds the default weights and explains each', () => {
    const s = scoreProperty({ yearsSinceSale: 18, absentee: true, outOfState: true, previouslyListed: true, yearBuilt: 1920 });
    expect(s.score).toBe(100);
    expect(s.reasons.map((r) => r.points)).toEqual([30, 20, 15, 20, 15]);
    expect(s.completeness).toEqual({ known: 5, total: 5 });
  });
  it('missing data earns nothing and lowers completeness, not the score of known facts', () => {
    const s = scoreProperty({ yearsSinceSale: null, absentee: true, outOfState: null, previouslyListed: false, yearBuilt: 2001 });
    expect(s.score).toBe(20);
    expect(s.completeness).toEqual({ known: 3, total: 5 });
    expect(s.reasons[0].met).toBeNull();
  });
  it('weights are configurable', () => {
    const cfg = scoringConfig(JSON.stringify({ absentee: { points: 50 } }));
    expect(cfg.absentee.points).toBe(50);
    expect(cfg.yearsSinceSale).toEqual(DEFAULT_SCORING.yearsSinceSale);
    expect(scoringConfig('not json')).toEqual(DEFAULT_SCORING);
  });
});

describe('property normalization', () => {
  it('derives absentee, out-of-state, years since sale and the latest tax bill', () => {
    const p = toFinderProperty(rec(), none, undefined, NOW);
    expect(p.units).toBe(2);
    expect(p.absentee).toBe(true);
    expect(p.absenteeBasis).toBe('record');
    expect(p.outOfState).toBe(true);
    expect(p.yearsSinceSale).toBeCloseTo(18.6, 0);
    expect(p.tax).toEqual({ year: 2025, total: 1800 });
    expect(p.listing.status).toBe('none-found');
    expect(p.opportunity.score).toBe(80); // all but previously listed
  });
  it('uses the mailing address when the occupancy flag is missing, and never guesses otherwise', () => {
    const same = toFinderProperty(rec({ ownerOccupied: undefined, owner: { names: [], mailingAddress: { formattedAddress: '100 TEST AVENUE, Saint Louis, MO 63118', state: 'MO', zipCode: '63118' } } }), none, undefined, NOW);
    expect(same.absentee).toBe(false);
    expect(same.absenteeBasis).toBe('mailing-address');
    expect(same.outOfState).toBe(false);
    const unknown = toFinderProperty(rec({ ownerOccupied: undefined, owner: undefined, lastSaleDate: undefined, features: {} }), none, undefined, NOW);
    expect([unknown.absentee, unknown.outOfState, unknown.yearsSinceSale, unknown.units]).toEqual([null, null, null, null]);
  });
  it('flags unit-level records', () => {
    expect(isUnitRecord(rec({ addressLine2: 'Unit 2B' }))).toBe(true);
    expect(isUnitRecord(rec())).toBe(false);
  });
  it('classifies listing status by id or address', () => {
    const active: RcSaleListing = { id: 'other-id', addressLine1: '100 TEST AVENUE', zipCode: '63118', status: 'Active', price: 200000, listedDate: '2026-11-01' };
    expect(toFinderProperty(rec(), { active: indexListings([active]), inactive: indexListings([]) }, undefined, NOW).listing.status).toBe('active');
    const old: RcSaleListing = { id: rec().id, status: 'Inactive', price: 180000, listedDate: '2025-03-01', removedDate: '2025-06-01' };
    const p = toFinderProperty(rec(), { active: indexListings([]), inactive: indexListings([old]) }, undefined, NOW);
    expect(p.listing.status).toBe('previously-listed');
    expect(p.opportunity.score).toBe(100);
    const sold = toFinderProperty(rec({ lastSaleDate: '2025-07-01' }), { active: indexListings([]), inactive: indexListings([old]) }, undefined, NOW);
    expect(sold.listing.status).toBe('sold-after-listing');
    const unchecked = toFinderProperty(rec(), { active: indexListings([]), inactive: null }, undefined, NOW);
    expect(unchecked.opportunity.reasons.find((r) => r.key === 'previouslyListed')!.met).toBeNull();
  });
});

describe('search criteria', () => {
  it('validates input and builds only documented RentCast parameters', () => {
    const c = parseCriteria({ location: { mode: 'city', city: 'saint louis', state: 'mo' }, propertyTypes: ['Multi-Family', 'Apartment', 'Condo'], minYearsSinceSale: 10, yearBuiltMax: 1990, pages: 99 });
    expect(c.location).toEqual({ mode: 'city', city: 'Saint Louis', state: 'MO' });
    expect(c.propertyTypes).toEqual(['Multi-Family', 'Apartment']);
    expect(c.pages).toBeLessThanOrEqual(10);
    expect(propertyParams(c)).toEqual({
      propertyType: 'Multi-Family|Apartment', city: 'Saint Louis', state: 'MO', limit: '500', includeTotalCount: 'true', yearBuilt: '*:1990', saleDateRange: '3650:*',
    });
    expect(() => parseCriteria({ location: { mode: 'zip', zip: '123' }, propertyTypes: ['Multi-Family'] })).toThrow(/ZIP/);
    expect(() => parseCriteria({ location: { mode: 'zip', zip: '63118' }, propertyTypes: [] })).toThrow(/type/);
  });
  it('local filters: unknown values never pass an "only" filter', () => {
    const c = parseCriteria({ location: { mode: 'zip', zip: '63118' }, propertyTypes: ['Multi-Family'], minUnits: 2, absenteeOnly: true, ownerType: 'Organization' });
    const p = toFinderProperty(rec(), none, undefined, NOW);
    expect(passesLocalFilters(p, c)).toBe(false); // Individual owner
    expect(passesLocalFilters({ ...p, owner: { ...p.owner, type: 'Organization' } }, c)).toBe(true);
    expect(passesLocalFilters({ ...p, owner: { ...p.owner, type: 'Organization' }, units: null }, c)).toBe(false);
  });
});

describe('single family and categories', () => {
  it('categorizes by unit count first, then by RentCast type', () => {
    expect(categoryOf({ units: 4, propertyType: 'Apartment' })).toBe('Multi-Family');
    expect(categoryOf({ units: 12, propertyType: 'Apartment' })).toBe('Apartment');
    expect(categoryOf({ units: 80, propertyType: 'Apartment' })).toBeNull();
    expect(categoryOf({ units: null, propertyType: 'Single Family' })).toBe('Single Family');
    expect(categoryOf({ units: null, propertyType: 'Condo' })).toBeNull();
  });
  it('searches single-family homes and filters to the chosen categories', () => {
    const c = parseCriteria({ location: { mode: 'zip', zip: '63118' }, propertyTypes: ['Single Family'] });
    expect(propertyParams(c).propertyType).toBe('Single Family');
    const house = toFinderProperty(rec({ propertyType: 'Single Family', features: {} }), none, undefined, NOW);
    expect(passesLocalFilters(house, c)).toBe(true);
    expect(passesLocalFilters(toFinderProperty(rec(), none, undefined, NOW), c)).toBe(false);
  });
  it('underwrites a single-family home as one unit with tenant-paid water', () => {
    const house = toFinderProperty(rec({ propertyType: 'Single Family', features: {} }), none, undefined, NOW);
    const a = defaultAssumptions(house);
    expect(a.units).toBe(1);
    expect(a.downPct).toBe(0.15);
    const u = underwrite({ property: house, assumptions: a, rent: { rent: 1400, low: 1, high: 2, beds: 3, comps: [] } as any, value: { value: 160000, low: 1, high: 2, comps: [] }, taxRateFallback: null });
    expect(u.ok).toBe(true);
    expect(u.annual!.utilities).toBe(0);
    expect(u.value.basis).toBe('avm');
    expect(u.lines.find((l) => l.key === 'units')!.source).toBe('default');
  });
});

describe('search requests and budget', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.RENTCAST_API_KEY = 'test-key';
    process.env.RENTCAST_MONTHLY_LIMIT = '2';
    __resetRentcastForTests();
  });
  afterEach(() => {
    process.env = { ...env };
    vi.unstubAllGlobals();
    __resetRentcastForTests();
  });

  it('pages, skips unit records, caches, and reports partial results at the limit', async () => {
    const calls: string[] = [];
    const page = [rec(), rec({ id: 'u1', addressLine2: 'Unit 1' }), ...Array.from({ length: 498 }, (_, i) => rec({ id: `b${i}`, addressLine1: `${i} Test Ave` }))];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
      calls.push(String(url));
      expect(init.headers['X-Api-Key']).toBe('test-key');
      const body = String(url).includes('/properties') ? page : [];
      return new Response(JSON.stringify(body), { status: 200, headers: { 'X-Total-Count': '1200' } });
    }));
    const c = parseCriteria({ location: { mode: 'zip', zip: '63118' }, propertyTypes: ['Multi-Family'], pages: 3 });
    const r = await runSearch(c, 'tester');
    // Limit 2: two property pages, then no budget for more pages or listings.
    expect(calls.length).toBe(2);
    expect(calls.every((u) => u.startsWith('https://api.rentcast.io/v1/properties?'))).toBe(true);
    expect(r.meta.partial).toBe(true);
    expect(r.meta.unitRecordsSkipped).toBe(2);
    expect(r.meta.notes.join(' ')).toMatch(/limit/i);
    expect(r.meta.listings.inactive).toBeNull();
    // Same search again: served from cache, no new requests.
    const again = await runSearch({ ...c, pages: 2 }, 'tester');
    expect(calls.length).toBe(2);
    expect(again.meta.requests.fromCache).toBe(2);
  });
});

describe('off-market underwriting', () => {
  const p = toFinderProperty(rec({ features: { unitCount: 4 } }), none, undefined, NOW);
  const rent = { rent: 1000, low: 900, high: 1100, beds: 2, comps: [] } as any;

  it('requires units and rent instead of inventing them', () => {
    const q = toFinderProperty(rec({ features: {} }), none, undefined, NOW);
    const u = underwrite({ property: q, assumptions: defaultAssumptions(q), rent: null, value: null, taxRateFallback: null });
    expect(u.ok).toBe(false);
    expect(u.missing.length).toBe(2);
    expect(u.mao.offer).toBeNull();
  });

  it('computes a MAO that meets every target and the 75% rule', () => {
    const u = underwrite({ property: p, assumptions: defaultAssumptions(p), rent, value: null, taxRateFallback: null });
    expect(u.ok).toBe(true);
    expect(u.annual!.grossRent).toBe(48000);
    expect(u.annual!.taxes).toBe(1800); // the record's bill
    expect(u.lines.find((l) => l.key === 'taxes')!.source).toBe('verified');
    expect(u.lines.find((l) => l.key === 'rent')!.source).toBe('estimate');
    const at = u.atOffer!;
    expect(u.mao.offer).toBeGreaterThan(0);
    expect(at.dscr).toBeGreaterThanOrEqual(1.2);
    expect(at.cashFlowPerUnitMonthly).toBeGreaterThanOrEqual(150);
    expect(at.cashOnCash).toBeGreaterThanOrEqual(0.1 - 1e-9);
    expect(at.allIn).toBeLessThanOrEqual(u.value.stabilized! * 0.75 + 1);
    expect(at.capitalRequired).toBeCloseTo(at.downPayment + at.closing, 0);
  });

  it('5+ units are valued on income; user inputs are tagged as yours', () => {
    const big = toFinderProperty(rec({ propertyType: 'Apartment', features: { unitCount: 12 } }), none, undefined, NOW);
    const { a, userKeys } = mergeAssumptions(defaultAssumptions(big), { rehab: 60000, rentPerUnit: 950, downPct: 5 /* invalid, ignored */ });
    expect(a.downPct).toBe(0.2);
    const u = underwrite({ property: big, assumptions: a, userKeys, rent: null, value: { value: 2_000_000, low: 1, high: 2, comps: [] }, taxRateFallback: null });
    expect(u.value.basis).toBe('income');
    expect(u.value.stabilized).toBe(u.value.income);
    expect(u.lines.find((l) => l.key === 'rent')!.source).toBe('user');
    expect(u.lines.find((l) => l.key === 'rehab')!.source).toBe('user');
    expect(u.annual!.management).toBeGreaterThan(0);
    // NOI / cap rate ≈ income value
    expect(Math.abs(u.annual!.noi / a.capRate - u.value.income!)).toBeLessThan(u.value.income! * 0.05);
  });
});
