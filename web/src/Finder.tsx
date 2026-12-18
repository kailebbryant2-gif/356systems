import { useEffect, useMemo, useState } from 'react';
import type { FinderProperty } from '../../shared/finder/property';
import type { SearchMeta } from '../../shared/finder/search';
import type { Underwriting } from '../../shared/finder/underwrite';
import type { RentEstimate, ValueEstimate } from '../../shared/sources/rentcast';
import { IconArrow, IconPin, Tag, type AnalyzePrefill } from './App';
import { clientId, loadJson, saveJson } from './client';
import { apiUrl, shareText, syncReminders } from './native';
import { money, pct, ratio } from './format';

// ---------------- API ----------------

async function api<T>(path: string, body?: unknown): Promise<T> {
  if (!navigator.onLine) throw new Error('You’re offline. Connect to the internet to search or analyze. Your saved pipeline still works.');
  const r = await fetch(apiUrl(path), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', 'x-dealwise-client': clientId() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.ref ? `${d.error} (ref ${d.ref})` : (d.error ?? 'Something went wrong. Please try again.'));
  return d as T;
}

interface FinderConfig {
  enabled: boolean;
  maxPages: number;
  budget: { global: number; user: number };
}

// ---------------- Pipeline (saved in this browser) ----------------

export const STAGES = ['Identified', 'Researching', 'Owner Contacted', 'Underwriting', 'Offer Submitted', 'Under Contract', 'Acquired', 'Passed'] as const;
type Stage = (typeof STAGES)[number];

interface SavedDeal {
  id: string;
  property: FinderProperty;
  stage: Stage;
  notes: string;
  contact: { name: string; phone: string; email: string };
  proposedOffer: string;
  followUp: string;
  mao: number | null;
  savedAt: string;
  updatedAt: string;
}

const PIPE_KEY = 'dealwise.pipeline.v1';

function usePipeline() {
  const [deals, setDeals] = useState<SavedDeal[]>(() => loadJson<SavedDeal[]>(PIPE_KEY, []));
  useEffect(() => saveJson(PIPE_KEY, deals), [deals]);
  // App: a reminder notification on each follow-up date (skips Passed / Acquired deals).
  const remindKey = deals.map((d) => `${d.id}|${d.followUp}|${d.stage}`).join(',');
  useEffect(() => {
    const t = window.setTimeout(() => {
      syncReminders(
        deals
          .filter((d) => d.followUp && d.stage !== 'Passed' && d.stage !== 'Acquired')
          .map((d) => ({ dealId: d.id, date: d.followUp, title: `Follow up: ${d.property.street}`, body: `${d.stage}${d.contact.name ? ` · ${d.contact.name}` : ''}${d.contact.phone ? ` · ${d.contact.phone}` : ''}` })),
      );
    }, 800);
    return () => window.clearTimeout(t);
  }, [remindKey]);
  const save = (p: FinderProperty, mao: number | null = null) =>
    setDeals((ds) => {
      const now = new Date().toISOString();
      const i = ds.findIndex((d) => d.id === p.id);
      if (i >= 0) return ds.map((d, j) => (j === i ? { ...d, property: p, mao: mao ?? d.mao, updatedAt: now } : d));
      return [{ id: p.id, property: p, stage: 'Identified', notes: '', contact: { name: '', phone: '', email: '' }, proposedOffer: mao ? String(mao) : '', followUp: '', mao, savedAt: now, updatedAt: now }, ...ds];
    });
  const update = (id: string, patch: Partial<SavedDeal>) => setDeals((ds) => ds.map((d) => (d.id === id ? { ...d, ...patch, updatedAt: new Date().toISOString() } : d)));
  const remove = (id: string) => setDeals((ds) => ds.filter((d) => d.id !== id));
  return { deals, save, update, remove, has: (id: string) => deals.some((d) => d.id === id) };
}

// ---------------- Helpers ----------------

const num = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString('en-US'));
const date = (s: string | null | undefined) => {
  if (!s) return '—';
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};
const yesNo = (b: boolean | null) => (b === null ? 'Unknown' : b ? 'Yes' : 'No');
const titleCase = (s: string) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());

const typeLabel = (p: FinderProperty) => {
  const u = p.units ?? (p.propertyType === 'Single Family' ? 1 : null);
  if (u === 1) return 'Single family';
  if (u && u <= 4) return `Small multifamily (${u})`;
  if (u) return `Multifamily (${u})`;
  return p.propertyType === 'Multi-Family' ? 'Small multifamily' : p.propertyType === 'Apartment' ? 'Multifamily' : p.propertyType || '—';
};

/** Google Maps Street View at the property (a plain link: no key, no cost). Falls back to the address. */
const streetViewUrl = (p: FinderProperty) =>
  p.lat !== null && p.lon !== null
    ? `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${p.lat},${p.lon}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.address)}`;

/** Zillow's address search: opens the property's page (photos, past listings) when Zillow has it. */
const zillowUrl = (p: FinderProperty) =>
  `https://www.zillow.com/homes/${encodeURIComponent(p.address.replace(/[,#]/g, ' ').trim().replace(/\s+/g, '-'))}_rb/`;

function StreetViewLink({ p }: { p: FinderProperty }) {
  return (
    <>
      <a className="btn-ghost" href={zillowUrl(p)} target="_blank" rel="noopener noreferrer">
        See pictures
      </a>
      <a className="btn-ghost" href={streetViewUrl(p)} target="_blank" rel="noopener noreferrer">
        View on Street View
      </a>
    </>
  );
}

