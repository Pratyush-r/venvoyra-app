/*
 * Monte Carlo: many seeded runs of the business, summarised.
 * Every run i draws from its own streams (see rng.js), so the same seed always gives identical output, and two calls
 * that differ only in a policy or a shock see the very same random worlds (common random numbers): differences are the
 * change, not luck. Survival has one definition everywhere: the share of runs not failed through month 24.
 */
import { runOne } from './run.js'
import { subRng } from './rng.js'
import { posteriors, drawAssumption } from './bayes.js'

export const SURVIVAL_MONTH = 24
export const MAX_RUNS = 50_000 // a bad request cannot freeze the worker
const now = () => (globalThis.performance?.now ? globalThis.performance.now() : Date.now())

/** One set of raw draws for run i. `pins` overrides chosen keys (after drawing them, so the streams stay aligned). */
export function drawAll(model, seed, i, posts, pins) {
  const out = {}
  model.assumptions.forEach((a, j) => {
    const x = drawAssumption(a, subRng(seed, i, j), posts)
    out[a.key] = pins && a.key in pins ? pins[a.key] : x
  })
  return out
}

const sorted = (arr) => Float64Array.from(arr).sort()
export const pctOf = (s, q) => s[Math.floor(q * (s.length - 1))]
const band = (s) => ({ p10: pctOf(s, 0.1), p50: pctOf(s, 0.5), p90: pctOf(s, 0.9) })

export function monteCarlo(model, opts = {}) {
  const { runs = 5000, seed = 7, shocks, scenario, policy, pins } = opts
  if (!Number.isInteger(runs) || runs < 1 || runs > MAX_RUNS) throw new Error(`runs must be a whole number from 1 to ${MAX_RUNS}`)
  const t0 = now()
  const H = model.horizonMonths ?? 36
  const sm = Math.min(SURVIVAL_MONTH, H)
  const posts = posteriors(model)
  const ctx = { shocks, scenario, policy }

  const M = () => Array.from({ length: H }, () => new Float64Array(runs))
  const cash = M(), revenue = M(), profit = M(), active = M()
  const failedAt = new Int16Array(runs), negativeAt = new Int16Array(runs), breakEven = new Int16Array(runs)
  const minCash = new Float64Array(runs), cashSm = new Float64Array(runs)
  const bott = new Array(runs)
  const draws = new Array(runs)
  const meta = new Array(runs)
  const loc = model.location
  const nPlaces = loc ? 1 + loc.expansions.length : 0
  const placeOpen = Array.from({ length: nPlaces }, () => new Int16Array(runs)) // month opened, 0 = never
  const placeRev = Array.from({ length: nPlaces }, () => M())
  const reachedAt = loc?.target ? new Int16Array(runs) : null

  for (let i = 0; i < runs; i++) {
    const d = drawAll(model, seed, i, posts, pins)
    draws[i] = d
    const r = runOne(model, d, ctx)
    let mn = Infinity
    for (let m = 0; m < H; m++) { cash[m][i] = r.cash[m]; revenue[m][i] = r.revenue[m]; profit[m][i] = r.profit[m]; active[m][i] = r.active[m]; if (r.cash[m] < mn) mn = r.cash[m] }
    failedAt[i] = r.failedAt ?? 0
    negativeAt[i] = r.negativeAt ?? 0
    breakEven[i] = r.breakEven ?? 0
    minCash[i] = mn
    cashSm[i] = r.cash[sm - 1]
    bott[i] = r.bottleneck
    if (nPlaces) {
      for (let k = 0; k < nPlaces; k++) {
        const pl = r.places[k]
        placeOpen[k][i] = pl.openedAt ?? 0
        for (let m = 0; m < H; m++) placeRev[k][m][i] = pl.revenue[m]
      }
      if (reachedAt) reachedAt[i] = targetMonth(loc.target, r, H)
    }
    meta[i] = { shockFired: r.shockFired, churnBase: r.churnBase, churnMax: r.churnMax, aovFactorMin: r.aovFactorMin }
  }

  const alive = (i, m) => failedAt[i] === 0 || failedAt[i] > m
  const survivalCurve = Array.from({ length: H }, (_, m) => { let n = 0; for (let i = 0; i < runs; i++) if (alive(i, m + 1)) n++; return n / runs })
  const survival = survivalCurve[sm - 1]

  const bands = { cash: [], revenue: [], profit: [] }
  // median customers among businesses still trading that month (dead runs hold 0 customers and would drag the median
  // to zero once half the runs have failed, so no failure could ever be labelled "demand")
  const medianActive = []
  for (let m = 0; m < H; m++) {
    bands.cash.push({ m: m + 1, ...band(sorted(cash[m])) })
    bands.revenue.push({ m: m + 1, ...band(sorted(revenue[m])) })
    bands.profit.push({ m: m + 1, ...band(sorted(profit[m])) })
    const trading = []
    for (let i = 0; i < runs; i++) if (failedAt[i] === 0 || failedAt[i] >= m + 1) trading.push(active[m][i])
    medianActive.push(trading.length ? pctOf(sorted(trading), 0.5) : 0)
  }

  // default alive: the business reaches break-even before it runs out of money. Judged across all runs, not on one median run.
  let aliveCount = 0
  for (let i = 0; i < runs; i++) if (breakEven[i] && (failedAt[i] === 0 || breakEven[i] < failedAt[i])) aliveCount++
  const defaultAliveShare = aliveCount / runs

  // representative runs: the ones at P90, P50 and P10 of month-24 cash
  const order = Array.from({ length: runs }, (_, i) => i).sort((a, b) => cashSm[a] - cashSm[b])
  const pick = (q) => order[Math.floor(q * (runs - 1))]
  const rows = (i) => {
    const r = runOne(model, draws[i], ctx)
    return { run: i, failedAt: r.failedAt, breakEven: r.breakEven, rows: Array.from({ length: H }, (_, m) => ({ m: m + 1, revenue: r.revenue[m], variable: r.variable[m], fixed: r.fixed[m], marketing: r.marketing[m], profit: r.profit[m], cash: r.cash[m] })), result: r }
  }
  const [best, realistic, worst] = [pick(0.9), pick(0.5), pick(0.1)].map(rows)

  // break-even distribution
  const beCounts = Array(H).fill(0)
  let never = 0
  for (let i = 0; i < runs; i++) breakEven[i] ? beCounts[breakEven[i] - 1]++ : never++
  const beSorted = Float64Array.from(Array.from(breakEven, (x) => (x === 0 ? Infinity : x))).sort()
  const bePct = (q) => { const x = pctOf(beSorted, q); return Number.isFinite(x) ? x : null }

  // payback: after the deepest dip, the first month cash is back at everything put in so far (founder cash plus funding
  // received), so an investor's cheque is never mistaken for the business paying itself back
  const startCash = model.capital.founderCash
  const rc = realistic.result.cash, rf = realistic.result.funded
  const lowIdx = rc.indexOf(Math.min(...rc))
  const payback = (() => { for (let m = lowIdx; m < H; m++) if (rc[m] >= startCash + rf[m]) return m + 1; return null })()

  const limits = ['capacity', 'marketing', 'cash']
  const bottlenecks = { none: 0, medianMonth: {} }
  for (const l of limits) bottlenecks[l] = 0
  const months = { capacity: [], marketing: [], cash: [] }
  for (const b of bott) b ? (bottlenecks[b.limit]++, months[b.limit].push(b.month)) : bottlenecks.none++
  for (const l of limits) { bottlenecks[l] /= runs; const s = Float64Array.from(months[l]).sort(); bottlenecks.medianMonth[l] = s.length ? pctOf(s, 0.5) : null }
  bottlenecks.none /= runs

  const failed = []
  for (let i = 0; i < runs; i++) if (failedAt[i]) failed.push({ run: i, failedAt: failedAt[i], activeAtFailure: active[failedAt[i] - 1][i], ...meta[i] })

  const location = loc ? summariseLocation(loc, { runs, H, placeOpen, placeRev, reachedAt }) : {}
  return {
    ...location,
    runs, seed, horizonMonths: H, survivalMonth: sm, ms: Math.round(now() - t0),
    survival, survivalCurve,
    bands,
    runway: band(sorted(Array.from(negativeAt, (x) => (x === 0 ? H + 1 : x)))), // month cash first goes negative; H + 1 means never
    cashNeeded: band(sorted(Array.from(minCash, (x) => Math.max(0, -x)))), // deepest dip below zero; p90 is the bad case
    burn: Array.from(realistic.result.profit),
    pnl: { best: best.rows, realistic: realistic.rows, worst: worst.rows },
    breakEven: { distribution: beCounts.map((n, m) => ({ month: m + 1, share: n / runs })), neverShare: never / runs, p50: bePct(0.5), paybackMonth: payback },
    defaultAlive: defaultAliveShare >= 0.5,
    defaultAliveShare,
    bottlenecks,
    medianActive,
    cash24: { p10: pctOf(sorted(cashSm), 0.1), p50: pctOf(sorted(cashSm), 0.5), p90: pctOf(sorted(cashSm), 0.9) },
    failed, // for attribution only; never sent to the page
  }
}

