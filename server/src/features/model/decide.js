/*
 * The final decision engine. Pure code, no AI call: the same inputs always give the same report, so every line can be checked.
 *
 * It does four things:
 *   1. collects the votes taken by the other agents (the simulation, the four council analysts, the buyer panel, the committee),
 *      each with a stance, a confidence and receipts;
 *   2. weighs them, then lets hard rules overrule the tally (engine ceiling, cash veto, structural loss, low confidence);
 *   3. audits the decision against seven classic investing mistakes, using code where the maths allows it;
 *   4. writes a prediction: what the simulation expects to happen, with its margins, and what would prove it wrong.
 *
 * The lenses are adapted from Rubén Domínguez Ibar, "These Famous VC Mistakes Still Teach the Best Investing Lessons" (Oct 2026):
 * a crowded market is not a finished one; a flaw is work, not a verdict; negative margins can mean a stage or a structure;
 * winners compound faster than instinct expects; a second business can be forming inside the first; deal mechanics are not
 * the business; and the return is in keeping what you win. The weights and thresholds below are our calibration choices.
 */
import { locationChecks } from './place.js'
import { MAX_VERDICT, VERDICTS } from './committee.js'
import { confidenceReport } from './confidence.js'
import { founderPrice, num, round } from './validate.js'

const VALUE = { Pass: -1, 'Test first': 0, Invest: 1 }
const CONF = { Low: 0.5, Medium: 0.75, High: 1 }
const rank = (v) => VERDICTS.indexOf(v)
const lower = (a, b) => (rank(a) <= rank(b) ? a : b)

/** Base weight per voter. The deterministic simulation counts most; the synthetic panel counts least. */
export const BASE_WEIGHT = { engine: 3, committee: 2, executioner: 1.5, pricing: 1, positioning: 1, customer: 1, panel: 0.5 }
/** Weighted mean above +BAND is Invest, at or below -BAND is Pass, otherwise Test first. A tie on the edge goes to the cautious side. */
export const BAND = 0.35
const NAMES = { engine: 'Simulation', committee: 'Investment Committee', executioner: 'Idea Executioner', pricing: 'Pricing Adversary', positioning: 'Positioning Forge', customer: 'Customer Microscope', panel: 'Buyer panel' }

/** Tally to stance. A tie on either edge goes to the cautious side of it. */
export const bandOf = (mean) => (mean > BAND ? 'Invest' : mean <= -BAND ? 'Pass' : 'Test first')

const lakh = (n) => `${n < 0 ? '−' : ''}₹${(Math.abs(n) / 1e5).toFixed(1)} lakh`
const pct = (x) => `${Math.round(x * 100)}%`
const get = (ctx, key) => num(ctx.assumptions.find((a) => a.key === key)?.likely)

// ── unit economics, from the assumption sheet ─────────────────────────────────────────────────────
export function unitEconomics(ctx) {
  let price = null
  try { price = founderPrice(ctx) } catch { /* no price */ }
  const unitCost = get(ctx, 'unitCost')
  if (price === null || unitCost === null) return null
  let fee = get(ctx, 'platformFee') ?? 0
  if (fee > 1) fee /= 100 // a percent written as 20 instead of 0.2
  const contribution = price * (1 - fee) - unitCost
  const orders = get(ctx, 'ordersPerCustomer'), churn = get(ctx, 'churn'), cac = get(ctx, 'cac')
  const perMonth = orders !== null ? contribution * orders : null
  const ltv = perMonth !== null && churn > 0 ? perMonth / churn : null
  const ltvToCac = ltv !== null && cac > 0 ? ltv / cac : null
  const paybackMonths = perMonth > 0 && cac > 0 ? cac / perMonth : null
  // Structural: every sale loses money, or each customer returns less than they cost to win. Stage: the unit works, the losses buy growth.
  const lossKind = contribution <= 0 || (ltvToCac !== null && ltvToCac < 1) ? 'structural' : 'stage'
  return { priceInr: round(price, 0), contributionPerUnitInr: round(contribution, 1), ltvToCac: ltvToCac === null ? null : round(ltvToCac, 1), paybackMonths: paybackMonths === null ? null : round(paybackMonths, 1), lossKind }
}

/**
 * Why the typical (realistic) future runs out of cash, or null. The engine's median_month_cash_runs_out is the median among
 * only the futures that fail, so it is NOT used here: 31% of futures failing says nothing about the typical one.
 */
