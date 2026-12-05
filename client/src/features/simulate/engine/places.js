/*
 * Places: where a business launches and where it expands (design: docs/superpowers/specs/2026-12-05-location-and-expansion-design.md).
 *
 * The founder's assumption sheet describes the LAUNCH place. An expansion place gets the launch place's drawn values times
 * factor[expansion] / factor[launch] for each factor below, so an optimistic future is optimistic everywhere: it is the same
 * business. Factors are against a metro (metro = 1). The canonical table, with sources, is
 * server/src/features/model/benchmarks/places.json; server/test/places.test.js checks that this copy matches it.
 * A place may carry its own `factors` (the founder's edit, or the AI's suggestion for a named town), clamped to 0.5x to 2x of
 * its type's value, and its own `market` (reachable customers) when the founder knows it.
 */

export const PLACE_TYPES = ['rural', 'town', 'tier2', 'metro']
export const MAX_EXPANSIONS = 3
const H = 36

export const PLACE_LABELS = { metro: 'Metro', tier2: 'Tier-2 city', town: 'Small town', rural: 'Village or rural' }

/** factor -> { label, values by type, sourced: true if a published figure backs at least part of it } */
export const PLACE_FACTORS = {
  price: { label: 'Price buyers accept', values: { metro: 1, tier2: 0.85, town: 0.75, rural: 0.6 }, sourced: true },
  fixedCosts: { label: 'Rent and wages', values: { metro: 1, tier2: 0.7, town: 0.55, rural: 0.45 }, sourced: true },
  unitCost: { label: 'Cost to make or deliver one unit', values: { metro: 1, tier2: 0.95, town: 0.9, rural: 0.9 }, sourced: false },
  cac: { label: 'Cost to win a customer', values: { metro: 1, tier2: 0.8, town: 0.6, rural: 0.5 }, sourced: false },
  referral: { label: 'Word of mouth', values: { metro: 1, tier2: 1.1, town: 1.3, rural: 1.4 }, sourced: false },
  marketSize: { label: 'Reachable customers', values: { metro: 1, tier2: 0.3, town: 0.08, rural: 0.03 }, sourced: false },
}
export const FACTOR_KEYS = Object.keys(PLACE_FACTORS)

const num = (x, d) => (x !== null && x !== '' && Number.isFinite(Number(x)) ? Number(x) : d)
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
const typeOf = (t) => (PLACE_TYPES.includes(t) ? t : null)

/** A place's own factors: its type's values, with any edit clamped to 0.5x..2x of the type value. */
function cleanFactors(type, f = {}) {
  const out = {}
  for (const k of FACTOR_KEYS) {
    const base = PLACE_FACTORS[k].values[type]
    if (f[k] !== undefined && Number.isFinite(Number(f[k]))) out[k] = clamp(Number(f[k]), base * 0.5, base * 2)
  }
  return out
}

/** The factor value for a place (its own edit, else its type's). */
export const factorOf = (place, k) => place.factors?.[k] ?? PLACE_FACTORS[k].values[place.type]

/** How a value at `from` changes at `to`: factor(to) / factor(from). */
export const ratio = (from, to, k) => factorOf(to, k) / factorOf(from, k)

/**
 * A location as the engine runs it, or null when there is no launch place (then nothing changes anywhere).
 * Months are whole and inside 1..36 (a month past 36 means the place never opens), at most three expansions, unknown types dropped.
 */
export function normalizeLocation(loc) {
  if (!loc || typeof loc !== 'object') return null
  const lt = typeOf(loc.launch?.type)
  if (!lt) return null
  const launch = { id: 'launch', name: String(loc.launch.name ?? '').slice(0, 60), type: lt, factors: cleanFactors(lt, loc.launch.factors) }
  const expansions = (Array.isArray(loc.expansions) ? loc.expansions : [])
    .filter((e) => e && typeOf(e.type))
    .slice(0, MAX_EXPANSIONS)
    .map((e, i) => {
      const s = e.start ?? {}
      const start = s.kind === 'afterProfit'
        ? { kind: 'afterProfit', months: clamp(Math.round(num(s.months, 3)), 1, 12) }
        : { kind: 'month', month: Math.max(1, Math.round(num(s.month, 12))) } // past 36: never opens
      return {
        id: String(e.id ?? `place${i + 1}`),
        name: String(e.name ?? '').slice(0, 60),
        type: e.type,
        start,
        setupCost: Math.max(0, num(e.setupCost, 0)),
        marketing: Math.max(0, num(e.marketing, 0)),
        market: e.market === undefined || e.market === null || e.market === '' ? null : Math.max(0, num(e.market, 0)),
        factors: cleanFactors(e.type, e.factors),
      }
    })
  const t = loc.target
  const target = t && ['places', 'revenue', 'customers'].includes(t.kind) && num(t.value, 0) > 0
    ? { kind: t.kind, value: num(t.value, 0), by: clamp(Math.round(num(t.by, H)), 1, H) }
    : null
  return { launch, expansions, target }
}