/** Share a deal (native share sheet in the app; share sheet or clipboard on the web). */
function ShareButton({ p, mao, offer }: { p: FinderProperty; mao?: number | null; offer?: string }) {
  const [msg, setMsg] = useState('');
  const share = async () => {
    const lines = [
      p.address,
      [typeLabel(p), p.yearBuilt ? `built ${p.yearBuilt}` : null, p.sqft ? `${num(p.sqft)} sq ft` : null].filter(Boolean).join(' · '),
      mao ? `Max allowable offer: ${money(mao)}` : null,
      offer ? `Proposed offer: ${money(Number(offer))}` : null,
      `Street View: ${streetViewUrl(p)}`,
    ].filter(Boolean);
    const r = await shareText(p.street, lines.join('\n'));
    if (r === 'copied') {
      setMsg('Copied');
      window.setTimeout(() => setMsg(''), 1800);
    }
  };
  return (
    <button className="btn-ghost" onClick={share}>
      {msg || 'Share'}
    </button>
  );
}

const LISTING_LABEL: Record<FinderProperty['listing']['status'], string> = {
  active: 'Listed for sale',
  'previously-listed': 'Previously listed',
  'sold-after-listing': 'Sold after listing',
  'none-found': 'Potentially off-market',
};

function ScorePill({ score, size = 54 }: { score: number; size?: number }) {
  const r = (size - 8) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="score" style={{ width: size, height: size }} aria-label={`Score ${score} of 100`}>
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={r} className="score-track" />
        <circle cx={size / 2} cy={size / 2} r={r} className="score-val" strokeDasharray={c} strokeDashoffset={c * (1 - score / 100)} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <strong>{score}</strong>
    </div>
  );
}

// ---------------- Search form ----------------

type Mode = 'city' | 'zip' | 'radius';

interface FormState {
  mode: Mode;
  city: string;
  state: string;
  zip: string;
  address: string;
  radius: string;
  sf: boolean;
  mf: boolean;
  apt: boolean;
  minUnits: string;
  maxUnits: string;
  minYearsSinceSale: string;
  yearBuiltMin: string;
  yearBuiltMax: string;
  absenteeOnly: boolean;
  outOfStateOnly: boolean;
  ownerType: 'any' | 'Individual' | 'Organization';
  minLastPrice: string;
  maxLastPrice: string;
  previouslyListedOnly: boolean;
  includeListed: boolean;
  pages: number;
}

const FORM_KEY = 'dealwise.finder.form.v1';
const EMPTY_FORM: FormState = {
  mode: 'zip',
  city: '',
  state: '',
  zip: '',
  address: '',
  radius: '1',
  sf: true,
  mf: true,
  apt: true,
  minUnits: '',
  maxUnits: '',
  minYearsSinceSale: '',
  yearBuiltMin: '',
  yearBuiltMax: '',
  absenteeOnly: false,
  outOfStateOnly: false,
  ownerType: 'any',
  minLastPrice: '',
  maxLastPrice: '',
  previouslyListedOnly: false,
  includeListed: false,
  pages: 1,
};

const digits = (v: string, max = 9) => v.replace(/[^\d]/g, '').slice(0, max);

