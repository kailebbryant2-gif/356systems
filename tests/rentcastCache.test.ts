import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetRentcastForTests, rcGet, usageSnapshot } from '../shared/sources/rentcastClient';

describe('RentCast cache memory cap', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.RENTCAST_API_KEY = 'test-key';
    process.env.RENTCAST_MONTHLY_LIMIT = '100';
    process.env.RENTCAST_USER_DAILY_LIMIT = '100';
    process.env.RENTCAST_CACHE_MAX_MB = '1';
    __resetRentcastForTests();
  });
  afterEach(() => {
    process.env = { ...env };
    vi.unstubAllGlobals();
    __resetRentcastForTests();
  });

  it('drops the least recently used responses once over the cap', async () => {
    const big = 'x'.repeat(300_000); // ~0.3 MB per response
    const fetchMock = vi.fn(async () => new Response(JSON.stringify([{ id: 'a', note: big }]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const get = (zip: string) => rcGet('/properties', { zipCode: zip }, { user: 'u' });

    for (const z of ['1', '2', '3']) await get(z);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await get('1'); // cached; now the most recently used
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await get('4'); // over 1 MB: drops the least recently used ("2")
    expect(usageSnapshot().cacheMb).toBeLessThanOrEqual(1);
    await get('1');
    await get('4');
    expect(fetchMock).toHaveBeenCalledTimes(4);
    await get('2'); // was dropped, so it's fetched again
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});
