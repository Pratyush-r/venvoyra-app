/*
 * The agents of the v2 plan. Each is a ROLE: a fixed system prompt (kept here, in git), the slice of data it may see,
 * a Zod schema for its answer, and a normaliser that rebuilds the answer in code. No tools, no memory, no loops.
 *
 *   F1  builder       drafts the assumption sheet                      task: council
 *   F2  executioner   Idea Executioner      (council, in parallel)     task: council
 *   F2  customer      Customer Microscope   (council, in parallel)     task: council
 *   F2  positioning   Positioning Forge     (council, in parallel)     task: council
 *   F2  pricing       Pricing Adversary     (council, in parallel)     task: council
 *   F9  experiments   three cheap tests for the riskiest assumptions   task: experiments
 *   F10 committee     investment-committee judge, verdict capped       task: committee
 *
 * "council", "committee", "panel" and "experiments" are routes in the LLM router, with defaults in routes.js (Vertex AI
 * first; every agent, the judge included, on Gemini). The judge is therefore NOT on a different model family; each
 * committee answer says so in `judgeIndependence` (model-metadata.js). Override in server/.env.
 */
import { PLACES } from './place.js'
import { buildOut, committeeOut, customerOut, executionerOut, experimentsOut, positioningOut, pricingOut } from './schemas.js'
import { AgentError, clamp, founderPrice, round, safeKey, str } from './validate.js'
import { LIMITS, benchmarkFor } from './benchmarks.js'
import { capVerdict } from './committee.js'
import { BUILDER, COMMITTEE, CUSTOMER, EXECUTIONER, EXPERIMENTS, POSITIONING, PRICING } from './prompts.js'

import './routes.js' // sets the council / committee / panel / experiments route defaults (Vertex AI first)

const keysOf = (ctx) => ctx.assumptions.map((a) => a.key)
const only = (ctx, ...keys) => ctx.assumptions.filter((a) => keys.includes(a.key))
const lines = (...parts) => parts.flat().filter((s) => typeof s === 'string' && s)
const cardOf = (o) => ({ verdict: o.verdict, finding: o.finding, vote: o.vote })

// ── F2 · Idea Executioner ───────────────────────────────────────────────────────────────────────────
export const executioner = {
  id: 'executioner',
  name: 'Idea Executioner',
  task: 'council',
  maxTokens: 800,
  schema: executionerOut,
  system: EXECUTIONER,
  input: (ctx) => ({ idea: ctx.idea, assumptions: ctx.assumptions, results: ctx.results, failure_causes: ctx.failure_causes }),
  normalize(o, ctx) {
    if (!keysOf(ctx).includes(o.riskiest_assumption)) throw new AgentError(`riskiest_assumption must be one of: ${keysOf(ctx).join(', ')}`)
    if (o.kill_test_cost_inr > 8000 || o.kill_test_days > 7) throw new AgentError('the kill test must cost under 8000 rupees and take at most 7 days')
    return { riskiestAssumption: o.riskiest_assumption, killTest: o.kill_test, killLine: o.kill_line, flaws: o.flaws, ...cardOf(o), source: 'ai_guess' }
  },
  text: (o) => lines(o.verdict, o.finding, o.killTest, o.killLine, o.flaws.map((f) => f.fix)),
}

// ── F2 · Customer Microscope ────────────────────────────────────────────────────────────────────────
export const customer = {
  id: 'customer',
  name: 'Customer Microscope',
  task: 'council',
  maxTokens: 800,
  schema: customerOut,
  system: CUSTOMER,
  input: (ctx) => ({ idea: ctx.idea, assumptions: only(ctx, 'marketSize', 'ordersPerCustomer', 'churn', 'referral', 'price'), audience_library: ctx.library ?? [] }),
  normalize(o, ctx) {
    const known = new Set((ctx.library ?? []).map((p) => p.id))
    const seen = new Set()
    const profiles = o.profiles.filter((p) => known.has(p.id) && p.weight > 0 && !seen.has(p.id) && seen.add(p.id))
    if (!profiles.length) throw new AgentError(`profiles must use ids from the audience library: ${[...known].join(', ')}`)
    const total = profiles.reduce((s, p) => s + p.weight, 0)
    const withWeights = profiles.map((p) => ({ ...p, weight: round(p.weight / total, 2) }))
    withWeights[withWeights.length - 1].weight = round(1 - withWeights.slice(0, -1).reduce((s, p) => s + p.weight, 0), 2) // weights sum to exactly 1
    return { profiles: withWeights, ...cardOf(o), source: 'ai_guess' }
  },
  text: (o) => lines(o.verdict, o.finding, o.profiles.flatMap((p) => [p.job, p.alternative, p.trigger])),
}