function SearchForm({ cfg, busy, onSearch }: { cfg: FinderConfig | null; busy: boolean; onSearch: (f: FormState) => void }) {
  const [f, setF] = useState<FormState>(() => ({ ...EMPTY_FORM, ...loadJson<Partial<FormState>>(FORM_KEY, {}) }));
  useEffect(() => saveJson(FORM_KEY, f), [f]);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((s) => ({ ...s, [k]: v }));
  const maxPages = cfg?.maxPages ?? 4;
  const filterCount = [f.minUnits, f.maxUnits, f.minYearsSinceSale, f.yearBuiltMin, f.yearBuiltMax, f.minLastPrice, f.maxLastPrice].filter(Boolean).length + [f.absenteeOnly, f.outOfStateOnly, f.previouslyListedOnly, f.includeListed, f.ownerType !== 'any'].filter(Boolean).length;

  const numInput = (k: keyof FormState, placeholder: string, max = 9, money = false) => (
    <input
      className="input input-plain"
      inputMode="numeric"
      placeholder={placeholder}
      value={money && f[k] ? Number(f[k]).toLocaleString('en-US') : (f[k] as string)}
      onChange={(e) => set(k, digits(e.target.value, max) as any)}
    />
  );

  return (
    <form
      className="card form"
      onSubmit={(e) => {
        e.preventDefault();
        onSearch(f);
      }}
      noValidate
    >
      <label>Search by</label>
      <div className="seg seg-full" role="tablist">
        {(['zip', 'city', 'radius'] as Mode[]).map((m) => (
          <button type="button" key={m} className={f.mode === m ? 'on' : ''} onClick={() => set('mode', m)}>
            {m === 'zip' ? 'ZIP code' : m === 'city' ? 'City' : 'Radius'}
          </button>
        ))}
      </div>
      {f.mode === 'zip' && (
        <div className="field">
          <span className="field-icon"><IconPin /></span>
          <input className="input" inputMode="numeric" placeholder="63118" aria-label="ZIP code" value={f.zip} onChange={(e) => set('zip', digits(e.target.value, 5))} />
        </div>
      )}
      {f.mode === 'city' && (
        <div className="grid-city">
          <div className="field">
            <span className="field-icon"><IconPin /></span>
            <input className="input" placeholder="Saint Louis" aria-label="City" value={f.city} onChange={(e) => set('city', e.target.value.slice(0, 60))} />
          </div>
          <input className="input input-plain" placeholder="MO" aria-label="State" value={f.state} onChange={(e) => set('state', e.target.value.replace(/[^a-z]/gi, '').slice(0, 2).toUpperCase())} />
        </div>
      )}
      {f.mode === 'radius' && (
        <div className="grid-city">
          <div className="field">
            <span className="field-icon"><IconPin /></span>
            <input className="input" placeholder="Center address" aria-label="Center address" value={f.address} onChange={(e) => set('address', e.target.value.slice(0, 200))} />
          </div>
          <select className="input input-plain" aria-label="Radius" value={f.radius} onChange={(e) => set('radius', e.target.value)}>
            {['0.5', '1', '2', '3', '5', '10'].map((r) => (
              <option key={r} value={r}>{r} mi</option>
            ))}
          </select>
        </div>
      )}

      <label>Property type</label>
      <div className="checks-row">
        <label className="chk"><input type="checkbox" checked={f.sf} onChange={(e) => set('sf', e.target.checked)} /> Single family</label>
        <label className="chk"><input type="checkbox" checked={f.mf} onChange={(e) => set('mf', e.target.checked)} /> Small multifamily (2–4 units)</label>
        <label className="chk"><input type="checkbox" checked={f.apt} onChange={(e) => set('apt', e.target.checked)} /> Multifamily (5–50 units)</label>
      </div>

      <details className="filters" open={filterCount > 0 || undefined}>
        <summary>
          Filters {filterCount > 0 && <span className="count">{filterCount}</span>}
        </summary>
        <div className="filter-grid">
          <div>
            <span className="flabel">Units</span>
            <div className="range">{numInput('minUnits', 'Min', 4)}<span>to</span>{numInput('maxUnits', 'Max', 4)}</div>
          </div>
          <div>
            <span className="flabel">Years since last sale</span>
            <select className="input input-plain" value={f.minYearsSinceSale} onChange={(e) => set('minYearsSinceSale', e.target.value)}>
              <option value="">Any</option>
              {[5, 10, 15, 20, 25].map((y) => (
                <option key={y} value={y}>{y}+ years</option>
              ))}
            </select>
          </div>
          <div>
            <span className="flabel">Year built</span>
            <div className="range">{numInput('yearBuiltMin', 'From', 4)}<span>to</span>{numInput('yearBuiltMax', 'To', 4)}</div>
          </div>
          <div>
            <span className="flabel">Last purchase price</span>
            <div className="range">{numInput('minLastPrice', 'Min', 9, true)}<span>to</span>{numInput('maxLastPrice', 'Max', 9, true)}</div>
          </div>
          <div>
            <span className="flabel">Owner type</span>
            <select className="input input-plain" value={f.ownerType} onChange={(e) => set('ownerType', e.target.value as FormState['ownerType'])}>
              <option value="any">Any</option>
              <option value="Individual">Individual</option>
              <option value="Organization">Organization (LLC, trust…)</option>
            </select>
          </div>
        </div>
        <div className="checks-col">
          <label className="chk"><input type="checkbox" checked={f.absenteeOnly} onChange={(e) => set('absenteeOnly', e.target.checked)} /> Absentee owner only</label>
          <label className="chk"><input type="checkbox" checked={f.outOfStateOnly} onChange={(e) => set('outOfStateOnly', e.target.checked)} /> Out-of-state owner only</label>
          <label className="chk"><input type="checkbox" checked={f.previouslyListedOnly} onChange={(e) => set('previouslyListedOnly', e.target.checked)} /> Previously listed, no longer active</label>
          <label className="chk"><input type="checkbox" checked={f.includeListed} onChange={(e) => set('includeListed', e.target.checked)} /> Include properties listed for sale now</label>
        </div>
      </details>

      <div className="depth">
        <div>
          <span className="flabel">Records to scan</span>
          <div className="seg">
            {Array.from({ length: maxPages }, (_, i) => i + 1).map((n) => (
              <button type="button" key={n} className={f.pages === n ? 'on' : ''} onClick={() => set('pages', n)}>
                {(n * 500).toLocaleString('en-US')}
              </button>
            ))}
          </div>
        </div>
      </div>

      <button className={`btn ${busy ? 'busy' : ''}`} type="submit" disabled={busy}>
        {busy ? (
          <>
            <span className="spinner" aria-hidden /> Searching property records…
          </>
        ) : (
          <>
            Find properties <IconArrow />
          </>
        )}
      </button>
    </form>
  );
}

function toCriteria(f: FormState) {
  const n = (s: string) => (s ? Number(s) : null);
  const location = f.mode === 'zip' ? { mode: 'zip', zip: f.zip } : f.mode === 'city' ? { mode: 'city', city: f.city, state: f.state } : { mode: 'radius', address: f.address, radius: Number(f.radius) };
  return {
    location,
    propertyTypes: [f.sf && 'Single Family', f.mf && 'Multi-Family', f.apt && 'Apartment'].filter(Boolean),
    minUnits: n(f.minUnits),
    maxUnits: n(f.maxUnits),
    minYearsSinceSale: n(f.minYearsSinceSale),
    yearBuiltMin: n(f.yearBuiltMin),
    yearBuiltMax: n(f.yearBuiltMax),
    absenteeOnly: f.absenteeOnly,
    outOfStateOnly: f.outOfStateOnly,
    ownerType: f.ownerType,
    minLastPrice: n(f.minLastPrice),
    maxLastPrice: n(f.maxLastPrice),
    previouslyListedOnly: f.previouslyListedOnly,
    includeListed: f.includeListed,
    pages: f.pages,
  };
}

// ---------------- Results ----------------

type SortKey = 'score' | 'years' | 'units' | 'yearBuilt' | 'lastPrice' | 'completeness';
const SORTS: { key: SortKey; label: string }[] = [
  { key: 'score', label: 'Score' },
  { key: 'years', label: 'Years since sale' },
  { key: 'units', label: 'Units' },
  { key: 'yearBuilt', label: 'Oldest first' },
  { key: 'lastPrice', label: 'Last sale price' },
  { key: 'completeness', label: 'Most data' },
];
const sortVal = (p: FinderProperty, k: SortKey): number | null =>
  k === 'score' ? p.opportunity.score
  : k === 'years' ? p.yearsSinceSale
  : k === 'units' ? p.units
  : k === 'yearBuilt' ? (p.yearBuilt === null ? null : -p.yearBuilt)
  : k === 'lastPrice' ? p.lastSalePrice
  : p.opportunity.completeness.known / p.opportunity.completeness.total;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="pf">
      <span>{label}</span>
      <strong>{children}</strong>
    </div>
  );
}

