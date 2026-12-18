import { rentEstimate, rentcastEnabled, rentcastUsage } from '../shared/sources/rentcast';
import express from 'express';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { geocode, suggest } from '../shared/sources/geocode';
import { getFmr } from '../shared/sources/hud';
import { fetchStlParcel } from '../shared/sources/stlCity';
import { estimateArv, findSubject, suggestStlAddresses } from '../shared/sources/stlComps';
import { effectiveTaxRate } from '../shared/sources/taxes';
import { bedsFromArea, resolve } from '../shared/resolve';
import { localRent } from '../shared/rents';
import { countyArv, findCountyParcel, suggestCountyAddresses } from '../shared/sources/stlCounty';
import { valueEstimate } from '../shared/sources/rentcast';
import { STATE_EFFECTIVE_RATE } from '../shared/sources/taxes';
import { RentCastBudgetError, RentCastError, remainingBudget } from '../shared/sources/rentcastClient';
import { parseCriteria, runSearch, storedProperty, MAX_PAGES } from '../shared/finder/search';
import { defaultAssumptions, mergeAssumptions, underwrite } from '../shared/finder/underwrite';
import type { FinderProperty } from '../shared/finder/property';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));

// The iOS/Android app loads its pages from inside the app (these origins), not from this server,
// so allow it to call the API. Browsers on any other site still can't.
const APP_ORIGINS = new Set(['capacitor://localhost', 'ionic://localhost', 'https://localhost', 'http://localhost']);
app.use('/api', (req, res, next) => {
  const origin = req.get('origin');
  if (origin && APP_ORIGINS.has(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'content-type, x-dealwise-client');
    res.set('Access-Control-Max-Age', '86400');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(origin && APP_ORIGINS.has(origin) ? 204 : 403);
  next();
});

const withTimeout = (ms: number) => AbortSignal.timeout(ms);

/** Who is asking, for per-user RentCast limits: the browser's anonymous id, else the IP. */
const clientId = (req: express.Request) => {
  const h = String(req.get('x-dealwise-client') ?? '');
  return /^[a-z0-9-]{8,64}$/i.test(h) ? `c:${h}` : `ip:${req.ip ?? 'unknown'}`;
};

// Inbound rate limit for the finder (per client, per minute), on top of the RentCast budget.
const hits = new Map<string, { minute: number; n: number }>();
const finderLimit = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const key = clientId(req);
  const minute = Math.floor(Date.now() / 60000);
  const h = hits.get(key);
  if (!h || h.minute !== minute) hits.set(key, { minute, n: 1 });
  else if (++h.n > 30) return res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
  if (hits.size > 5000) hits.clear();
  next();
};
app.use('/api/finder', finderLimit);

// How many RentCast calls this server has used this month (resets on restart).
app.get('/api/status', (_req, res) => {
  res.json({ rentcast: rentcastEnabled() ? rentcastUsage() : 'off (set RENTCAST_API_KEY)' });
});

// ---- Off-market deal finder ----

app.get('/api/finder/config', (req, res) => {
  res.json({ enabled: rentcastEnabled(), maxPages: MAX_PAGES, budget: remainingBudget(clientId(req)) });
});

app.post('/api/finder/search', async (req, res) => {
  const ref = randomUUID().slice(0, 8);
  if (!rentcastEnabled()) return res.status(503).json({ error: 'The deal finder isn’t set up on this server yet.', ref });
  let c;
  try {
    c = parseCriteria(req.body);
  } catch (e) {
    return res.status(400).json({ error: (e as Error).message, ref });
  }
  try {
    res.json(await runSearch(c, clientId(req)));
  } catch (e) {
    if (e instanceof RentCastBudgetError) return res.status(429).json({ error: e.message, ref });
    console.error(`[${ref}]`, e);
    const msg = e instanceof RentCastError && e.status === 400 ? 'The property data service didn’t accept that search. Check the city spelling and state.' : 'The property data service didn’t respond. Try again in a minute.';
    res.status(502).json({ error: msg, ref });
  }
});

app.get('/api/finder/property/:id', (req, res) => {
  const p = storedProperty(String(req.params.id));
  if (!p) return res.status(404).json({ error: 'Run the search again to load this property.' });
  res.json(p);
});