/** First month (1-based) up to target.by where the run meets the target while trading; 0 if never. */
export function targetMonth(target, r, H) {
  const by = Math.min(target.by, H)
  for (let m = 1; m <= by; m++) {
    if (r.failedAt !== null && r.failedAt <= m) return 0
    const x = target.kind === 'places' ? r.places.filter((p) => p.openedAt !== null && p.openedAt <= m).length
      : target.kind === 'revenue' ? r.revenue[m - 1] : r.active[m - 1]
    if (x >= target.value) return m
  }
  return 0
}

function summariseLocation(loc, { runs, H, placeOpen, placeRev, reachedAt }) {
  const all = [loc.launch, ...loc.expansions]
  const places = all.map((p, k) => {
    const opened = Array.from(placeOpen[k]).filter((x) => x > 0)
    const s = Float64Array.from(opened).sort()
    return {
      id: p.id, name: p.name, type: p.type,
      openedShare: opened.length / runs,
      medianOpen: s.length ? pctOf(s, 0.5) : null,
      revenue: placeRev[k].map((col, m) => ({ m: m + 1, ...band(sorted(col)) })),
    }
  })
  let target = null
  if (reachedAt) {
    const hit = Array.from(reachedAt).filter((x) => x > 0)
    const s = Float64Array.from(hit).sort()
    target = { ...loc.target, share: hit.length / runs, medianMonth: s.length ? pctOf(s, 0.5) : null }
  }
  return { places, target }
}