export function realisticRunsOut(ctx) {
  const sc = (ctx.results?.scenarios ?? []).find((x) => /realistic|expected|likely|base/i.test(x?.name ?? ''))
  const month = num(sc?.cash_out_month)
  if (month !== null) return `In the realistic case cash runs out in month ${month}`
  const p50 = num(ctx.results?.cash_month_36_inr?.median)
  if (p50 !== null && p50 < 0) return 'The typical future ends year three with negative cash'
  return null
}

/** Upside against downside around the median month-36 cash. */
export function skew(ctx) {
  const c = ctx.results?.cash_month_36_inr
  const [p10, p50, p90] = [num(c?.p10), num(c?.median), num(c?.p90)]
  if (p10 === null || p50 === null || p90 === null) return null
  const up = p90 - p50, down = p50 - p10
  const ratio = down > 0 ? up / down : up > 0 ? Infinity : 1
  return { upInr: Math.round(up), downInr: Math.round(down), ratio: ratio === Infinity ? null : round(ratio, 2), label: ratio >= 1.5 ? 'right-skewed' : ratio <= 0.67 ? 'left-skewed' : 'roughly symmetric', rightSkewed: ratio >= 1.5 }
}

// ── votes ─────────────────────────────────────────────────────────────────────────────────────────
function engineVote(ctx, confidence) {
  const stance = MAX_VERDICT[ctx.outcome_class]
  const s = num(ctx.results?.survival_3y)
  return { id: 'engine', stance, confidence, reasons: [`Outcome class ${ctx.outcome_class} allows at most ${stance}.`], receipts: s === null ? [] : [{ claim: 'Survival through month 36', figure: `results.survival_3y = ${s}` }], fixed: true }
}

function committeeVote(c) {
  if (!c?.verdict || !(c.verdict in VALUE)) return null
  const receipts = (c.receipts ?? []).map((r) => ({ claim: String(r?.claim ?? ''), figure: String(r?.figure ?? '') }))
  return { id: 'committee', stance: c.verdict, confidence: c.capped ? 'Low' : receipts.length >= 3 ? 'High' : 'Medium', reasons: [String(c.memo ?? '').slice(0, 200)].filter(Boolean), receipts }
}

/** The synthetic panel can say Test first or Pass, never Invest, and always with Low confidence. */
function panelVote(p) {
  if (p?.status !== 'ok') return null
  const stance = p.buyRate < 0.15 || p.founderPriceInr > p.high * 1.2 || p.founderPriceInr < p.low * 0.8 ? 'Pass' : 'Test first'
  return { id: 'panel', stance, confidence: 'Low', reasons: [`${Math.round(p.buyRate * 100)}% of ${p.valid} synthetic buyers would buy at ₹${p.founderPriceInr}; acceptable range ₹${p.low} to ₹${p.high}.`], receipts: [{ claim: 'Panel buy rate and price range', figure: `panel.buyRate = ${p.buyRate}` }] }
}

function analystVote(id, c) {
  const v = c?.[id]?.vote
  if (!v || !(v.stance in VALUE)) return null
  return { id, stance: v.stance, confidence: v.confidence in CONF ? v.confidence : 'Low', reasons: v.reasons ?? [], receipts: v.receipts ?? [], flaws: id === 'executioner' ? c.executioner.flaws ?? [] : undefined }
}

/** Effective weight of one vote, with the reasons it was marked down. */
function weigh(v) {
  let w = BASE_WEIGHT[v.id] * CONF[v.confidence]
  const notes = []
  if (!v.fixed && (v.receipts?.length ?? 0) === 0) { w *= 0.5; notes.push('No receipts: the vote counts half.') }
  if (v.id === 'executioner' && v.stance === 'Pass' && !(v.flaws ?? []).some((f) => f.kind === 'fatal')) {
    w *= 0.5
    notes.push('Voted Pass without naming a fatal flaw: labelling, not fixing. Counts half.')
  }
  return { w, notes }
}

// ── the seven checks ──────────────────────────────────────────────────────────────────────────────
const item = (id, lesson, status, finding, source) => ({ id, lesson, status, finding, source })
const NA = 'not assessed'

