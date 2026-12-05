/*
 * The `location` block the agents and the decision engine read (server: validate.js keeps it, place.js locationChecks reads it).
 * Figures only from the venture and the engine's results; nothing here is estimated.
 */
import { PLACE_LABELS, normalizeLocation } from '../simulate/engine/places.js'

const TRIAL_SHARE = 0.3 // the engine's default share of a market that tries a new business (run.js DEFAULT_TRIAL_SHARE)
const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null)

/** Active customers needed to cover fixed costs and marketing at likely values; null when each customer loses money. */
export function breakevenCustomers(venture) {
  const A = (k, d = 0) => venture.assumptions.find((a) => a.key === k)?.likely ?? d
  const price = A('price') * (venture.levers?.priceMult ?? 1)
  const contribution = A('ordersPerCustomer', 1) * (price * (1 - A('platformFee')) - A('unitCost'))
  return contribution > 0 ? (A('fixedCosts') + (venture.levers?.marketing ?? 0)) / contribution : null
}

export function locationContext(venture, results) {
  const loc = normalizeLocation(venture.location)
  if (!loc) return null
  const mc = results?.mc ?? {}
  const placeResult = (id) => mc.places?.find((p) => p.id === id)
  const market = venture.assumptions.find((a) => a.key === 'marketSize')?.likely
  return {
    launch: { name: loc.launch.name, type: loc.launch.type, label: PLACE_LABELS[loc.launch.type] },
    expansions: loc.expansions.map((e) => ({
      name: e.name, type: e.type, label: PLACE_LABELS[e.type],
      opens: e.start.kind === 'month' ? `month ${e.start.month}` : `after ${e.start.months} profitable months in a row`,
      opens_month: e.start.kind === 'month' ? e.start.month : null,
      setup_cost_inr: e.setupCost, marketing_inr_per_month: e.marketing,
      opened_share: r2(placeResult(e.id)?.openedShare), median_open_month: placeResult(e.id)?.medianOpen ?? null,
    })),
    target: loc.target ? { kind: loc.target.kind, value: loc.target.value, by_month: loc.target.by, chance: r2(mc.target?.share), median_month: mc.target?.medianMonth ?? null } : null,
    break_even_median_month: mc.medianBreakEven ?? null,
    launch_market_customers: Number.isFinite(market) ? Math.round(market * TRIAL_SHARE) : null,
    breakeven_customers: (() => { const b = breakevenCustomers(venture); return b === null ? null : Math.round(b) })(),
  }
}
