/*
 * The v2 engine behind the original engine's API. lib/sim/engine.js (the facade) calls these when the flag is on, so every
 * existing screen and lib/sim/next.js keep working: same function names, same argument and return shapes.
 *
 * A "venture" is the original app's idea object: assumptions keyed price, unitCost, platformFee, ordersPerCustomer, cac, churn,
 * referral, marketSize, capacity, fixedCosts, startupCost; levers { priceMult, marketing, capital }; shocks; paymentLag;
 * elasticity; refMarketing. ventureToModel() turns it into an engine model. Mapping choices (see README, "The flag"):
 *   - the model is a b2b_saas-shaped model whose assumptions carry the venture's own keys (aov = price, hostingCost = unitCost,
 *     commission = platformFee, reachableMarket = marketSize, capacityMonthly = capacity, setupCost = startupCost) plus a direct
 *     `cac` and `referral`; conversion is pinned to 1 because CAC comes from `cac`
 *   - Bass adoption with bass.replenish, so churned customers rejoin the pool as they do in the original engine
 *   - 70% of capital at launch and 30% as a month-0 funding event, so the "funding late" shock can delay it
 *   - shocks: competitor -> priceWar, supply -> supplyCost, funding -> fundingDelay, slump -> slump, festive -> festive, and the
 *     v2-only demand shocks viral, rivalEntry, squeeze, channelLoss (SHOCK_LIST below is what the screens show)
 * Differences that remain (stated, not hidden): survival has no price-driven churn, a competitor shock cuts price instead of
 * raising CAC, the supply shock is +30% not +15%, break-even is three months in a row, and the adopter pool is 30% of the market.
 */
import { monteCarlo as v2MonteCarlo } from './montecarlo.js'
import { runOne } from './run.js'
import { normalizeCustom } from './custom.js'
import { PLACE_TYPES, normalizeLocation, ratio } from './places.js'
import { evidenceScore, pickValues } from '../../../lib/sim/engineV1.js'

const HORIZON = 36
const SOURCE = { test: 'evidence', user: 'your_input', benchmark: 'benchmark', ai: 'ai_guess', sample: 'ai_guess' }
const SHOCK = {
  competitor: 'priceWar', supply: 'supplyCost', funding: 'fundingDelay', slump: 'slump', festive: 'festive',
  viral: 'viral', rivalEntry: 'rivalEntry', squeeze: 'squeeze', channelLoss: 'channelLoss',
}
/**
 * The stress-lab list the screens show when the flag is on (lib/sim/engine.js exports it as SHOCKS). Same shape and ids as the
 * original engine's SHOCKS, but the labels say what THIS engine does: the original's "prices cut 20%", "supply +15%" and
 * "funding 4 months late" are not what v2 runs.
 */
export const SHOCK_LIST = [
  { id: 'competitor', label: 'A competitor cuts prices 15%', detail: 'From month 6: you match their price and 3 more customers in 100 leave each month.', tone: 'down' },
  { id: 'supply', label: 'Supply costs rise 30%', detail: 'From month 4, every unit costs 30% more to make or deliver.', tone: 'down' },
  { id: 'funding', label: 'Funding arrives 6 months late', detail: '30% of the capital lands in month 6 instead of at launch.', tone: 'down' },
  { id: 'channelLoss', label: 'Main sales channel lost for three months', detail: 'Months 5–7: delisted or down-ranked on the main platform. New customers fall 75%, orders halve.', tone: 'down' },
  { id: 'slump', label: 'Demand drops 30% for six months', detail: 'Months 8–13: a slow season, a bad review cycle or a new rule.', tone: 'down' },
  { id: 'rivalEntry', label: 'A new rival takes a fifth of new demand', detail: 'From month 9 to the end: 20% fewer new customers. No price cut, unlike a price war.', tone: 'down' },
  { id: 'squeeze', label: 'Spending squeeze for a year', detail: 'Months 12–23: 20% fewer new customers, and each customer orders 15% less.', tone: 'down' },
  { id: 'viral', label: 'A viral moment doubles new customers', detail: 'Months 6–7: a post, a press mention or an influencer. Existing customers order as before.', tone: 'up' },
  { id: 'festive', label: 'Festive season lifts demand 25%', detail: 'Months 10–11: Diwali, wedding season or year-end budgets.', tone: 'up' },
]
/** venture key -> [engine key, unit] */
const KEYS = {
  price: ['aov', 'INR'], unitCost: ['hostingCost', 'INR'], platformFee: ['commission', 'rate'], ordersPerCustomer: ['ordersPerCustomer', 'x'],
  cac: ['cac', 'INR'], churn: ['churn', 'rate'], referral: ['referral', 'rate'], marketSize: ['reachableMarket', 'customers'],
  fixedCosts: ['fixedCosts', 'INR'], startupCost: ['setupCost', 'INR'], capacity: ['capacityMonthly', 'x'],
}
const pinned = (key, v, unit = 'rate') => ({ key, label: key, unit, low: v, likely: v, high: v, source: 'your_input' })