// ── F2 · Positioning Forge ──────────────────────────────────────────────────────────────────────────
export const positioning = {
  id: 'positioning',
  name: 'Positioning Forge',
  task: 'council',
  maxTokens: 900,
  schema: positioningOut,
  system: POSITIONING,
  input: (ctx) => ({ idea: ctx.idea, competitors: ctx.competitors, assumptions: only(ctx, 'price') }),
  normalize(o) {
    const competitors = o.competitors
      .filter((c) => c.price > 0 && c.price <= 1e7)
      .map((c) => ({ name: c.name, price: Math.round(c.price), weakness: c.weakness, source: 'ai_guess', confirm: true }))
    if (!competitors.length) throw new AgentError('every competitor needs a price above zero')
    return { realAlternative: o.real_alternative, bindingConstraint: o.binding_constraint, competitors, adjacentSurfaces: o.adjacent_surfaces.map((a) => ({ surface: a.surface, why: a.why, evidenceNeeded: a.evidence_needed, source: 'ai_guess' })), ...cardOf(o), source: 'ai_guess' }
  },
  text: (o) => lines(o.verdict, o.finding, o.realAlternative, o.bindingConstraint, o.competitors.map((c) => c.weakness)),
}

// ── F2 · Pricing Adversary ──────────────────────────────────────────────────────────────────────────
export const pricing = {
  id: 'pricing',
  name: 'Pricing Adversary',
  task: 'council',
  maxTokens: 800,
  schema: pricingOut,
  system: PRICING,
  input: (ctx) => ({ idea: ctx.idea, current_price_inr: Math.round(founderPrice(ctx)), assumptions: only(ctx, 'price', 'unitCost', 'platformFee', 'cac', 'churn'), results: ctx.results, strategies: ctx.strategies, competitors: ctx.competitors }),
  normalize(o, ctx) {
    const p = founderPrice(ctx)
    const [penetration, value, premium] = [o.penetration, o.value, o.premium].map((x) => Math.round(clamp(x, p * 0.5, p * 2)))
    if (!(penetration < value && value < premium)) throw new AgentError('prices must satisfy penetration < value < premium, each between half and double the current price')
    return { penetration, value, premium, attacks: o.attacks, ...cardOf(o), source: 'ai_guess' }
  },
  text: (o) => lines(o.verdict, o.finding, o.attacks),
}

export const COUNCIL = [executioner, customer, positioning, pricing]

// ── F10 · Investment Committee ──────────────────────────────────────────────────────────────────────
export const committee = {
  id: 'committee',
  name: 'Investment Committee',
  task: 'committee',
  maxTokens: 1400,
  temperature: 0.1,
  schema: committeeOut,
  system: COMMITTEE,
  input: (ctx) => ({
    idea: ctx.idea,
    outcome_class: ctx.outcome_class,
    max_verdict: capVerdict('Invest', ctx.outcome_class).max,
    evidence_score_pct: ctx.results?.evidence_score_pct ?? null,
    results: ctx.results,
    assumptions: ctx.assumptions,
    strategies: ctx.strategies,
    failure_causes: ctx.failure_causes,
    council: ctx.council ?? null,
    panel: ctx.panel ?? null,
  }),
  normalize(o, ctx) {
    const { verdict, max, capped } = capVerdict(o.verdict, ctx.outcome_class)
    return { verdict, model_verdict: o.verdict, max_verdict: max, capped, memo: o.memo, receipts: o.receipts, disagreements: o.disagreements, riskiest_vs_tornado: o.riskiest_vs_tornado, flattering_number: o.flattering_number, question_you_cant_answer: o.question_you_cant_answer, conditions: o.conditions }
  },
  text: (o) => lines(o.memo, o.receipts.map((r) => r.figure), o.conditions),
}

