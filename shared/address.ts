/**
 * Address keys for matching the same property across sources (RentCast property records,
 * RentCast listings, the Census geocoder, City parcel addresses): "1946 PROVENCHERE PL|63118".
 */
const SUFFIX: Record<string, string> = {
  AVENUE: 'AVE', AV: 'AVE', AVE: 'AVE', STREET: 'ST', STR: 'ST', BOULEVARD: 'BLVD', BLV: 'BLVD', PLACE: 'PL',
  COURT: 'CT', DRIVE: 'DR', ROAD: 'RD', LANE: 'LN', LA: 'LN', TERRACE: 'TER', PARKWAY: 'PKWY', CIRCLE: 'CIR',
  HIGHWAY: 'HWY', NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', SAINT: 'ST',
};

export function normalizeStreet(street: string): string {
  return street
    .toUpperCase()
    .replace(/[.#,]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => SUFFIX[t] ?? t)
    .join(' ');
}

/** Street (first comma part) + 5-digit ZIP. Unit/apartment parts after the first comma are ignored. */
export function addressKey(address: string, zip?: string | null): string {
  const street = normalizeStreet(address.split(',')[0] ?? '');
  const z = zip ?? address.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1] ?? address.match(/\b(\d{5})\b(?!.*\b\d{5}\b)/)?.[1] ?? '';
  return `${street}|${z}`;
}
