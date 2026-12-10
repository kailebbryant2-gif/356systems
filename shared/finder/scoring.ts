/**
 * Off-market opportunity score (0–100). These are prospecting indicators that a property is worth a
 * closer look. They are NOT evidence that the owner wants to sell or is in financial trouble.
 *
 * Weights are configurable without a code change: set FINDER_SCORE_WEIGHTS on the server to JSON,
 * e.g. {"yearsSinceSale":{"points":25,"minYears":12},"absentee":25}. Unknown keys are ignored.
 */

export interface ScoringConfig {
  yearsSinceSale: { points: number; minYears: number };
  absentee: { points: number };
  outOfState: { points: number };
  previouslyListed: { points: number };
  builtBefore: { points: number; year: number };
}

export const DEFAULT_SCORING: ScoringConfig = {
  yearsSinceSale: { points: 30, minYears: 10 },
  absentee: { points: 20 },
  outOfState: { points: 15 },
  previouslyListed: { points: 20 },
  builtBefore: { points: 15, year: 1990 },
};

export function scoringConfig(env: string | undefined = process.env.FINDER_SCORE_WEIGHTS): ScoringConfig {
  if (!env) return DEFAULT_SCORING;
  try {
    const o = JSON.parse(env);
    const merged = structuredClone(DEFAULT_SCORING) as ScoringConfig;
    for (const k of Object.keys(merged) as (keyof ScoringConfig)[]) {
      if (o[k] && typeof o[k] === 'object') Object.assign(merged[k], pickNumbers(o[k]));
      else if (typeof o[k] === 'number') merged[k].points = o[k];
    }
    return merged;
  } catch {
    return DEFAULT_SCORING;
  }
}

const pickNumbers = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)));

/** The facts scoring reads. null = not in the record (unknown), which earns no points. */
export interface ScoreFacts {
  yearsSinceSale: number | null;
  absentee: boolean | null;
  outOfState: boolean | null;
  previouslyListed: boolean | null;
  yearBuilt: number | null;
}

export interface ScoreReason {
  key: keyof ScoringConfig;
  label: string;
  /** true = met, false = known and not met, null = data missing. */
  met: boolean | null;
  points: number;
  max: number;
  detail: string;
}

export interface OpportunityScore {
  score: number; // 0–100
  maxPossible: number; // sum of weights (100 with the defaults)
  reasons: ScoreReason[];
  completeness: { known: number; total: number };
}

export function scoreProperty(f: ScoreFacts, cfg: ScoringConfig = scoringConfig()): OpportunityScore {
  const r: ScoreReason[] = [];
  const add = (key: keyof ScoringConfig, label: string, met: boolean | null, detail: string) =>
    r.push({ key, label, met, points: met ? cfg[key].points : 0, max: cfg[key].points, detail });

  const y = cfg.yearsSinceSale.minYears;
  add(
    'yearsSinceSale',
    `${y}+ years since last recorded sale`,
    f.yearsSinceSale === null ? null : f.yearsSinceSale >= y,
    f.yearsSinceSale === null ? 'No recorded sale date' : `Last recorded sale ${f.yearsSinceSale.toFixed(0)} years ago`,
  );
  add(
    'absentee',
    'Absentee owner',
    f.absentee,
    f.absentee === null ? 'Owner occupancy not recorded' : f.absentee ? 'Owner does not live at the property' : 'Owner lives at the property',
  );
  add(
    'outOfState',
    'Out-of-state owner',
    f.outOfState,
    f.outOfState === null ? 'No owner mailing address' : f.outOfState ? 'Owner mailing address is in another state' : 'Owner mailing address is in the same state',
  );
  add(
    'previouslyListed',
    'Previously listed, no longer active',
    f.previouslyListed,
    f.previouslyListed === null
      ? 'Listing history not checked'
      : f.previouslyListed
        ? 'Had a sale listing that is no longer active, with no sale recorded after it'
        : 'No inactive sale listing found',
  );
  const by = cfg.builtBefore.year;
  add('builtBefore', `Built before ${by}`, f.yearBuilt === null ? null : f.yearBuilt < by, f.yearBuilt === null ? 'Year built not recorded' : `Built in ${f.yearBuilt}`);

  const maxPossible = r.reduce((s, x) => s + x.max, 0);
  const raw = r.reduce((s, x) => s + x.points, 0);
  return {
    score: maxPossible > 0 ? Math.round((raw / maxPossible) * 100) : 0,
    maxPossible,
    reasons: r,
    completeness: { known: r.filter((x) => x.met !== null).length, total: r.length },
  };
}