/** Off-market offer: enriches ONE property with a value and rent estimate (cached), only on request. */
app.post('/api/finder/underwrite', async (req, res) => {
  const ref = randomUUID().slice(0, 8);
  const user = clientId(req);
  const id = String(req.body?.id ?? '');
  // The server's copy is preferred; the browser's saved copy covers a restart (Render resets memory).
  const snap = req.body?.property as FinderProperty | undefined;
  const p: FinderProperty | null = storedProperty(id) ?? (snap && typeof snap.address === 'string' && snap.id === id ? snap : null);
  if (!p) return res.status(404).json({ error: 'Run the search again to load this property.', ref });
  const { a, userKeys } = mergeAssumptions(defaultAssumptions(p), req.body?.assumptions);
  const notes: string[] = [];
  const signal = withTimeout(15000);
  const units = a.units ?? 1;
  const sqftPerUnit = p.sqft && units ? p.sqft / units : null;
  // Record bedrooms below one per unit are a data gap (common for multifamily), so fall back to size.
  const bedsPerUnit = p.beds && p.beds >= units ? p.beds / units : sqftPerUnit ? bedsFromArea(sqftPerUnit) : 2;
  const [value, rent] = await Promise.all([
    valueEstimate(p.address, p.propertyType || null, user, signal).catch((e) => {
      notes.push(e instanceof RentCastBudgetError ? `Value estimate skipped: ${e.message}` : 'The value estimate was unavailable.');
      return null;
    }),
    a.rentPerUnit
      ? Promise.resolve(null)
      : rentEstimate(p.address, { units, bedsPerUnit, sqftPerUnit }, signal, user).then((r) => {
          if (!r) notes.push('No rent estimate was available for this address.');
          return r;
        }),
  ]);
  const fallbackRate = STATE_EFFECTIVE_RATE[p.state];
  const result = underwrite({
    property: p,
    assumptions: a,
    userKeys,
    rent,
    value,
    taxRateFallback: fallbackRate ? { rate: fallbackRate, note: `No tax bill on record; ${(fallbackRate * 100).toFixed(2)}% of price (${p.state} statewide average) assumed.` } : null,
  });
  res.json({ property: p, underwriting: result, rent, value, notes, budget: remainingBudget(user), ref });
});

app.get('/api/suggest', async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (q.length < 4 || q.length > 200) return res.json({ suggestions: [] });
  // St. Louis City parcel addresses first: instant and independent of outside services.
  const local = suggestStlAddresses(q).map((label) => ({ label }));
  if (local.length >= 1) return res.json({ suggestions: local });
  // St. Louis County parcel addresses next (public county parcel service).
  const county = await suggestCountyAddresses(q, withTimeout(4000)).catch(() => []);
  if (county.length >= 1) return res.json({ suggestions: county.map((label) => ({ label })) });
  const remote = await suggest(q, withTimeout(6000)).catch(() => []);
  const seen = new Set(local.map((s) => s.label.toUpperCase()));
  res.json({ suggestions: [...local, ...remote.filter((s) => !seen.has(s.label.toUpperCase()))].slice(0, 5) });
});