/**
 * The venture's switched-on shocks as engine shocks: built-in ids through SHOCK, and the founder's own disasters (ids in
 * `shocks` that name an entry of `customShocks`) as normalised custom shocks. Ids that match nothing are dropped.
 */
export function shocksOf(ctx) {
  const customs = new Map((ctx.customShocks ?? []).map((c) => [c.id, c]))
  return (ctx.shocks ?? []).map((s) => SHOCK[s] ?? (customs.has(s) ? normalizeCustom(customs.get(s)) : null)).filter(Boolean)
}

const cache = new WeakMap()
/** A venture-like context ({ ...venture, levers, shocks }) as an engine model. Cached per context object. */
export function ventureToModel(ctx) {
  const hit = cache.get(ctx)
  if (hit) return hit
  const assumptions = [
    ...ctx.assumptions.filter((a) => KEYS[a.key]).map((a) => ({ key: KEYS[a.key][0], label: a.label, unit: KEYS[a.key][1], low: a.low, likely: a.likely, high: a.high, source: SOURCE[a.source] ?? 'ai_guess' })),
    pinned('conversion', 1), pinned('salesCycle', 0, 'x'),
  ]
  const capital = ctx.levers?.capital ?? 0
  const model = {
    id: ctx.id ?? 'legacy', template: 'b2b_saas', name: ctx.name ?? 'Venture', city: ctx.city ?? '', cityTier: 1, currency: 'INR', horizonMonths: HORIZON,
    capital: { founderCash: capital * 0.7, funding: [{ amount: capital * 0.3, month: 0 }] },
    marketing: { monthlySpend: ctx.levers?.marketing ?? 0, costPerVisitor: 1, source: 'your_input', refSpend: ctx.refMarketing || undefined },
    assumptions, capacity: { unitsPerDay: null, source: 'your_input' }, competitors: [],
    shocks: shocksOf(ctx), scenario: 'base', experiments: [], strategies: [],
    bass: { p: 0.03, q: 0.38, replenish: true }, location: normalizeLocation(ctx.location), paymentLag: ctx.paymentLag ?? 0, elasticity: ctx.elasticity ?? 1.5,
  }
  const mult = ctx.levers?.priceMult ?? 1
  const aov = assumptions.find((a) => a.key === 'aov')
  model._policy = mult !== 1 && aov ? { price: aov.likely * mult } : {}
  cache.set(ctx, model)
  return model
}

const drawsFromValues = (v) => Object.fromEntries(Object.entries(KEYS).filter(([k]) => Number.isFinite(v[k])).map(([k, [ek]]) => [ek, v[k]]))
const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)] : null)

/** One path: the original engine's runPath(v, ctx), answered by the new engine. */
export function runPath(v, ctx) {
  const model = ventureToModel(ctx)
  const r = runOne(model, drawsFromValues(v), { policy: model._policy })
  const cap = v.capacity
  const months = Array.from({ length: HORIZON }, (_, i) => ({ m: i + 1, customers: r.active[i], units: r.units[i], demand: r.demand[i], revenue: r.revenue[i], profit: r.profit[i], cash: r.cash[i], bottleneck: r.demand[i] > cap * 1.001 }))
  const firstBottleneck = months.find((x) => x.bottleneck)?.m ?? null
  return {
    months,
    dead: r.negativeAt, // first month cash is below zero, as in the original engine
    breakEven: r.breakEven,
    firstBottleneck,
    lostUnits: months.reduce((s, x) => s + Math.max(0, x.demand - cap), 0),
    endCash: r.cash[HORIZON - 1],
    cash24: r.cash[23],
  }
}

