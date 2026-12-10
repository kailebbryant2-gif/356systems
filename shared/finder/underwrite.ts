import { analyzeDeal } from '../engine/engine';
import { DEFAULTS, MARKET, TARGETS } from '../engine/defaults';
import { solve, withPrice, type PriceLinks } from '../engine/solver';
import type { DealInputs, Source, Targets } from '../engine/types';
import type { FinderProperty } from './property';
import type { RentEstimate, ValueEstimate } from '../sources/rentcast';

/**
 * Off-market underwriting: there is no asking price, so we work backwards to the most you could
 * pay (maximum allowable offer, MAO) under your investment criteria, using the same engine and
 * solver as the deal analyzer.
 *
 *   MAO = the lower of
 *     (a) the highest price that still meets every target (DSCR, cash flow per unit, cash-on-cash), and
 *     (b) the price that keeps all-in cost (price + closing + rehab) at or under 75% of stabilized value.
 *
 * Stabilized value: 5+ units → income approach (NOI ÷ cap rate). 2–4 units → RentCast's value
 * estimate for the building when available, otherwise the income approach.
 */

export interface UnderwriteAssumptions {
  units: number | null; // from the record, or entered by the user
  rentPerUnit: number | null; // user override; null = use the estimate
  rehab: number;
  closingPct: number;
  downPct: number;
  rate: number;
  amortYears: number;
  capRate: number;
  managementPct: number;
  vacancyPct: number;
  maintenancePct: number;
  maxAllInPctOfValue: number;
  targets: { minDscr: number; minCashFlowPerUnitMonthly: number; minCashOnCash: number };
}

export function defaultAssumptions(p: Pick<FinderProperty, 'units' | 'propertyType'>): UnderwriteAssumptions {
  const single = p.units === 1 || (!p.units && p.propertyType === 'Single Family');
  // By unit count when known (RentCast types some 2–4 unit buildings as "Apartment").
  const commercial = p.units ? p.units >= MARKET.commercialMinUnits : p.propertyType === 'Apartment';
  return {
    // A single-family record often has no unit count; it is one unit by definition.
    units: p.units ?? (single ? 1 : null),
    rentPerUnit: null,
    rehab: 0,
    closingPct: DEFAULTS.closingCostPct.value,
    downPct: commercial ? MARKET.commercialLoan.down : single ? DEFAULTS.downPaymentSingleFamily.value : MARKET.smallLoan.down,
    rate: DEFAULTS.interestRate.value,
    amortYears: commercial ? 25 : 30,
    capRate: DEFAULTS.incomeCapRate.value,
    managementPct: commercial ? MARKET.managementCommercial.value : DEFAULTS.managementPct.value,
    vacancyPct: DEFAULTS.vacancyPct.value,
    maintenancePct: DEFAULTS.maintenancePct.value,
    maxAllInPctOfValue: TARGETS.maxPurchasePlusRehabToArv,
    targets: { minDscr: TARGETS.minDscr, minCashFlowPerUnitMonthly: TARGETS.minCashFlowPerUnitMonthly, minCashOnCash: TARGETS.minCashOnCash },
  };
}

/** Merge user-entered assumptions over the defaults, keeping only sane numbers. */
export function mergeAssumptions(base: UnderwriteAssumptions, input: any): { a: UnderwriteAssumptions; userKeys: Set<string> } {
  const a = structuredClone(base);
  const userKeys = new Set<string>();
  const set = (k: keyof UnderwriteAssumptions, min: number, max: number, int = false) => {
    const v = input?.[k];
    if (v === null || v === undefined || v === '') return;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) return;
    (a as any)[k] = int ? Math.round(n) : n;
    userKeys.add(k);
  };
  set('units', 1, 2000, true);
  set('rentPerUnit', 100, 50000);
  set('rehab', 0, 100_000_000);
  set('closingPct', 0, 0.15);
  set('downPct', 0, 1);
  set('rate', 0.01, 0.2);
  set('amortYears', 5, 40, true);
  set('capRate', 0.02, 0.2);
  set('managementPct', 0, 0.2);
  set('vacancyPct', 0, 0.5);
  set('maintenancePct', 0, 0.5);
  set('maxAllInPctOfValue', 0.3, 1);
  const t = input?.targets ?? {};
  for (const [k, lo, hi] of [['minDscr', 0.5, 3], ['minCashFlowPerUnitMonthly', 0, 5000], ['minCashOnCash', -1, 1]] as const) {
    const n = Number(t[k]);
    if (t[k] !== undefined && t[k] !== '' && Number.isFinite(n) && n >= lo && n <= hi) {
      a.targets[k] = n;
      userKeys.add(`targets.${k}`);
    }
  }
  return { a, userKeys };
}