function mistakeAudit(ctx, { council, committee }, unit, sk, votes) {
  const out = []
  const pos = council?.positioning
  // 1. crowded market vs finished market
  out.push(!pos?.bindingConstraint
    ? item('crowded_market', 'A crowded market is not a finished one: name the constraint that decides the winner.', NA, 'The Positioning Forge did not name a binding constraint.', 'ai_guess')
    : item('crowded_market', 'A crowded market is not a finished one: name the constraint that decides the winner.', pos.bindingConstraint.length < 25 ? 'watch' : 'ok', `Binding constraint: ${pos.bindingConstraint}`, 'ai_guess'))
  // 2. a flaw is work to be done, not a verdict
  const ex = council?.executioner
  if (!ex?.flaws) out.push(item('flaw_triage', 'A true flaw is work to be done, not a verdict.', NA, 'No flaw triage from the Idea Executioner.', 'ai_guess'))
  else {
    const fatal = ex.flaws.filter((f) => f.kind === 'fatal'), fixable = ex.flaws.filter((f) => f.kind === 'fixable')
    const labelled = ex.vote?.stance === 'Pass' && !fatal.length
    out.push(item('flaw_triage', 'A true flaw is work to be done, not a verdict.', fatal.length ? 'flag' : labelled ? 'watch' : 'ok',
      fatal.length ? `Fatal: ${fatal.map((f) => f.flaw).join('; ')}.` : labelled ? 'The Executioner voted Pass but named no fatal flaw: that is labelling, not fixing.' : `${fixable.length} fixable flaw${fixable.length === 1 ? '' : 's'}: work to do, not reasons to walk away.`, 'ai_guess'))
  }
  // 3. negative margins: a stage or a structure
  out.push(!unit
    ? item('loss_diagnosis', 'Red ink can mean a stage or a structure: judge what the losses buy.', NA, 'The sheet lacks a price or a unit cost.', 'code')
    : item('loss_diagnosis', 'Red ink can mean a stage or a structure: judge what the losses buy.', unit.lossKind === 'structural' ? 'flag' : unit.ltvToCac !== null && unit.ltvToCac < 3 ? 'watch' : 'ok',
      unit.lossKind === 'structural'
        ? `Structural: each sale makes ${unit.contributionPerUnitInr <= 0 ? 'no money' : `₹${unit.contributionPerUnitInr}`} and a customer returns ${unit.ltvToCac === null ? 'less than' : `${unit.ltvToCac}x`} what they cost to win.`
        : `Stage: each sale contributes ₹${unit.contributionPerUnitInr}${unit.ltvToCac === null ? '' : `, lifetime value is ${unit.ltvToCac}x the cost to win a customer (3x is the usual target)`}${unit.paybackMonths === null ? '' : `, paid back in about ${unit.paybackMonths} months`}.`, 'code'))
  // 4. winners compound faster than instinct expects
  out.push(!sk
    ? item('compounding', 'Winners compound faster than a linear instinct expects: do not price only the median.', NA, 'No month-36 cash range supplied.', 'code')
    : item('compounding', 'Winners compound faster than a linear instinct expects: do not price only the median.', sk.rightSkewed ? 'watch' : 'ok',
      `Good outcomes are ${sk.ratio === null ? 'unboundedly' : `${sk.ratio}x`} as large as the bad ones are deep (${sk.label}). ${sk.rightSkewed ? 'The median understates the upside.' : ''}`.trim(), 'code'))
  // 5. a second business forming inside the first
  const adj = pos?.adjacentSurfaces ?? []
  out.push(item('second_act', 'A second business can form inside the first: look for asymmetric upside, but do not price it.', adj.length ? 'ok' : NA,
    adj.length ? `Possible second acts, unpriced: ${adj.map((a) => `${a.surface} (needs: ${a.evidenceNeeded})`).join('; ')}.` : 'None named. Nothing is counted for upside the evidence does not show.', 'ai_guess'))
  // 6. deal mechanics are not the business
  const top = (ctx.failure_causes?.causes ?? ctx.failure_causes)?.[0]
  const key = typeof top?.key === 'string' ? top.key : null
  out.push(!key || !unit
    ? item('mechanics_vs_substance', 'Do not let mechanics (capital, runway, terms) decide what only the business should.', NA, 'No failure causes or unit economics supplied.', 'code')
    : (key === 'cash' || key === 'capacity') && unit.lossKind === 'stage'
      ? item('mechanics_vs_substance', 'Do not let mechanics (capital, runway, terms) decide what only the business should.', 'watch', `Futures mostly fail on ${key}, while each sale makes money: a runway or capacity problem, not a demand problem. Fix the mechanics and re-run before passing.`, 'code')
      : item('mechanics_vs_substance', 'Do not let mechanics (capital, runway, terms) decide what only the business should.', key === 'none' ? 'ok' : 'flag', key === 'none' ? 'Few futures fail.' : `The leading cause of failure is ${top.label ?? key}: a problem with the business itself.`, 'code'))
  // 7. the return is in keeping what you win
  const churn = get(ctx, 'churn'), ref = get(ctx, 'referral')
  out.push(churn === null
    ? item('leaky_bucket', 'The return is in keeping what you win: customers must stay.', NA, 'No churn assumption supplied.', 'code')
    : item('leaky_bucket', 'The return is in keeping what you win: customers must stay.', churn >= 0.1 ? 'flag' : churn >= 0.05 ? 'watch' : 'ok',
      `${pct(churn)} of customers leave each month${ref ? `; word of mouth brings ${pct(ref)} new customers per active customer per month` : ''}. ${churn >= 0.1 ? 'Customers leave faster than a winner can compound.' : ''}`.trim(), 'code'))
  return out
}

