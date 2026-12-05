/*
 * One run of the business: 36 monthly steps (v2 plan, page 13).
 *   F(t)      Bass adoption curve:  (1 - e^-(p+q)t) / (1 + (q/p) e^-(p+q)t),  default p = 0.03, q = 0.38
 *   adopters  reachableMarket x trialShare x (F(t) - F(t-1))
 *   CAC       costPerVisitor / conversion
 *   new       min(adopters, marketingSpend / CAC + organic) x price demand factor x shock and scenario demand, then capped by capacity
 *   active    active x (1 - churn) + new
 *   revenue   active x ordersPerCustomer x aov x priceMultiplier x (1 - commission)
 *   costs     variable + fixed + marketing
 *   cash      cash + revenue - costs + funding due this month
 * A run FAILS the first month cash is below zero and the money arriving within the next BRIDGE_MONTHS (funding due plus
 * receivables still to be collected) does not cover the hole. A promise of money years away keeps nobody alive: before this
 * rule a ₹1 funding event at month 35 meant no run could ever fail, and a delayed round never hurt. It stays failed: after
 * that the business is dead (no customers, no revenue, no costs, cash frozen), so a failed run can never recover.
 * Customers can never exceed the reachable market: each person is acquired once (or, with bass.replenish, the active base
 * stays inside the market), however many demand multipliers stack up.
 * Break-even is the first month of three in a row with revenue >= costs.
 */
import { economics, valuesOf } from './economics.js'
import { demandAt } from './vanwestendorp.js'
import { firedShocks, fundingDelay, modifiersAt } from './shocks.js'
import { ratio } from './places.js'

export const DEFAULT_BASS = { p: 0.03, q: 0.38 }
const DEFAULT_TRIAL_SHARE = 0.3 // our calibration choice when no buyer panel exists; the panel's trialShare replaces it
const DEFAULT_ELASTICITY = 1.5
/** Months a business can run below zero (unpaid bills, a short bridge) while money it is owed or promised arrives. */
export const BRIDGE_MONTHS = 3

export function bassF(t, p, q) {
  if (t <= 0) return 0
  const e = Math.exp(-(p + q) * t)
  return (1 - e) / (1 + (q / p) * e)
}

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))

/**
 * @param model  a BusinessModel
 * @param draws  one raw value per assumption key (in the assumption's own unit)
 * @param ctx    { shocks, scenario, policy } with policy = { price?, marketingMultiplier?, extraFunding?: [{ amount, month }] }
 */