/** Monte Carlo in the original engine's result shape. */
export function monteCarlo(venture, { runs = 2000, seed = 7, levers, shocks } = {}) {
  const model = ventureToModel({ ...venture, levers: levers ?? venture.levers, shocks: shocks ?? venture.shocks })
  const r = v2MonteCarlo(model, { runs, seed, policy: model._policy })
  const dist = r.breakEven.distribution
  const broke = 1 - r.breakEven.neverShare
  let medianBreakEven = null
  if (broke > 0) { let c = 0; for (const d of dist) { c += d.share; if (c >= broke / 2) { medianBreakEven = d.month; break } } }
  return {
    runs,
    months: r.bands.cash.map((b, i) => ({ m: b.m, p10: b.p10, p50: b.p50, p90: b.p90, rev50: r.bands.revenue[i].p50, alive: r.survivalCurve[i] })),
    survival: r.survivalCurve[HORIZON - 1], // through all 36 months, as the screens' wording says ("survives three years")
    survival24: r.survival, // the new engine's own definition: through month 24
    breakEven18: dist.slice(0, 18).reduce((s, d) => s + d.share, 0),
    dead12: 1 - r.survivalCurve[11],
    medianBreakEven,
    medianDeath: median(r.failed.map((f) => f.failedAt)),
    bottleneck: { share: r.bottlenecks.capacity, firstMonth: r.bottlenecks.medianMonth.capacity },
    engine: 'v2',
    ...(r.places ? {
      places: r.places.map((p) => ({ ...p, revenue: p.revenue.map((b) => ({ m: b.m, p10: b.p10, p50: b.p50, p90: b.p90 })) })),
      target: r.target,
    } : {}),
  }
}

/** Best / realistic / worst: every assumption at its good, likely or bad end. */
export function scenarios(venture, { levers, shocks } = {}) {
  const ctx = { ...venture, levers: levers ?? venture.levers, shocks: shocks ?? venture.shocks }
  return ['bad', 'likely', 'good'].map((k) => {
    const p = runPath(pickValues(venture.assumptions, k), ctx)
    return {
      id: k, label: { bad: 'Worst case', likely: 'Realistic', good: 'Best case' }[k],
      dead: p.dead, breakEven: p.breakEven, minCash: Math.min(...p.months.map((x) => x.cash)), endCash: p.endCash,
      rev12: p.months.slice(0, 12).reduce((s, x) => s + x.revenue, 0), customers: p.months[HORIZON - 1].customers, series: p.months, firstBottleneck: p.firstBottleneck,
    }
  })
}

/** "What kills you": each assumption at its bad and good end, the others at likely, measured by cash at month 24. */
export function sensitivity(venture, { levers, shocks } = {}) {
  const ctx = { ...venture, levers: levers ?? venture.levers, shocks: shocks ?? venture.shocks }
  const base = pickValues(venture.assumptions, 'likely')
  const baseCash = runPath(base, ctx).cash24
  const rows = venture.assumptions.filter((a) => a.high > a.low).map((a) => {
    const goodIsHigh = a.better !== 'low'
    const bad = runPath({ ...base, [a.key]: goodIsHigh ? a.low : a.high }, ctx).cash24
    const good = runPath({ ...base, [a.key]: goodIsHigh ? a.high : a.low }, ctx).cash24
    return { key: a.key, label: a.label, bad, good, swing: Math.abs(good - bad) }
  }).sort((a, b) => b.swing - a.swing)
  const total = rows.reduce((s, r) => s + r.swing, 0) || 1
  return { baseCash, rows: rows.map((r) => ({ ...r, share: r.swing / total })) }
}