// ── prediction ────────────────────────────────────────────────────────────────────────────────────
function prediction(ctx, unit, sk) {
  const r = ctx.results ?? {}
  const runs = num(r.runs), s = num(r.survival_3y)
  const margin = runs > 0 && s !== null ? round(1.96 * Math.sqrt((s * (1 - s)) / runs) * 100, 1) : null
  const c = r.cash_month_36_inr
  const cash = c ? { p10: num(c.p10), p50: num(c.median), p90: num(c.p90) } : null
  const top = (ctx.failure_causes?.causes ?? ctx.failure_causes)?.[0]
  const lines = []
  if (s !== null) lines.push(`Under your assumptions, about ${pct(s)} of ${runs ? runs.toLocaleString('en-IN') + ' ' : ''}simulated futures are still operating through month 36${margin === null ? '' : ` (give or take ${margin} points)`}.`)
  if (cash && cash.p50 !== null) lines.push(`The typical future ends year three with ${lakh(cash.p50)} in cash; one in ten ends below ${lakh(cash.p10)} and one in ten above ${lakh(cash.p90)}.`)
  const be18 = num(r.break_even_by_month_18), mbe = num(r.median_break_even_month)
  if (be18 !== null) lines.push(`${pct(be18)} of futures break even by month 18${mbe === null ? '' : `; the typical break-even month is ${mbe}`}.`)
  const y1 = num(r.runs_out_in_year_1)
  if (y1 !== null) lines.push(`${pct(y1)} run out of cash in the first year.`)
  if (top?.label) lines.push(`When futures fail, the most common cause is ${String(top.label).toLowerCase()}${top.share != null ? ` (${pct(top.share)} of failures)` : ''}.`)
  return {
    horizonMonths: 36,
    statement: lines.join(' '),
    survival: s === null ? null : { share: s, marginPoints: margin, runs },
    breakEvenBy18: be18, medianBreakEvenMonth: mbe, runsOutInYear1: y1, medianMonthOfFailure: num(r.median_month_cash_runs_out), // among failed futures only
    cashMonth36Inr: cash, skew: sk, unitEconomics: unit,
    bottleneck: num(r.capacity_bottleneck_share) === null ? null : { share: num(r.capacity_bottleneck_share), firstMonth: num(r.capacity_bottleneck_first_month) },
    topFailureCause: top?.label ? { label: top.label, share: num(top.share) } : null,
    drivers: (r.what_drives_outcome ?? []).slice(0, 3),
    basis: 'A simulation of the founder\'s own assumptions. It has not been checked against real startups, so these are simulated odds, not a real-world probability.',
  }
}

// ── the engine ────────────────────────────────────────────────────────────────────────────────────
/**
 * @param ctx   cleanContext() output, with outcome_class
 * @param extra { council?, panel?, committee? }  the other agents' outputs; anything missing abstains and is listed
 */