export interface Line {
  key: string;
  label: string;
  value: string;
  source: Source;
  note: string;
}

export interface Underwriting {
  ok: boolean;
  /** Why the numbers can't be computed (e.g. no unit count, no rent). */
  missing: string[];
  units: number | null;
  rentPerUnit: number | null;
  annual: {
    grossRent: number;
    vacancy: number;
    effectiveIncome: number;
    taxes: number;
    insurance: number;
    management: number;
    maintenance: number;
    utilities: number;
    operatingExpenses: number;
    noi: number;
  } | null;
  value: {
    income: number | null;
    avm: { value: number; low: number; high: number } | null;
    stabilized: number | null;
    basis: 'income' | 'avm' | null;
  };
  mao: {
    offer: number | null;
    maxAllIn: number | null;
    byTargets: number | null;
    byValue: number | null;
    binding: 'targets' | 'value' | null;
    explanation: string;
  };
  /** The deal at the MAO (or, if no price meets the targets, at the value-based price, flagged). */
  atOffer: {
    price: number;
    closing: number;
    rehab: number;
    allIn: number;
    loan: number;
    downPayment: number;
    capitalRequired: number;
    monthlyPayment: number;
    annualDebtService: number;
    cashFlowMonthly: number;
    cashFlowPerUnitMonthly: number;
    cashOnCash: number;
    dscr: number;
    capRateOnPrice: number;
    meetsTargets: boolean;
  } | null;
  lines: Line[];
  assumptions: UnderwriteAssumptions;
  warnings: string[];
}

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const pct = (n: number, d = 1) => `${(n * 100).toFixed(d)}%`;