function PropertyCard({ p, saved, onSave, onOffer }: { p: FinderProperty; saved: boolean; onSave: () => void; onOffer: () => void }) {
  const [open, setOpen] = useState(false);
  const o = p.opportunity;
  return (
    <article className="card prop">
      <div className="prop-head">
        <div className="prop-title">
          <span className={`status status-${p.listing.status}`}>{LISTING_LABEL[p.listing.status]}</span>
          <h3>{p.street}</h3>
          <p className="muted">{titleCase(p.city)}, {p.state} {p.zip}</p>
        </div>
        <ScorePill score={o.score} />
      </div>
      <div className="prop-facts">
        <Field label="Type">{typeLabel(p)}</Field>
        <Field label="Units">{p.units ?? 'Unknown'}</Field>
        <Field label="Built">{p.yearBuilt ?? '—'}</Field>
        <Field label="Sq ft">{num(p.sqft)}</Field>
        <Field label="Last sale">{date(p.lastSaleDate)}</Field>
        <Field label="Sale price">{money(p.lastSalePrice)}</Field>
        <Field label="Years owned">{p.yearsSinceSale ?? '—'}</Field>
        <Field label={`Taxes${p.tax ? ` (${p.tax.year})` : ''}`}>{p.tax ? money(p.tax.total) : '—'}</Field>
      </div>
      <div className="owner">
        <div>
          <span className="flabel">Owner</span>
          <strong>{p.owner.names.length ? p.owner.names.join(' & ') : 'Not in the record'}</strong>
          {p.owner.type && <span className="kind kind-arms">{p.owner.type}</span>}
        </div>
        <div className="muted small">
          {p.owner.mailing?.address ? <>Mailing: {p.owner.mailing.address}</> : 'No mailing address on record'}
        </div>
      </div>
      <ul className="reasons">
        {o.reasons.map((r) => (
          <li key={r.key} className={r.met === true ? 'met' : r.met === false ? 'not' : 'unk'} title={r.detail}>
            {r.met === true ? '✓' : r.met === false ? '–' : '?'} {r.label}
            {r.met === true && <em>+{r.points}</em>}
          </li>
        ))}
      </ul>
      <p className="fine completeness">
        Data completeness: {o.completeness.known} of {o.completeness.total} indicators known.
        {o.completeness.known < o.completeness.total && ' Unknown indicators score 0.'}
      </p>
      <div className="prop-actions">
        <button className="btn btn-sm" onClick={onOffer}>Analyze deal <IconArrow /></button>
        <button className="btn-ghost" onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? 'Hide details' : 'Property details'}</button>
        <button className={`btn-ghost ${saved ? 'saved' : ''}`} onClick={onSave} disabled={saved}>{saved ? 'Saved ✓' : 'Save deal'}</button>
        <StreetViewLink p={p} />
      </div>
      {open && <PropertyDetails p={p} />}
    </article>
  );
}