// ── F9 · Experiment ideas ───────────────────────────────────────────────────────────────────────────
export const experiments = {
  id: 'experiments',
  name: 'Experiment ideas',
  task: 'experiments',
  maxTokens: 800,
  schema: experimentsOut,
  system: EXPERIMENTS,
  input: (ctx) => ({ idea: ctx.idea, targets: ctx.targets, assumptions: ctx.assumptions.filter((a) => ctx.targets.includes(a.key)) }),
  normalize(o, ctx) {
    const ok = o.experiments.filter((e) => ctx.targets.includes(e.assumption) && e.cost_inr < 8000 && e.duration_days <= 7)
    if (!ok.length) throw new AgentError('each experiment must target one of the given keys, cost under 8000 rupees and take at most 7 days')
    return ok.map((e) => ({ assumption: e.assumption, test: e.test, durationDays: e.duration_days, costInr: e.cost_inr, passIf: e.pass_if, source: 'ai_guess' }))
  },
  text: (list) => lines(list.flatMap((e) => [e.test, e.passIf])),
}

/** Targets for experiments, ranked by code: tornado share x how wide the range still is. Untested guesses first on ties. */
export function rankTargets(ctx, max = 3) {
  const byLabel = Object.fromEntries(ctx.assumptions.map((a) => [a.label, a.key]))
  const share = {}
  for (const r of ctx.results?.what_drives_outcome ?? []) if (byLabel[r?.assumption]) share[byLabel[r.assumption]] = Number(r.share) || 0
  const weak = new Set(['ai', 'ai_guess', 'sample'])
  return ctx.assumptions
    .map((a) => ({ key: a.key, score: (share[a.key] ?? 0.01) * (a.likely ? (a.high - a.low) / Math.abs(a.likely) : 0) + (weak.has(a.source) ? 0.001 : 0) }))
    .sort((x, y) => y.score - x.score)
    .slice(0, max)
    .map((x) => x.key)
}

// ── F1 · Model Builder ──────────────────────────────────────────────────────────────────────────────
export const builder = {
  id: 'builder',
  name: 'Model Builder',
  task: 'council',
  maxTokens: 1800,
  schema: buildOut,
  system: BUILDER,
  input: (req) => ({ idea: req.idea, city: req.city, business_type: req.template, price_inr: req.price ?? null, capital_inr: req.capital ?? null, marketing_inr_per_month: req.marketing ?? null, team_size: req.team ?? null, benchmarks: benchmarkFor(req.template),
    ...(req.placeType ? { place_type: req.placeType, place_factors_vs_metro: placeFactors(req.placeType), place_note: 'Benchmarks are mostly metro figures: scale rent, wages, price, CAC and market size by place_factors_vs_metro for this place.' } : {}) }),
  normalize(o, req) {
    const pack = benchmarkFor(req.template)
    const seen = new Set()
    const founder = founderPriceAssumption(req)
    const assumptions = o.assumptions
      .filter((a) => safeKey(a.key) && a.key in LIMITS && !seen.has(a.key) && seen.add(a.key))
      .filter((a) => str(a.note, 200) || (seen.delete(a.key), false)) // every value needs its reason; one without goes to `missing`
      .filter((a) => !(founder && a.key === 'price')) // the founder's own price is never replaced by the AI's
      .map((a) => cleanAssumption(a.key, [a.low, a.likely, a.high], str(a.note, 200), pack))
    if (founder) { assumptions.unshift(founder); seen.add('price') }
    if (!assumptions.some((a) => a.source !== 'your_input')) throw new AgentError(`give low, likely, high and a note for keys from: ${Object.keys(LIMITS).join(', ')}`)
    return {
      name: o.name,
      oneLiner: o.oneLiner,
      unit: o.unit,
      assumptions,
      missing: Object.keys(LIMITS).filter((k) => !seen.has(k)), // the client keeps its own default for these
      ...founderBlocks(req),
      competitors: o.competitors.map((c) => ({ ...c, source: 'ai_guess', confirm: true })),
      caveats: o.caveats,
    }
  },
  text: (o) => lines(o.oneLiner, o.assumptions.map((a) => a.note), o.caveats),
}