export function decide(ctx, extra = {}) {
  const { council = null, panel = null, committee = null } = extra
  const conf = confidenceReport(ctx, { council, panel, committee })
  const unit = unitEconomics(ctx)
  const sk = skew(ctx)
  const precision = conf.dimensions.find((d) => d.id === 'precision')

  const voters = [engineVote(ctx, precision && precision.level in CONF ? precision.level : 'Medium'), committeeVote(committee), analystVote('executioner', council), analystVote('customer', council), analystVote('positioning', council), analystVote('pricing', council), panelVote(panel)].filter(Boolean)
  const abstained = Object.keys(BASE_WEIGHT).filter((id) => !voters.some((v) => v.id === id)).map((id) => ({ voter: NAMES[id], why: id === 'panel' ? (panel?.status === 'skipped' ? `Panel skipped: ${panel.note ?? 'no valid interviews'}` : 'No panel supplied.') : 'No vote supplied (agent skipped or not run).' }))

  const weighed = voters.map((v) => ({ v, ...weigh(v) }))
  const total = weighed.reduce((s, x) => s + x.w, 0)
  const mean = weighed.reduce((s, x) => s + x.w * VALUE[x.v.stance], 0) / total
  const byStance = Object.fromEntries(VERDICTS.map((s) => [s, round(weighed.filter((x) => x.v.stance === s).reduce((a, x) => a + x.w, 0) / total, 2)]))
  let voted = bandOf(mean)

  // hard rules, in order: each is a ceiling the tally cannot exceed
  const ceilings = [
    { id: 'engine_class_ceiling', ceiling: MAX_VERDICT[ctx.outcome_class], why: `The engine's outcome class is ${ctx.outcome_class}, which allows at most ${MAX_VERDICT[ctx.outcome_class]}.` },
    ...(realisticRunsOut(ctx) ? [{ id: 'cash_veto', ceiling: 'Test first', why: `${realisticRunsOut(ctx)}, so it cannot be Invest.` }] : []),
    ...(unit?.lossKind === 'structural' ? [{ id: 'structural_loss', ceiling: 'Pass', why: 'Each sale or each customer loses money: a structural loss, not a stage.' }] : []),
    ...(conf.overall.level === 'Low' ? [{ id: 'low_confidence_gate', ceiling: 'Test first', why: `Overall confidence is Low (${conf.overall.weakestLink}), so the result is not firm enough to Invest.` }] : []),
  ]
  const floor = ceilings.reduce((m, c) => lower(m, c.ceiling), 'Invest')

  // asymmetry softener: a Pass from a thin tally, on a right-skewed result with real survival, is Test first (lesson 4)
  let softened = false
  if (voted === 'Pass' && sk?.rightSkewed && (num(ctx.results?.survival_3y) ?? 0) >= 0.4 && rank(floor) >= rank('Test first')) { voted = 'Test first'; softened = true }

  const decision = lower(voted, floor)
  const binder = ceilings.find((c) => c.ceiling === decision && rank(c.ceiling) < rank(voted))
  const bindingRule = binder ? `Capped by a hard rule: ${binder.why}` : softened ? 'The weighted votes said Pass, but the result is right-skewed with real survival, so it is Test first.' : `Decided by the weighted votes (${decision}).`

  const tally = weighed.map(({ v, w, notes }) => ({ voter: NAMES[v.id], id: v.id, stance: v.stance, confidence: v.confidence, weight: round(w, 2), shareOfWeight: round(w / total, 2), reasons: v.reasons, receipts: v.receipts, notes }))
  const dissent = tally.filter((t) => t.stance !== decision).map((t) => ({ voter: t.voter, stance: t.stance, direction: rank(t.stance) > rank(decision) ? 'more optimistic: held back' : 'more cautious', reasons: t.reasons }))
  const ex = council?.executioner

  return {
    decision,
    bindingRule,
    summary: `${decision}. ${bindingRule} Weight behind each stance: ${VERDICTS.map((s) => `${s} ${pct(byStance[s])}`).join(', ')}.`,
    votes: { tally, weightByStance: byStance, abstained, method: `Each vote counts base weight x confidence (Low ${CONF.Low}, Medium ${CONF.Medium}, High ${CONF.High}). The tally is a weighted mean of Pass (-1), Test first (0) and Invest (+1): above +${BAND} is Invest, at or below -${BAND} is Pass. Ties go to the cautious side.` },
    constraints: [...ceilings.map((c) => ({ ...c, applied: rank(c.ceiling) < rank(voted) })), ...(softened ? [{ id: 'asymmetry_softener', applied: true, why: 'Pass moved to Test first: right-skewed result with survival of at least 40%.' }] : [])],
    dissent,
    mistakeAudit: mistakeAudit(ctx, { council, committee }, unit, sk, voters),
    locationChecks: locationChecks(ctx),
    prediction: prediction(ctx, unit, sk),
    whatWouldProveThisWrong: [
      ...(ex?.killTest ? [{ signal: ex.killTest, killLine: ex.killLine }] : []),
      ...(committee?.question_you_cant_answer ? [{ signal: 'The question the evidence cannot answer', killLine: committee.question_you_cant_answer }] : []),
    ],
    confidence: { overall: conf.overall, dimensions: conf.dimensions.map(({ id, title, level, because }) => ({ id, title, level, because })), whatWouldRaiseIt: conf.whatWouldRaiseIt, notAssessed: conf.notAssessed },
    limits: [...conf.limits, 'The weights and thresholds of this decision engine are our calibration choices, shown above, not measured.', 'The lenses come from one author\'s reading of famous investing mistakes; they sharpen judgement and prove nothing.'],
    source: 'Lenses adapted from Rubén Domínguez Ibar, "These Famous VC Mistakes Still Teach the Best Investing Lessons" (Oct 2026).',
  }
}