app.post('/api/analyze', async (req, res) => {
  const ref = randomUUID().slice(0, 8);
  const address = String(req.body?.address ?? '').trim();
  const allInCost = Number(req.body?.allInCost);
  // Optional: what the student knows about the property, overriding public records.
  const opt = (v: unknown, max: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 1 && n <= max ? n : null;
  };
  const overrides = { units: opt(req.body?.units, 500), beds: opt(req.body?.beds, 2000), sqft: opt(req.body?.sqft, 1_000_000) };
  if (address.length < 5 || address.length > 200) return res.status(400).json({ error: 'Enter a full property address.', ref });
  if (!Number.isFinite(allInCost) || allInCost < 1000 || allInCost > 100_000_000) {
    return res.status(400).json({ error: 'Enter your all-in cost (purchase + rehab + closing) between $1,000 and $100,000,000.', ref });
  }

  try {
    const geo = await geocode(address, withTimeout(10000));
    if (!geo) return res.status(422).json({ error: 'We couldn’t find that address. Check the street number and city.', ref });
    const inStlCity = geo.stateFips === '29' && geo.countyFips === '510';

    let fmrError: string | null = null;
    const street = geo.matchedAddress.split(',')[0];
    const [fmr, taxRate, parcel] = await Promise.all([
      getFmr(geo, withTimeout(10000)).catch(() => {
        fmrError = 'HUD rent data was unavailable right now.';
        return null;
      }),
      effectiveTaxRate(geo.state, geo.stateFips, geo.countyFips, geo.countyName, withTimeout(8000)).catch(() => null),
      inStlCity ? fetchStlParcel(street, withTimeout(20000)).catch(() => null) : Promise.resolve(null),
    ]);

    // ARV from City sales records (St. Louis City only).
    let arvNote: string | null = null;
    let arv = null;
    let countyUnits: typeof parcel = null;
    let buildingArea: number | null = null;
    const found = inStlCity ? findSubject({ parcelId: parcel?.parcelId, street }) : null;
    const subject = found && {
      ...found,
      units: overrides.units ?? found.units,
      area: overrides.sqft ?? (overrides.units && overrides.units !== found.units ? 0 : found.area),
    };
    if (inStlCity) {
      arv = subject ? estimateArv(subject) : null;
      if (!arv) arvNote = subject ? 'Not enough recent sales of similar properties nearby to estimate ARV.' : 'Property not found in the city parcel records, so no ARV.';
    } else if (geo.stateFips === '29' && geo.countyFips === '189') {
      // St. Louis County: appraised values of similar nearby homes (no public sale prices in Missouri).
      const rec = await findCountyParcel(street, geo.zip, withTimeout(12000)).catch(() => null);
      const cp = rec && { ...rec, units: overrides.units ?? rec.units, area: overrides.sqft ?? rec.area };
      buildingArea = cp?.area || null;
      arv = cp ? await countyArv(cp, withTimeout(15000)).catch(() => null) : null;
      if (cp && cp.units >= 1) {
        countyUnits = { parcelId: cp.locator, units: cp.units, annualTax: null, taxYear: null, assessedTotal: null, appraisedTotal: cp.appraised, abated: false, zoning: null, yearBuilt: cp.yearBuilt };
      }
      if (!arv) arvNote = cp ? (cp.units < 1 ? 'This isn’t a residential parcel in the county records, so no ARV.' : 'Not enough similar properties nearby to estimate ARV.') : 'Property not found in the St. Louis County parcel records, so no ARV.';
    } else {
      arvNote = `ARV is available for St. Louis City and St. Louis County addresses only.`;
    }
    if (subject?.area) buildingArea = subject.area;
    const rent = localRent({ inStlCity, cityNbhd: subject?.nbhd, zip: geo.zip });
    // Market rent from nearby rentals (RentCast): one paid call per address, cached.
    const recordUnits = Math.max(overrides.units ?? (parcel ?? countyUnits)?.units ?? 1, 1);
    const area = overrides.sqft ?? buildingArea;
    const bedsPerUnit = overrides.beds ? overrides.beds / recordUnits : area ? bedsFromArea(area / recordUnits) : 2;
    const marketRent = await rentEstimate(
      geo.matchedAddress,
      { units: recordUnits, bedsPerUnit, sqftPerUnit: area ? area / recordUnits : null, bedsEntered: !!overrides.beds },
      withTimeout(10000),
      clientId(req),
    ).catch(() => null);
    res.json(resolve({ inputAddress: address, geo, allInCost, listing: null, fmr, fmrError, taxRate, parcel: parcel ?? countyUnits, arv, arvNote, localRent: rent, buildingArea, overrides, marketRent }));
  } catch (e) {
    console.error(`[${ref}]`, e);
    res.status(502).json({ error: 'A data source didn’t respond. Please try again in a minute.', ref });
  }
});

if (process.env.NODE_ENV === 'production') {
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
  app.use(express.static(dist));
  app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

// Load the bundled St. Louis data up front so the first request is fast.
suggestStlAddresses('1 A');

const port = Number(process.env.PORT ?? 3001);
app.listen(port, () => console.log(`Dealwise API on http://localhost:${port}`));