export function underwrite(args: {
  property: FinderProperty;
  assumptions: UnderwriteAssumptions;
  userKeys?: Set<string>;
  rent: RentEstimate | null;
  value: ValueEstimate | null;
  /** Effective local tax rate on value, used only when the record has no tax bill. */
  taxRateFallback: { rate: number; note: string } | null;
}): Underwriting {
  const { property: p, assumptions: a, rent, value } = args;
  const uk = args.userKeys ?? new Set<string>();
  const src = (k: string, otherwise: Source): Source => (uk.has(k) ? 'user' : otherwise);
  const lines: Line[] = [];
  const warnings: string[] = [];
  const missing: string[] = [];
  const add = (key: string, label: string, v: string, source: Source, note: string) => lines.push({ key, label, value: v, source, note });

  // ---- Units and rent: never invented ----
  const units = a.units;
  if (!units) missing.push('Unit count: the property record doesn’t have it. Enter the number of units.');
  else
    add(
      'units',
      'Units',
      String(units),
      uk.has('units') ? 'user' : p.units ? 'verified' : 'default',
      uk.has('units') ? 'Entered by you.' : p.units ? 'Property record (RentCast public record data).' : 'Single-family home: one unit.',
    );

  const rentPerUnit = a.rentPerUnit ?? rent?.rent ?? null;
  if (!rentPerUnit) missing.push('Rent: no rent estimate is available. Enter a rent per unit.');
  else
    add(
      'rent',
      'Rent per unit',
      `${money(rentPerUnit)}/mo`,
      a.rentPerUnit ? 'user' : 'estimate',
      a.rentPerUnit
        ? 'Entered by you.'
        : `RentCast rent estimate from ${rent!.comps.length} nearby rentals (range ${money(rent!.low)}–${money(rent!.high)})${rent!.beds ? ` for a ${rent!.beds}-bed unit` : ''}.`,
    );

  const commercial = (units ?? 0) >= MARKET.commercialMinUnits;
  const avm = value ? { value: value.value, low: value.low, high: value.high } : null;

  if (!units || !rentPerUnit) {
    return {
      ok: false,
      missing,
      units,
      rentPerUnit,
      annual: null,
      value: { income: null, avm, stabilized: avm?.value ?? null, basis: avm ? 'avm' : null },
      mao: { offer: null, maxAllIn: null, byTargets: null, byValue: null, binding: null, explanation: 'Needs a unit count and a rent to calculate.' },
      atOffer: null,
      lines,
      assumptions: a,
      warnings,
    };
  }

  // ---- Taxes: the record's bill when available (fixed), else a rate on price ----
  const taxBill = p.tax?.total ?? null;
  const taxRate = taxBill ? null : (commercial ? MARKET.taxRateCommercial.value : (args.taxRateFallback?.rate ?? 0.012));
  if (taxBill) {
    add('taxes', 'Property taxes', `${money(taxBill)}/yr`, 'verified', `${p.tax!.year} tax bill from the public record. A sale can trigger reassessment; check the local rules.`);
  } else {
    add('taxes', 'Property taxes', `${pct(taxRate!, 2)} of price`, 'estimate', commercial ? MARKET.taxRateCommercial.note : (args.taxRateFallback?.note ?? 'No tax bill on record; 1.2% of price assumed.'));
    warnings.push('No tax bill on record, so taxes are an estimate. Look up the actual bill before offering.');
  }

  // Same rule as the deal analyzer: owner pays water/sewer/trash on multifamily; the tenant does on a single-family home.
  const waterMonthly = units > 1 ? (DEFAULTS.waterSewerTrashPer2Units.value / 2) * units : 0;
  add('insurance', 'Insurance', '0.6% of price + rehab', 'default', DEFAULTS.insurancePctOfCoverage.note);
  add('utilities', 'Water, sewer, trash', `${money(waterMonthly)}/mo`, 'default', units > 1 ? '$75 per unit per month, owner-paid. Tenants pay electric and gas.' : 'Paid by the tenant on a single-family home.');
  add('vacancy', 'Vacancy', pct(a.vacancyPct), src('vacancyPct', 'default'), DEFAULTS.vacancyPct.note);
  add('maintenance', 'Maintenance', pct(a.maintenancePct), src('maintenancePct', 'default'), DEFAULTS.maintenancePct.note);
  add('management', 'Management', pct(a.managementPct), src('managementPct', 'default'), commercial ? MARKET.managementCommercial.note : DEFAULTS.managementPct.note);
  add('rehab', 'Rehab budget', money(a.rehab), src('rehab', 'default'), uk.has('rehab') ? 'Entered by you.' : 'None assumed. Enter your rehab estimate after you see the property.');
  add('closing', 'Closing costs', pct(a.closingPct), src('closingPct', 'default'), DEFAULTS.closingCostPct.note);
  add('loan', 'Financing', `${pct(a.downPct, 0)} down · ${pct(a.rate)} · ${a.amortYears} yr`, uk.has('downPct') || uk.has('rate') || uk.has('amortYears') ? 'user' : 'default', commercial ? MARKET.commercialLoan.note : units === 1 ? DEFAULTS.downPaymentSingleFamily.note : MARKET.smallLoan.note);
  add('caprate', 'Cap rate (valuation)', pct(a.capRate), src('capRate', 'default'), DEFAULTS.incomeCapRate.note);

  const unitRows = Array.from({ length: units }, () => ({ beds: rent?.beds ?? 0, baths: 1, sqft: 0, currentRent: rentPerUnit, marketRent: rentPerUnit }));
  const owner = { lawnSnow: 0, waterSewerTrash: waterMonthly, electricGas: 0 };
  const links: PriceLinks = {
    closingCostPct: a.closingPct,
    stabilizedTaxRateOnPrice: taxRate,
    taxBump: 0,
    insurancePctOfCoverage: DEFAULTS.insurancePctOfCoverage.value,
  };
  const inputsAt = (price: number, arv: number): DealInputs =>
    withPrice(
      {
        purchasePrice: price,
        closingCosts: 0,
        downPaymentPct: a.downPct,
        interestRate: a.rate,
        amortYears: a.amortYears,
        rehabCost: a.rehab,
        rehabOutOfPocketPct: commercial ? MARKET.commercialLoan.rehabCashPct : DEFAULTS.rehabOutOfPocketPct.value,
        arv,
        units: unitRows,
        vacancyPct: a.vacancyPct,
        taxesCurrent: taxBill ?? 0,
        taxesStabilized: taxBill ?? 0,
        insurance: 0,
        managementPct: a.managementPct,
        maintenancePct: a.maintenancePct,
        current: owner,
        stabilized: owner,
        buildingValueRatio: DEFAULTS.buildingValueRatio.value,
        marginalTaxRate: DEFAULTS.marginalTaxRate.value,
        appreciationPct: DEFAULTS.appreciationPct.value,
        holdYears: 1,
      },
      price,
      links,
    );

  // NOI depends on price only through taxes-on-price and insurance. For the income value, use the
  // NOI at the value itself (solved by a few fixed-point steps).
  let incomeValue = 0;
  {
    let v = (rentPerUnit * units * 12 * 0.6) / a.capRate;
    for (let i = 0; i < 8; i++) v = analyzeDeal(inputsAt(v, v)).stabilized.noi / a.capRate;
    incomeValue = Math.max(0, Math.round(v / 1000) * 1000);
  }
  const basis: 'income' | 'avm' = commercial || !avm ? 'income' : 'avm';
  const stabilized = basis === 'income' ? incomeValue : avm!.value;
  if (avm && commercial) warnings.push('For 5+ units, value is based on income (NOI ÷ cap rate). RentCast’s value estimate is shown for reference.');
  if (avm && !commercial && Math.abs(avm.value - incomeValue) / Math.max(avm.value, 1) > 0.3) {
    warnings.push(`RentCast’s value estimate (${money(avm.value)}) and the income value (${money(incomeValue)}) differ by more than 30%. Check sales comps before relying on either.`);
  }

  // ---- MAO ----
  const maxAllIn = Math.round(stabilized * a.maxAllInPctOfValue);
  const byValueRaw = (maxAllIn - a.rehab) / (1 + a.closingPct);
  const byValue = byValueRaw > 0 ? Math.floor(byValueRaw / 1000) * 1000 : null;
  const targets: Targets = { ...TARGETS, ...a.targets };
  const sol = solve(inputsAt(Math.max(stabilized, 50000), stabilized), links, targets);
  const byTargets = sol.maxPrice && sol.maxPrice > 0 ? sol.maxPrice : null;
  let offer: number | null = null;
  let binding: 'targets' | 'value' | null = null;
  if (byTargets !== null && byValue !== null) {
    offer = Math.min(byTargets, byValue);
    binding = byTargets <= byValue ? 'targets' : 'value';
  }
  const explanation =
    offer === null
      ? byValue === null
        ? `The rehab budget alone exceeds ${pct(a.maxAllInPctOfValue, 0)} of the stabilized value.`
        : 'No price meets every target at this rent and financing. Numbers below are at the value-based price for reference.'
      : binding === 'targets'
        ? `Limited by your return targets (DSCR ≥ ${a.targets.minDscr.toFixed(2)}, ≥ ${money(a.targets.minCashFlowPerUnitMonthly)}/unit/mo, cash-on-cash ≥ ${pct(a.targets.minCashOnCash, 0)}). The value rule alone would allow ${money(byValue!)}.`
        : `Limited by keeping all-in cost at ${pct(a.maxAllInPctOfValue, 0)} of stabilized value (${money(maxAllIn)}). Your return targets alone would allow ${money(byTargets!)}.`;

  const evalPrice = offer ?? byValue;
  let atOffer: Underwriting['atOffer'] = null;
  let annual: Underwriting['annual'] = null;
  const r0 = analyzeDeal(inputsAt(evalPrice ?? stabilized, stabilized));
  const s0 = r0.stabilized;
  annual = {
    grossRent: s0.grossPotentialIncome,
    vacancy: s0.vacancy,
    effectiveIncome: s0.effectiveIncome,
    taxes: s0.taxes,
    insurance: s0.insurance,
    management: s0.management,
    maintenance: s0.maintenance,
    utilities: s0.waterSewerTrash + s0.electricGas + s0.lawnSnow,
    operatingExpenses: s0.operatingExpenses,
    noi: s0.noi,
  };
  if (evalPrice) {
    const q = r0.acquisition;
    atOffer = {
      price: evalPrice,
      closing: q.closingCosts,
      rehab: a.rehab,
      allIn: q.allInCost,
      loan: q.loanAmount,
      downPayment: q.downPayment,
      capitalRequired: q.cashInvested,
      monthlyPayment: q.monthlyPayment,
      annualDebtService: q.annualDebtService,
      cashFlowMonthly: s0.cashFlow / 12,
      cashFlowPerUnitMonthly: s0.cashFlowPerUnitMonthly,
      cashOnCash: s0.cashOnCash,
      dscr: s0.dscr,
      capRateOnPrice: evalPrice > 0 ? s0.noi / evalPrice : 0,
      meetsTargets: offer !== null,
    };
  }

  return {
    ok: true,
    missing,
    units,
    rentPerUnit,
    annual,
    value: { income: incomeValue, avm, stabilized, basis },
    mao: { offer, maxAllIn, byTargets, byValue, binding, explanation },
    atOffer,
    lines,
    assumptions: a,
    warnings,
  };
}