const PRICE_STEPS = [0.8, 0.9, 1, 1.1, 1.2, 1.3]
const SPEND_STEPS = [0.5, 0.75, 1, 1.5, 2]
/** Survival over a grid of price x marketing spend. */
export function decisionMap(venture, { shocks, runs = 250 } = {}) {
  const baseSpend = venture.levers?.marketing ?? 0
  const capital = venture.levers?.capital
  const cells = []
  for (const s of SPEND_STEPS) for (const p of PRICE_STEPS) {
    const res = monteCarlo(venture, { runs, seed: 11, shocks, levers: { priceMult: p, marketing: baseSpend * s, capital } })
    cells.push({ price: p, spend: s, marketing: baseSpend * s, survival: res.survival, breakEven18: res.breakEven18 })
  }
  const best = [...cells].sort((a, b) => b.survival - a.survival || b.breakEven18 - a.breakEven18)[0]
  return { cells, best, baseSpend }
}

/** Everything a screen needs, in one call. */
export function analyse(venture, opts = {}) {
  const mc = monteCarlo(venture, opts)
  const sc = scenarios(venture, opts)
  const sens = sensitivity(venture, opts)
  return { mc, scenarios: sc, sens, evidence: evidenceScore(venture, sens) }
}

/** venture assumption key for each place factor */
const FACTOR_KEY = { price: 'price', fixedCosts: 'fixedCosts', unitCost: 'unitCost', cac: 'cac', referral: 'referral', marketSize: 'marketSize' }

/** The same venture launched in a place of another type: launch assumptions rescaled by the factor ratio, expansions unchanged. */
export function relaunchAs(venture, type) {
  const loc = normalizeLocation(venture.location)
  if (!loc || loc.launch.type === type) return venture
  const to = { type } // a plain place of that type (the founder's own factor edits belong to their real town)
  const scale = Object.fromEntries(Object.entries(FACTOR_KEY).map(([f, key]) => [key, ratio(loc.launch, to, f)]))
  return {
    ...venture,
    assumptions: venture.assumptions.map((a) => (scale[a.key] ? { ...a, low: a.low * scale[a.key], likely: a.likely * scale[a.key], high: a.high * scale[a.key] } : a)),
    location: { ...venture.location, launch: { ...venture.location.launch, type, factors: {} } },
  }
}

const TIMINGS = [
  { id: 'never', label: 'Never expand' },
  { id: 'plan', label: 'Your plan' },
  { id: 'm6', label: 'Month 6', month: 6 },
  { id: 'm12', label: 'Month 12', month: 12 },
  { id: 'm18', label: 'Month 18', month: 18 },
  { id: 'profit3', label: 'After 3 profitable months' },
]

/**
 * Where to launch and when to expand, all on the same seeds (common random numbers), so differences are the choice, not luck.
 * With a fixed month, later places open 6 months apart (month 12 means 12, 18, 24).
 * @returns { launch: [{ type, current, survival, target, cash36 }], timing: [{ id, label, survival, target, cash36 }] } or null with no location
 */
export function compareLocations(venture, { runs = 1000, seed = 7 } = {}) {
  const loc = normalizeLocation(venture.location)
  if (!loc) return null
  const row = (v) => {
    const r = monteCarlo(v, { runs, seed })
    return { survival: r.survival, target: r.target ? r.target.share : null, cash36: r.months[HORIZON - 1].p50 }
  }
  const launch = PLACE_TYPES.map((type) => ({ type, current: type === loc.launch.type, ...row(relaunchAs(venture, type)) }))
  const exps = venture.location.expansions ?? []
  const timing = !exps.length ? [] : TIMINGS.map((t) => {
    let expansions = exps
    if (t.id === 'never') expansions = []
    else if (t.month) expansions = exps.map((e, i) => ({ ...e, start: { kind: 'month', month: t.month + 6 * i } }))
    else if (t.id === 'profit3') expansions = exps.map((e) => ({ ...e, start: { kind: 'afterProfit', months: 3 } }))
    return { id: t.id, label: t.label, ...row({ ...venture, location: { ...venture.location, expansions } }) }
  })
  return { launch, timing }
}