function PropertyDetails({ p }: { p: FinderProperty }) {
  const l = p.listing;
  return (
    <div className="details">
      <h4>Why it scored {p.opportunity.score}</h4>
      <ul className="assumptions">
        {p.opportunity.reasons.map((r) => (
          <li key={r.key}>
            <div className="a-top">
              <span>{r.label}</span>
              <span className="a-val">{r.met === null ? 'Unknown' : r.met ? `+${r.points} of ${r.max}` : `0 of ${r.max}`}</span>
            </div>
            <div className="a-note">{r.detail}</div>
          </li>
        ))}
      </ul>
      <p className="fine">These are prospecting indicators drawn from public records, not signs that the owner wants to sell.</p>

      <h4>Owner</h4>
      <dl className="kv">
        <div><dt>Name on record</dt><dd>{p.owner.names.join(' & ') || '—'}</dd></div>
        <div><dt>Owner type</dt><dd>{p.owner.type ?? '—'}</dd></div>
        <div><dt>Mailing address</dt><dd>{p.owner.mailing?.address ?? '—'}</dd></div>
        <div><dt>Owner-occupied</dt><dd>{yesNo(p.owner.occupied)}</dd></div>
        <div><dt>Absentee</dt><dd>{yesNo(p.absentee)}{p.absenteeBasis === 'mailing-address' ? ' (from mailing address)' : ''}</dd></div>
        <div><dt>Out of state</dt><dd>{yesNo(p.outOfState)}</dd></div>
      </dl>
      <p className="fine">Public records include a mailing address, not phone numbers or emails. Use the mailing address, or your own skip-tracing, to reach the owner.</p>

      <h4>Listing status</h4>
      <dl className="kv">
        <div><dt>Status</dt><dd>{LISTING_LABEL[l.status]}</dd></div>
        {l.price !== null && <div><dt>List price</dt><dd>{money(l.price)}</dd></div>}
        {l.listedDate && <div><dt>Listed</dt><dd>{date(l.listedDate)}</dd></div>}
        {l.removedDate && <div><dt>Removed</dt><dd>{date(l.removedDate)}</dd></div>}
        {l.daysOnMarket !== null && <div><dt>Days on market</dt><dd>{l.daysOnMarket}</dd></div>}
      </dl>
      {l.status === 'none-found' && <p className="fine">No sale listing was found for this address. That doesn’t mean the owner will sell.</p>}

      <h4>Property</h4>
      <dl className="kv">
        <div><dt>County</dt><dd>{p.county ?? '—'}</dd></div>
        <div><dt>Beds / baths (whole building)</dt><dd>{p.beds ?? '—'} / {p.baths ?? '—'}</dd></div>
        <div><dt>Lot size</dt><dd>{p.lotSize ? `${num(p.lotSize)} sq ft` : '—'}</dd></div>
        <div><dt>Zoning</dt><dd>{p.zoning ?? '—'}</dd></div>
        <div><dt>Parcel</dt><dd>{p.assessorId ?? '—'}</dd></div>
        {p.assessment && <div><dt>Assessed value ({p.assessment.year})</dt><dd>{money(p.assessment.value)}</dd></div>}
      </dl>

      {p.saleHistory.length > 0 && (
        <>
          <h4>Sale history</h4>
          <table className="tbl">
            <tbody>
              {p.saleHistory.map((s) => (
                <tr key={s.date}><td>{date(s.date)}</td><td>{money(s.price)}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {p.taxHistory.length > 0 && (
        <>
          <h4>Tax history</h4>
          <table className="tbl">
            <tbody>
              {p.taxHistory.map((t) => (
                <tr key={t.year}><td>{t.year}</td><td>{money(t.total)}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

function MetaBar({ meta }: { meta: SearchMeta }) {
  return (
    <section className={`card meta ${meta.partial ? 'meta-partial' : ''}`}>
      <div className="meta-nums">
        <div><strong>{meta.matched.toLocaleString('en-US')}</strong><span>matches</span></div>
        <div><strong>{meta.buildings.toLocaleString('en-US')}</strong><span>properties scanned</span></div>
        <div><strong>{meta.totalAvailable === null ? '—' : meta.totalAvailable.toLocaleString('en-US')}</strong><span>records in area</span></div>
        <div><strong>{meta.requests.made}</strong><span>new requests{meta.requests.fromCache ? ` · ${meta.requests.fromCache} cached` : ''}</span></div>
      </div>
      {meta.notes.length > 0 && (
        <ul className="meta-notes">
          {meta.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      {meta.dataAsOf && <p className="fine">Data as of {new Date(meta.dataAsOf).toLocaleDateString('en-US')}.</p>}
    </section>
  );
}

// ---------------- Offer (underwriting) ----------------

interface UnderwriteResponse {
  property: FinderProperty;
  underwriting: Underwriting;
  rent: RentEstimate | null;
  value: ValueEstimate | null;
  notes: string[];
  budget: { global: number; user: number };
}

interface OfferInputs {
  units: string;
  rentPerUnit: string;
  rehab: string;
  downPct: string;
  rate: string;
  capRate: string;
}

function OfferPanel({ p, onClose, onSave, onAnalyze }: { p: FinderProperty; onClose: () => void; onSave: (mao: number | null) => void; onAnalyze: (x: Omit<AnalyzePrefill, 'key'>) => void }) {
  const [inp, setInp] = useState<OfferInputs>({ units: p.units ? String(p.units) : p.propertyType === 'Single Family' ? '1' : '', rentPerUnit: '', rehab: '', downPct: '', rate: '', capRate: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<UnderwriteResponse | null>(null);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', k);
      document.body.style.overflow = '';
    };
  }, []);

  const run = async () => {
    setErr(null);
    setBusy(true);
    const n = (s: string) => (s ? Number(s.replace(/,/g, '')) : undefined);
    const pctIn = (s: string) => (s ? Number(s) / 100 : undefined);
    try {
      const d = await api<UnderwriteResponse>('/api/finder/underwrite', {
        id: p.id,
        property: p,
        assumptions: {
          units: n(inp.units),
          rentPerUnit: n(inp.rentPerUnit),
          rehab: n(inp.rehab),
          downPct: pctIn(inp.downPct),
          rate: pctIn(inp.rate),
          capRate: pctIn(inp.capRate),
        },
      });
      setRes(d);
    } catch (e: any) {
      setErr(e?.message ?? 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const u = res?.underwriting;
  const a = u?.assumptions;
  const at = u?.atOffer;
  const set = (k: keyof OfferInputs, v: string) => setInp((s) => ({ ...s, [k]: v }));
  const moneyIn = (k: keyof OfferInputs, label: string, placeholder: string) => (
    <div>
      <span className="flabel">{label}</span>
      <input className="input input-plain" inputMode="numeric" placeholder={placeholder} value={inp[k] ? Number(inp[k]).toLocaleString('en-US') : ''} onChange={(e) => set(k, digits(e.target.value))} />
    </div>
  );
  const pctField = (k: keyof OfferInputs, label: string, placeholder: string) => (
    <div>
      <span className="flabel">{label}</span>
      <input className="input input-plain" inputMode="decimal" placeholder={placeholder} value={inp[k]} onChange={(e) => set(k, e.target.value.replace(/[^\d.]/g, '').slice(0, 5))} />
    </div>
  );

  return (
    <div className="drawer-bg" onClick={onClose}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Off-market offer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <div className="eyebrow eyebrow-sm">Off-market offer</div>
            <h2>{p.street}</h2>
            <p className="muted">{titleCase(p.city)}, {p.state} {p.zip} · {typeLabel(p)}</p>
            <div className="sv-links">
              <a className="sv-link" href={zillowUrl(p)} target="_blank" rel="noopener noreferrer">See pictures ↗</a>
              <a className="sv-link" href={streetViewUrl(p)} target="_blank" rel="noopener noreferrer">View on Street View ↗</a>
            </div>
          </div>
          <button className="x" onClick={onClose} aria-label="Close">×</button>
        </div>

        <div className="card form offer-form">
          <div className="filter-grid">
            <div>
              <span className="flabel">Units{!p.units && p.propertyType !== 'Single Family' && <span className="req"> required</span>}</span>
              <input className="input input-plain" inputMode="numeric" placeholder={p.units ? String(p.units) : 'Enter units'} value={inp.units} onChange={(e) => set('units', digits(e.target.value, 4))} />
            </div>
            {moneyIn('rentPerUnit', 'Rent per unit', 'Estimate')}
            {moneyIn('rehab', 'Rehab budget', '0')}
            {pctField('downPct', 'Down payment %', a ? String(a.downPct * 100) : (p.units ? p.units >= 5 : p.propertyType === 'Apartment') ? '20' : '25')}
            {pctField('rate', 'Interest rate %', a ? String(+(a.rate * 100).toFixed(2)) : '7')}
            {pctField('capRate', 'Cap rate %', a ? String(+(a.capRate * 100).toFixed(2)) : '7')}
          </div>
          <button className={`btn ${busy ? 'busy' : ''}`} onClick={run} disabled={busy || !(inp.units || p.units)}>
            {busy ? (<><span className="spinner" aria-hidden /> Pulling value and rent…</>) : (<>{res ? 'Recalculate' : 'Calculate max offer'} <IconArrow /></>)}
          </button>
          {!res && <p className="depth-note">Pulls a value and rent estimate for this one property (up to 2 data requests, free if already pulled).</p>}
          {err && <p className="error" role="alert">{err}</p>}
        </div>

        {u && !u.ok && (
          <section className="card notes">
            <h3>Need a bit more</h3>
            <ul>{u.missing.map((m) => <li key={m}>{m}</li>)}</ul>
          </section>
        )}

        {u && u.ok && (
          <>
            <section className={`card verdict ${u.mao.offer ? 'verdict-meets' : 'verdict-misses'}`}>
              <div className="verdict-top">
                <span className={`badge ${u.mao.offer ? 'badge-meets' : 'badge-misses'}`}>{u.mao.offer ? 'Maximum allowable offer' : 'No offer meets your targets'}</span>
              </div>
              <h2 className="mao">{u.mao.offer ? money(u.mao.offer) : money(u.mao.byValue)}</h2>
              <p className="muted">{u.mao.explanation}</p>
              <div className="value-hero mao-grid">
                <div><span>Stabilized value</span><strong>{money(u.value.stabilized)}</strong><small>{u.value.basis === 'income' ? 'Income approach' : 'RentCast value estimate'}</small></div>
                <div><span>Max all-in ({pct(a!.maxAllInPctOfValue, 0)})</span><strong>{money(u.mao.maxAllIn)}</strong><small>price + closing + rehab</small></div>
                <div><span>Capital required</span><strong>{money(at?.capitalRequired)}</strong><small>down + closing + rehab cash</small></div>
              </div>
            </section>

            {at && (
              <div className="kpis">
                <div className="kpi"><div className="kpi-label">Cash flow</div><div className="kpi-value">{money(at.cashFlowMonthly)}<small>/mo</small></div><div className="kpi-sub">{money(at.cashFlowPerUnitMonthly)}/unit · target {money(a!.targets.minCashFlowPerUnitMonthly)}</div></div>
                <div className="kpi"><div className="kpi-label">Cash-on-cash</div><div className="kpi-value">{pct(at.cashOnCash)}</div><div className="kpi-sub">target {pct(a!.targets.minCashOnCash, 0)}</div></div>
                <div className="kpi"><div className="kpi-label">DSCR</div><div className="kpi-value">{ratio(at.dscr)}</div><div className="kpi-sub">target {ratio(a!.targets.minDscr)}</div></div>
                <div className="kpi"><div className="kpi-label">NOI</div><div className="kpi-value">{money(u.annual?.noi)}</div><div className="kpi-sub">cap rate at offer {pct(at.capRateOnPrice)}</div></div>
              </div>
            )}

            <section className="card">
              <h3>Annual operating statement</h3>
              <table className="tbl">
                <tbody>
                  <tr><td>Gross rent ({u.units} × {money(u.rentPerUnit)}/mo)</td><td>{money(u.annual?.grossRent)}</td></tr>
                  <tr><td>Vacancy</td><td>{money(-(u.annual?.vacancy ?? 0))}</td></tr>
                  <tr className="strong"><td>Effective income</td><td>{money(u.annual?.effectiveIncome)}</td></tr>
                  <tr><td>Taxes</td><td>{money(-(u.annual?.taxes ?? 0))}</td></tr>
                  <tr><td>Insurance</td><td>{money(-(u.annual?.insurance ?? 0))}</td></tr>
                  <tr><td>Management</td><td>{money(-(u.annual?.management ?? 0))}</td></tr>
                  <tr><td>Maintenance</td><td>{money(-(u.annual?.maintenance ?? 0))}</td></tr>
                  <tr><td>Water, sewer, trash</td><td>{money(-(u.annual?.utilities ?? 0))}</td></tr>
                  <tr className="strong"><td>Operating expenses</td><td>{money(-(u.annual?.operatingExpenses ?? 0))}</td></tr>
                  <tr className="strong"><td>NOI</td><td>{money(u.annual?.noi)}</td></tr>
                  {at && <tr><td>Debt service</td><td>{money(-at.annualDebtService)}</td></tr>}
                  {at && <tr className="strong"><td>Cash flow</td><td>{money(at.cashFlowMonthly * 12)}</td></tr>}
                </tbody>
              </table>
            </section>

            {at && (
              <section className="card">
                <h3>At this offer</h3>
                <dl className="kv">
                  <div><dt>Purchase price</dt><dd>{money(at.price)}</dd></div>
                  <div><dt>Closing costs</dt><dd>{money(at.closing)}</dd></div>
                  <div><dt>Rehab</dt><dd>{money(at.rehab)}</dd></div>
                  <div><dt>All-in cost</dt><dd>{money(at.allIn)}</dd></div>
                  <div><dt>Loan</dt><dd>{money(at.loan)}</dd></div>
                  <div><dt>Down payment</dt><dd>{money(at.downPayment)}</dd></div>
                  <div><dt>Monthly payment</dt><dd>{money(at.monthlyPayment)}</dd></div>
                  <div><dt>Capital required</dt><dd>{money(at.capitalRequired)}</dd></div>
                </dl>
              </section>
            )}

            {(u.warnings.length > 0 || res!.notes.length > 0) && (
              <section className="card notes">
                <h3>Heads up</h3>
                <ul>{[...u.warnings, ...res!.notes].map((w) => <li key={w}>{w}</li>)}</ul>
              </section>
            )}

            {res!.value && res!.value.comps.length > 0 && (
              <details className="card section">
                <summary><h3>Value comps</h3></summary>
                <p className="muted small">RentCast value estimate {money(res!.value.value)} (range {money(res!.value.low)}–{money(res!.value.high)}).</p>
                <div className="table-wrap">
                  <table className="tbl comps">
                    <thead><tr><th>Address</th><th>Price</th><th>Beds</th><th>Miles</th></tr></thead>
                    <tbody>
                      {res!.value.comps.map((c) => (
                        <tr key={c.address + c.price}><td>{c.address}{c.propertyType && <span className="miles"> · {c.propertyType}</span>}</td><td>{money(c.price)}</td><td>{c.beds ?? '—'}</td><td>{c.miles ?? '—'}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}

            <details className="card section">
              <summary><h3>Where each number comes from</h3></summary>
              <ul className="assumptions">
                {u.lines.map((l) => (
                  <li key={l.key}>
                    <div className="a-top"><span>{l.label} <Tag source={l.source} /></span><span className="a-val">{l.value}</span></div>
                    <div className="a-note">{l.note}</div>
                  </li>
                ))}
              </ul>
            </details>

            <div className="drawer-actions">
              {at && (
                <button
                  className="btn"
                  onClick={() => onAnalyze({ address: p.address, allIn: Math.round(at.allIn), beds: p.beds && u.units && p.beds >= u.units ? p.beds : null, units: u.units })}
                >
                  Run full analysis at this offer <IconArrow />
                </button>
              )}
              {at && <p className="depth-note">Opens the deal analyzer with this all-in cost ({money(at.allIn)}). The analyzer uses its own financing (a 30-year loan for the full all-in cost), so its results can differ from these.</p>}
              <button className="btn-ghost" onClick={() => onSave(u.mao.offer)}>Save to pipeline{u.mao.offer ? ` with ${money(u.mao.offer)} MAO` : ''}</button>
              <ShareButton p={p} mao={u.mao.offer} />
            </div>
            <p className="disclaimer">Screening estimate for education, not an appraisal or loan approval. Verify rents, taxes, insurance and condition before you offer.</p>
          </>
        )}
      </aside>
    </div>
  );
}

// ---------------- Pipeline ----------------

function Pipeline({ pipe, onOffer }: { pipe: ReturnType<typeof usePipeline>; onOffer: (p: FinderProperty) => void }) {
  const [stage, setStage] = useState<Stage | 'All'>('All');
  const counts = useMemo(() => Object.fromEntries(STAGES.map((s) => [s, pipe.deals.filter((d) => d.stage === s).length])), [pipe.deals]);
  const list = pipe.deals.filter((d) => stage === 'All' || d.stage === stage);
  if (!pipe.deals.length)
    return (
      <section className="card empty">
        <h3>No saved deals yet</h3>
        <p className="muted">Save properties from your search results to track them from first look to close. Your pipeline is saved on this device.</p>
      </section>
    );
  return (
    <>
      <div className="stage-chips">
        <button className={stage === 'All' ? 'on' : ''} onClick={() => setStage('All')}>All <span>{pipe.deals.length}</span></button>
        {STAGES.map((s) => (
          <button key={s} className={stage === s ? 'on' : ''} onClick={() => setStage(s)}>{s} <span>{counts[s]}</span></button>
        ))}
      </div>
      {list.map((d) => (
        <article key={d.id} className="card deal">
          <div className="prop-head">
            <div className="prop-title">
              <h3>{d.property.street}</h3>
              <p className="muted">{titleCase(d.property.city)}, {d.property.state} · {d.property.units ?? '?'} units · score {d.property.opportunity.score}{d.mao ? ` · MAO ${money(d.mao)}` : ''}</p>
            </div>
            <select className="input input-plain stage-select" value={d.stage} onChange={(e) => pipe.update(d.id, { stage: e.target.value as Stage })} aria-label="Stage">
              {STAGES.map((s) => <option key={s}>{s}</option>)}
            </select>
          </div>
          <div className="filter-grid">
            <div>
              <span className="flabel">Proposed offer</span>
              <input className="input input-plain" inputMode="numeric" placeholder="$" value={d.proposedOffer ? Number(d.proposedOffer).toLocaleString('en-US') : ''} onChange={(e) => pipe.update(d.id, { proposedOffer: digits(e.target.value) })} />
            </div>
            <div>
              <span className="flabel">Follow-up</span>
              <input className="input input-plain" type="date" value={d.followUp} onChange={(e) => pipe.update(d.id, { followUp: e.target.value })} />
            </div>
            <div>
              <span className="flabel">Contact name</span>
              <input className="input input-plain" value={d.contact.name} placeholder={d.property.owner.names[0] ?? ''} onChange={(e) => pipe.update(d.id, { contact: { ...d.contact, name: e.target.value.slice(0, 100) } })} />
            </div>
            <div>
              <span className="flabel">Phone</span>
              <input className="input input-plain" type="tel" value={d.contact.phone} onChange={(e) => pipe.update(d.id, { contact: { ...d.contact, phone: e.target.value.slice(0, 40) } })} />
            </div>
            <div>
              <span className="flabel">Email</span>
              <input className="input input-plain" type="email" value={d.contact.email} onChange={(e) => pipe.update(d.id, { contact: { ...d.contact, email: e.target.value.slice(0, 120) } })} />
            </div>
            <div>
              <span className="flabel">Owner mailing address</span>
              <div className="static">{d.property.owner.mailing?.address ?? '—'}</div>
            </div>
          </div>
          <span className="flabel">Notes</span>
          <textarea className="input input-plain notes-input" rows={3} value={d.notes} onChange={(e) => pipe.update(d.id, { notes: e.target.value.slice(0, 5000) })} />
          <div className="prop-actions">
            <button className="btn btn-sm" onClick={() => onOffer(d.property)}>Analyze deal <IconArrow /></button>
            <ShareButton p={d.property} mao={d.mao} offer={d.proposedOffer} />
            <StreetViewLink p={d.property} />
            <button className="btn-ghost danger" onClick={() => confirm('Remove this deal from your pipeline?') && pipe.remove(d.id)}>Remove</button>
            <span className="fine">Updated {new Date(d.updatedAt).toLocaleDateString('en-US')}</span>
          </div>
        </article>
      ))}
    </>
  );
}

// ---------------- Page ----------------

export function FinderPage({ onAnalyze, view, onView }: { onAnalyze: (x: Omit<AnalyzePrefill, 'key'>) => void; view: 'search' | 'pipeline'; onView: (v: 'search' | 'pipeline') => void }) {
  const [cfg, setCfg] = useState<FinderConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [results, setResults] = useState<{ properties: FinderProperty[]; meta: SearchMeta } | null>(null);
  const [sort, setSort] = useState<SortKey>('score');
  const [shown, setShown] = useState(25);
  const [offerFor, setOfferFor] = useState<FinderProperty | null>(null);
  const pipe = usePipeline();

  const refreshCfg = () => api<FinderConfig>('/api/finder/config').then(setCfg).catch(() => {});
  useEffect(() => {
    refreshCfg();
  }, []);

  const search = async (f: FormState) => {
    setErr(null);
    setBusy(true);
    try {
      const d = await api<{ properties: FinderProperty[]; meta: SearchMeta }>('/api/finder/search', toCriteria(f));
      setResults(d);
      setShown(25);
      window.setTimeout(() => document.getElementById('finder-results')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    } catch (e: any) {
      setErr(e?.message ?? 'Something went wrong.');
    } finally {
      setBusy(false);
      refreshCfg();
    }
  };

  const sorted = useMemo(() => {
    if (!results) return [];
    return [...results.properties].sort((a, b) => {
      const x = sortVal(a, sort);
      const y = sortVal(b, sort);
      if (x === null && y === null) return b.opportunity.score - a.opportunity.score;
      if (x === null) return 1;
      if (y === null) return -1;
      return y - x || b.opportunity.score - a.opportunity.score;
    });
  }, [results, sort]);

  return (
    <main>
      <section className="hero hero-tight">
        <div className="eyebrow">
          <span className="pulse" /> Deal finder
        </div>
        <h1>
          Find deals <span className="hl">before they hit the market.</span>
        </h1>
        <p>Search property records for single-family homes and multifamily buildings, ranked by prospecting indicators. Analyze any one down to a maximum offer.</p>
      </section>

      <div className="seg seg-full subtabs">
        <button className={view === 'search' ? 'on' : ''} onClick={() => onView('search')}>Search</button>
        <button className={view === 'pipeline' ? 'on' : ''} onClick={() => onView('pipeline')}>Pipeline {pipe.deals.length > 0 && <span className="count">{pipe.deals.length}</span>}</button>
      </div>

      {view === 'search' && (
        <>
          {cfg && !cfg.enabled ? (
            <section className="card notes"><p className="muted">The deal finder isn’t set up on this server yet.</p></section>
          ) : (
            <SearchForm cfg={cfg} busy={busy} onSearch={search} />
          )}
          {err && <p className="error card" role="alert">{err}</p>}

          {results && (
            <div className="results" id="finder-results">
              <MetaBar meta={results.meta} />
              {results.properties.length > 0 && (
                <div className="sortbar">
                  <span className="muted small">Sort by</span>
                  <select className="input input-plain" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Sort by">
                    {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                  </select>
                </div>
              )}
              {results.properties.length === 0 && (
                <section className="card empty">
                  <h3>No matches</h3>
                  <p className="muted">Loosen a filter, or scan more records. Changing filters on the same area doesn’t use new requests.</p>
                </section>
              )}
              {sorted.slice(0, shown).map((p) => (
                <PropertyCard key={p.id} p={p} saved={pipe.has(p.id)} onSave={() => pipe.save(p)} onOffer={() => setOfferFor(p)} />
              ))}
              {shown < sorted.length && (
                <button className="btn-ghost more" onClick={() => setShown((n) => n + 25)}>
                  Show more ({sorted.length - shown} left)
                </button>
              )}
              <p className="disclaimer">Scores rank prospecting indicators from public records. They don’t mean an owner wants to sell. Records can be incomplete or out of date.</p>
            </div>
          )}
        </>
      )}

      {view === 'pipeline' && <Pipeline pipe={pipe} onOffer={setOfferFor} />}

      {offerFor && (
        <OfferPanel
          p={offerFor}
          onClose={() => setOfferFor(null)}
          onSave={(mao) => pipe.save(offerFor, mao)}
          onAnalyze={(x) => {
            setOfferFor(null);
            onAnalyze(x);
          }}
        />
      )}
    </main>
  );
}