export function runOne(model, draws, ctx = {}) {
  const H = model.horizonMonths ?? 36
  const v = valuesOf(model, draws)
  const eco = economics(v, model.template)
  const shocks = ctx.shocks ?? model.shocks ?? []
  const scenario = ctx.scenario ?? model.scenario ?? 'base'
  const pol = ctx.policy ?? {}
  const { p, q } = model.bass ?? DEFAULT_BASS

  const aovLikely = model.assumptions.find((a) => a.key === 'aov')?.likely ?? v.aov
  const rawMult = pol.price ? pol.price / aovLikely : pol.priceMultiplier ?? 1
  const priceMult = Number.isFinite(rawMult) && rawMult > 0 ? rawMult : 1 // a zero, negative or missing price is ignored, not simulated
  const demandPrice = demandAt(model.panel, model.elasticity ?? DEFAULT_ELASTICITY, priceMult, aovLikely * priceMult)
  const marketing = model.marketing.monthlySpend * (pol.marketingMultiplier ?? 1)
  // optional: each extra rupee of marketing reaches a slightly less likely buyer (CAC x (spend / refSpend)^0.4)
  const spendDrag = model.marketing.refSpend && marketing > 0 ? (marketing / model.marketing.refSpend) ** 0.4 : 1
  const trial = model.panel?.status === 'ok' && Number.isFinite(model.panel.trialShare) ? model.panel.trialShare : Number.isFinite(v.trialShare) ? v.trialShare : DEFAULT_TRIAL_SHARE
  // capacity: a `capacityMonthly` assumption (units a month, with a range) wins over the top-level units per day
  const capMonthly = Number.isFinite(v.capacityMonthly) ? v.capacityMonthly : model.capacity.unitsPerDay ? model.capacity.unitsPerDay * 30 : Infinity
  const capCustomers = capMonthly / eco.orders
  const lag = Math.round(v.salesCycle ?? 0)

  const delay = fundingDelay(shocks, scenario)
  const events = [...model.capital.funding.filter((f) => f.amount > 0), ...(pol.extraFunding ?? [])].map((f) => ({ amount: f.amount, month: f.month + delay }))
  let funded = events.filter((e) => e.month <= 0).reduce((s, e) => s + e.amount, 0) // outside money received so far
  let cash = model.capital.founderCash - eco.setup + funded

  const payLag = Math.max(0, Math.round(model.paymentLag ?? 0)) // months between a sale and its cash
  const receivables = Array(payLag).fill(0)
  const A = () => new Float64Array(H)
  const out = { cash: A(), revenue: A(), costs: A(), profit: A(), active: A(), newCustomers: A(), variable: A(), fixed: A(), marketing: A(), units: A(), demand: A(), funded: A() }
  const market = Math.max(0, v.reachableMarket ?? Infinity)
  let acquired = 0 // everyone ever won; without replenish nobody is won twice
  let active = 0, failedAt = null, negativeAt = null, breakEven = null, streak = 0, bottleneck = null
  // expansion places (model.location, normalised by places.js): each has its own customers, market, adoption clock and costs
  const loc = model.location
  const exp = (loc?.expansions ?? []).map((p) => {
    const r = (k) => ratio(loc.launch, p, k)
    return { p, r: { price: r('price'), fixedCosts: r('fixedCosts'), unitCost: r('unitCost'), cac: r('cac'), referral: r('referral') },
      market: p.market ?? market * r('marketSize'), active: 0, openedAt: null, revenue: new Float64Array(H) }
  })
  const launchRevenue = loc ? new Float64Array(H) : null
  let churnMax = v.churn, aovFactorMin = 1

  for (let t = 1; t <= H; t++) {
    const i = t - 1
    if (failedAt !== null) { out.cash[i] = cash; out.funded[i] = funded; continue } // dead: everything else stays zero

    const mods = modifiersAt(t, shocks, scenario, { model, aov: v.aov })
    const ts = t - lag
    const dF = ts >= 1 ? bassF(ts, p, q) - bassF(ts - 1, p, q) : 0
    const retainedPre = active * (1 - clamp(v.churn + mods.churnAdd, 0, 1))
    // the plan's formula counts each adopter once, so churned customers never return. With bass.replenish they rejoin the pool (an opt-in improvement).
    const adopters = (model.bass?.replenish ? Math.max(0, v.reachableMarket * trial - retainedPre) * (dF / Math.max(1 - bassF(ts - 1, p, q), 1e-9)) : v.reachableMarket * trial * dF)
    // CAC is costPerVisitor / conversion (the plan), unless the sheet carries a `cac` assumption directly
    const baseCac = Number.isFinite(v.cac) ? v.cac * mods.cpvMult : (model.marketing.costPerVisitor * mods.cpvMult) / clamp(v.conversion, 1e-6, 1)
    const cac = baseCac * mods.cacMult * spendDrag
    // optional `referral`: new customers a month per active customer, on top of what marketing and organic bring
    const bought = marketing / cac + eco.organic + (Number.isFinite(v.referral) ? v.referral * active : 0)
    // price, demand shocks and the scenario act on whichever limit binds: at a higher price, or in a slump, fewer of the people
    // who hear about it buy, and fewer of the visitors marketing pays for convert. Applied to the adopter pool alone they cost
    // nothing whenever the marketing budget was the limit (both fixtures): doubling the price meant 100% survival, and a slump,
    // a festive season or a boom's extra demand changed nothing.
    const wanted = Math.min(adopters, bought) * demandPrice * mods.demandMult
    const churn = clamp(v.churn + mods.churnAdd, 0, 1)
    const retained = active * (1 - churn)
    const room = Math.max(0, capCustomers - retained)
    const marketRoom = Math.max(0, model.bass?.replenish ? market - retained : market - acquired)
    const added = Math.min(wanted, room, marketRoom)
    acquired += added
    if (!bottleneck) {
      if (wanted > room + 1e-9) bottleneck = { limit: 'capacity', month: t }
      else if (bought < adopters - 1e-9) bottleneck = { limit: 'marketing', month: t }
    }
    active = retained + added

    const demand = active * eco.orders * mods.unitsMult
    const units = Math.min(demand, capMonthly)
    const price = v.aov * mods.aovMult * priceMult // what a buyer actually pays this month
    const revenue = units * price * (1 - clamp(eco.commission + mods.commissionAdd, 0, 1)) * eco.keep
    // goods and shipping cost the same whatever the price; payment fees follow the price actually charged
    const variable = units * eco.variable * mods.varMult + units * price * eco.feePct
    const fixed = eco.fixed * (mods.fixedMult ?? 1) + (mods.oneOffCost ?? 0) // a custom shock can raise fixed costs or add a one-off bill
    let costs = variable + fixed + marketing
    let revenueAll = revenue, variableAll = variable, fixedAll = fixed, marketingAll = marketing, activeAll = active, unitsAll = units, demandAll = demand
    if (launchRevenue) launchRevenue[i] = revenue
    for (const e of exp) {
      if (e.openedAt === null) {
        const s = e.p.start
        // after profit: N profitable months in a row (as of last month) AND cash for the setup plus BRIDGE_MONTHS of the new
        // place's running costs; paying the setup with the last rupee killed the company the month the place opened
        const cushion = e.p.setupCost + BRIDGE_MONTHS * (eco.fixed * e.r.fixedCosts + e.p.marketing)
        const due = s.kind === 'month' ? t === s.month : streak >= s.months && cash >= cushion
        if (!due) continue
        e.openedAt = t
        fixedAll += e.p.setupCost
      }
      const tsP = t - e.openedAt + 1
      const dFP = bassF(tsP, p, q) - bassF(tsP - 1, p, q)
      const churnP = clamp(v.churn + mods.churnAdd, 0, 1)
      const retainedP = e.active * (1 - churnP)
      const adoptersP = Math.max(0, e.market * trial - retainedP) * (dFP / Math.max(1 - bassF(tsP - 1, p, q), 1e-9))
      const boughtP = e.p.marketing / (cac * e.r.cac) + (Number.isFinite(v.referral) ? v.referral * e.r.referral * e.active : 0)
      const wantedP = Math.min(adoptersP, boughtP) * demandPrice * mods.demandMult
      const addedP = Math.min(wantedP, Math.max(0, capCustomers - retainedP), Math.max(0, e.market - retainedP))
      e.active = retainedP + addedP
      const demandP = e.active * eco.orders * mods.unitsMult
      const unitsP = Math.min(demandP, capMonthly) // each place is its own outlet with the launch place's capacity
      const priceP = v.aov * mods.aovMult * priceMult * e.r.price
      const revenueP = unitsP * priceP * (1 - clamp(eco.commission + mods.commissionAdd, 0, 1)) * eco.keep
      const variableP = unitsP * eco.variable * e.r.unitCost * mods.varMult + unitsP * priceP * eco.feePct
      const fixedP = eco.fixed * e.r.fixedCosts * (mods.fixedMult ?? 1)
      e.revenue[i] = revenueP
      revenueAll += revenueP; variableAll += variableP; fixedAll += fixedP; marketingAll += e.p.marketing
      activeAll += e.active; unitsAll += unitsP; demandAll += demandP
    }
    if (exp.length) costs = variableAll + fixedAll + marketingAll
    const due = events.filter((e) => e.month === t).reduce((s, e) => s + e.amount, 0)
    receivables.push(revenueAll)
    cash += receivables.shift() - costs + due
    funded += due
    out.funded[i] = funded

    out.cash[i] = cash; out.revenue[i] = revenueAll; out.costs[i] = costs; out.profit[i] = revenueAll - costs
    out.active[i] = activeAll; out.newCustomers[i] = added; out.variable[i] = variableAll; out.fixed[i] = fixedAll; out.marketing[i] = marketingAll; out.units[i] = unitsAll; out.demand[i] = demandAll
    churnMax = Math.max(churnMax, churn)
    aovFactorMin = Math.min(aovFactorMin, mods.aovMult)

    if (cash < 0 && negativeAt === null) negativeAt = t
    const incoming = cash < 0 ? events.filter((e) => e.month > t && e.month <= t + BRIDGE_MONTHS).reduce((s, e) => s + e.amount, 0) + receivables.slice(0, BRIDGE_MONTHS).reduce((s, x) => s + x, 0) : 0
    if (cash < 0 && cash + incoming < 0) {
      failedAt = t
      if (!bottleneck) bottleneck = { limit: 'cash', month: t }
      continue
    }
    streak = revenueAll >= costs ? streak + 1 : 0
    if (streak === 3 && breakEven === null) breakEven = t - 2
  }

  const places = loc ? { places: [{ id: 'launch', openedAt: 1, revenue: launchRevenue }, ...exp.map((e) => ({ id: e.p.id, openedAt: e.openedAt, revenue: e.revenue }))] } : {}
  return { ...out, ...places, failedAt, negativeAt, breakEven, bottleneck, shockFired: firedShocks(shocks, H), churnBase: v.churn, churnMax, aovFactorMin }
}
