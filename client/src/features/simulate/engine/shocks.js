/*
 * A shock changes assumptions from a given month onward (v2 plan, page 14). modifiersAt() folds every active shock and the
 * scenario into one set of multipliers for a month, so the monthly loop stays simple.
 * Demand shocks carry their own factors: `demand` multiplies the new customers won that month, `units` the orders each
 * active customer places. A shock with `to` is a window (from..to inclusive); without it, it lasts to the end of the run.
 * tone: 'down' hurts, 'up' helps. The factors are our calibration choices, stated on screen, not measured constants.
 */
import { scenarioOf } from './scenarios.js'
import { activeAt } from './custom.js'

/** Custom shocks (custom.js) travel in the same list as built-in ids, as objects already normalised by normalizeCustom(). */
const customsIn = (list) => list.filter((s) => s && typeof s === 'object' && s.custom)
const idsIn = (list) => list.filter((s) => typeof s === 'string')

export const SHOCKS = {
  priceWar: { id: 'priceWar', label: 'Competitor price war', from: 6, detail: 'Price falls 15% (or to the cheapest rival) and churn rises 3 points from month 6', competitor: true, tone: 'down' },
  supplyCost: { id: 'supplyCost', label: 'Supply cost +30%', from: 4, detail: 'Variable cost x 1.3 from month 4', tone: 'down' },
  fundingDelay: { id: 'fundingDelay', label: 'Funding delayed 6 months', from: 0, detail: 'Every funding month + 6', tone: 'down' },
  adCosts: { id: 'adCosts', label: 'Ad costs double', from: 3, detail: 'Cost per visitor x 2 from month 3', tone: 'down' },
  commissionRise: { id: 'commissionRise', label: 'Aggregator commission rises', from: 6, detail: 'Commission +5 points from month 6', tone: 'down' },
  // demand shocks: windows (or open-ended) with their own demand and order factors
  slump: { id: 'slump', label: 'Demand drops 30% for six months', from: 8, to: 13, demand: 0.7, units: 0.7, detail: 'Months 8 to 13: units sold and new customers x 0.7', tone: 'down' },
  festive: { id: 'festive', label: 'Festive season lifts demand 25%', from: 10, to: 11, demand: 1.25, units: 1.25, detail: 'Months 10 and 11: units sold and new customers x 1.25', tone: 'up' },
  viral: { id: 'viral', label: 'A viral moment doubles new customers', from: 6, to: 7, demand: 2, units: 1, detail: 'Months 6 and 7: a post, a press mention or an influencer; new customers x 2, existing ones order as before', tone: 'up' },
  rivalEntry: { id: 'rivalEntry', label: 'A new rival takes a fifth of new demand', from: 9, demand: 0.8, units: 1, detail: 'From month 9 to the end: new customers x 0.8. No price cut, unlike the price war', tone: 'down' },
  squeeze: { id: 'squeeze', label: 'Spending squeeze for a year', from: 12, to: 23, demand: 0.8, units: 0.85, detail: 'Months 12 to 23: new customers x 0.8 and each customer orders 15% less', tone: 'down' },
  channelLoss: { id: 'channelLoss', label: 'Main sales channel lost for three months', from: 5, to: 7, demand: 0.25, units: 0.5, detail: 'Months 5 to 7: delisted or down-ranked on the main platform; new customers x 0.25, orders x 0.5', tone: 'down' },
}

/** Price factor in a price war: -15% by default; if a rival price is known, match the cheapest rival, but never cut deeper than half. */
export function priceWarFactor(model, aov) {
  const rivals = (model.competitors ?? []).map((c) => c.price).filter((p) => p > 0)
  if (!rivals.length || !(aov > 0)) return 0.85
  return Math.min(0.85, Math.max(0.5, Math.min(...rivals) / aov))
}

export function modifiersAt(t, shockList, scenarioId, { model, aov }) {
  const sc = scenarioOf(scenarioId)
  const shockIds = idsIn(shockList)
  const on = (id) => shockIds.includes(id) && SHOCKS[id] && t >= SHOCKS[id].from && (SHOCKS[id].to === undefined || t <= SHOCKS[id].to)
  let demand = 1, units = 1
  for (const id of shockIds) {
    const s = SHOCKS[id]
    if (s && on(id) && s.demand !== undefined) { demand *= s.demand; units *= s.units ?? 1 }
  }
  const m = {
    aovMult: on('priceWar') ? priceWarFactor(model, aov) : 1,
    churnAdd: on('priceWar') ? 0.03 : 0,
    varMult: (on('supplyCost') ? 1.3 : 1) * sc.supply,
    cpvMult: on('adCosts') ? 2 : 1,
    commissionAdd: on('commissionRise') ? 0.05 : 0,
    demandMult: sc.demand * demand,
    unitsMult: units,
    cacMult: sc.cac,
    fixedMult: 1,
    oneOffCost: 0,
  }
  // custom shocks stack with everything else: multipliers multiply, added points add, a one-off cost lands in its first month
  for (const c of customsIn(shockList)) {
    if (!activeAt(c, t)) continue
    m.demandMult *= c.demand; m.unitsMult *= c.units; m.aovMult *= c.aov; m.varMult *= c.varMult
    m.fixedMult *= c.fixedMult; m.cpvMult *= c.cpvMult; m.churnAdd += c.churnAdd; m.commissionAdd += c.commissionAdd
    if (t === c.from) m.oneOffCost += c.oneOffCost
  }
  return m
}

/** Months added to every funding date. */
export const fundingDelay = (shockList, scenarioId) =>
  (shockList.includes('fundingDelay') ? 6 : 0) + customsIn(shockList).reduce((s, c) => s + c.fundingDelay, 0) + scenarioOf(scenarioId).fundingDelay

/** Shocks that actually take effect inside the horizon. */
export const firedShocks = (shockList, horizon) => [
  ...idsIn(shockList).filter((id) => SHOCKS[id] && SHOCKS[id].from <= horizon),
  ...customsIn(shockList).filter((c) => c.from <= horizon).map((c) => c.id),
]