/** The founder's typed price, as an assumption tagged your_input. The AI never replaces it. */
export function founderPriceAssumption(req) {
  return req.price ? { key: 'price', low: req.price, likely: req.price, high: req.price, source: 'your_input', note: 'The price you entered.' } : null
}

/** Starting capital and monthly marketing come only from the founder's form (v2 BusinessModel blocks), never from the AI. */
export function founderBlocks(req) {
  return {
    capital: req.capital !== undefined ? { founderCash: req.capital, source: 'your_input' } : null,
    marketing: req.marketing !== undefined ? { monthlySpend: req.marketing, source: 'your_input' } : null,
  }
}

/**
 * One assumption, made safe. Code decides; the AI's note never overrides any of this.
 *   1. order low <= likely <= high, then clamp into the sanity LIMITS (no negatives: every key's floor is >= 0)
 *   2. a benchmark band exists:
 *        strict band -> low, likely and high are clamped into it: source "benchmark", with `ref`
 *        soft band   -> inside: source "benchmark". Outside: NOT clamped. It stays an AI guess, flagged "outside benchmark",
 *                       with the AI's reason in `note` (v2 plan F1: the AI "may only move a value inside the benchmark range
 *                       unless it gives a reason, which we show"). Soft bands are where the pack itself says real values
 *                       go beyond it (D2C paid CAC above ₹650, small-clinic churn above the SaaS median); clamping them
 *                       would flatter the founder.
 *   3. otherwise source "ai_guess", range widened to at least +/-50% of likely. A likely of 0 cannot be widened by a
 *      percentage, so it is flagged for the founder to confirm instead of given a made-up width.
 *   Any clamp sets `clamped: true` and keeps the AI's numbers in `original`; `note` keeps the AI's reason.
 */
export function cleanAssumption(key, [a, b, c], note, pack) {
  const [lo, hi] = LIMITS[key]
  const asked = [a, b, c].sort((x, y) => x - y)
  const sane = asked.map((v) => clamp(v, lo, hi))
  let [low, likely, high] = sane
  const band = pack?.ranges?.[key]
  let source = 'ai_guess'
  let flag = null
  if (band) {
    if (band.strict) [low, likely, high] = [low, likely, high].map((v) => clamp(v, band.low, band.high))
    if (low >= band.low && high <= band.high) source = 'benchmark'
    else flag = 'outside benchmark'
  }
  const byBand = [low, likely, high].some((v, i) => v !== sane[i])
  const byLimits = sane.some((v, i) => v !== asked[i])
  const clamped = byBand || byLimits
  if (!flag && clamped) flag = byBand ? 'clamped to benchmark' : 'clamped to sanity limits'
  if (source === 'ai_guess') {
    if (likely > 0) {
      low = clamp(Math.min(low, likely * 0.5), lo, hi)
      high = clamp(Math.max(high, likely * 1.5), lo, hi)
      if (!flag) flag = 'range widened: AI guess'
    } else if (!flag) {
      flag = 'AI guess of zero: confirm it'
    }
  }
  const out = { key, low: round(low, 4), likely: round(likely, 4), high: round(high, 4), source, note }
  if (band && source === 'benchmark') out.ref = band.source
  if (clamped) Object.assign(out, { clamped: true, original: { low: round(asked[0], 4), likely: round(asked[1], 4), high: round(asked[2], 4) } })
  if (flag) out.flag = flag
  return out
}

/** The factor values for one place type, for the Model Builder. */
function placeFactors(type) {
  return Object.fromEntries(Object.entries(PLACES.factors).map(([k, f]) => [k, f.values[type]]))
}
