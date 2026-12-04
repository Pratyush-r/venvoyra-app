/*
 * F8 · the customer panel. Synthetic: a first read, not real demand.
 *   1. profiles with weights come from the council's Customer Microscope; code allocates the seats by weight
 *   2. code builds each individual inside the profile's sourced ranges with a seeded generator: no AI invents a person.
 *      With an order_value range, spend is orders x price per order (clamped to monthly_spend), so the typical price stays real
 *   3. a fast model interviews each person in two steps: the four Van Westendorp questions with NO price shown,
 *      then "would you buy at the founder's price?"
 *   4. code drops out-of-order answers and answers far outside the person's own spending; too few valid answers skips the panel
 *   5. code computes the price range, optimal price and a demand multiplier per price
 * Calibration choices (stated on screen, not measured): the spending check (the bargain price at least 0.05x and the
 * too-expensive price at most 5x of what the person pays per purchase today), the 75% valid-answer floor, the trial discount.
 * The lower bound is on the bargain price, not on "too cheap": a buyer paying Rs 4,000 for one tool can rightly call
 * Rs 500 suspiciously cheap for another, and the 0.2x bound on "too cheap" dropped those sensible answers (Dec 2026 live runs).
 */
import { audienceLibrary, isSourced } from './audiences.js'
import { panelStep1, panelStep2 } from './schemas.js'
import { AgentError, clamp, round } from './validate.js'
import { PROMPT_VERSION } from './run.js'
import { PANEL_PERSONA, PANEL_STEP1, PANEL_STEP2 } from './prompts.js'

export const PANEL_LABEL = 'Synthetic panel: a first read, not real demand.'
const SEATS = { kitchen: 20, d2c: 20, saas: 12 } // B2B intent from synthetic buyers is less reliable: fewer seats, stronger discount
const DISCOUNT = { kitchen: 0.5, d2c: 0.5, saas: 0.3 }
const MIN_VALID = 0.75
const CONCURRENCY = 3 // 6 at once slowed Vertex calls from ~3 s to 20-55 s and timed some out (Dec 2026 live runs)
const RETRIES = 1 // one more try for an interview whose model call failed (a timeout), never for a bad answer

// ── seeded generator (mulberry32), same family as the simulation engine ──
export function rng(seed = 7) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Largest-remainder allocation: seats always sum to exactly `seats`. */
export function allocateSeats(profiles, seats) {
  const total = profiles.reduce((s, p) => s + p.weight, 0)
  const raw = profiles.map((p) => ({ id: p.id, exact: (p.weight / total) * seats }))
  const out = Object.fromEntries(raw.map((r) => [r.id, Math.floor(r.exact)]))
  let left = seats - Object.values(out).reduce((s, n) => s + n, 0)
  for (const r of [...raw].sort((a, b) => (b.exact % 1) - (a.exact % 1))) {
    if (left <= 0) break
    out[r.id]++
    left--
  }
  return out
}

/**
 * Individuals vary income, spend and frequency inside the profile's ranges. With an order_value range, a person draws a
 * price per purchase and a frequency, and spend follows from them (clamped to monthly_spend, frequency then recomputed),
 * so spend, frequency and typical price always agree. Without one, spend and frequency are drawn independently.
 */
export function buildIndividuals(profile, n, rand) {
  const between = ([lo, hi]) => lo + rand() * (hi - lo)
  const clampTo = (x, r) => (r ? Math.min(Math.max(x, r[0]), r[1]) : x)
  return Array.from({ length: n }, (_, i) => {
    let monthly_spend, purchase_frequency, typical
    if (profile.order_value) {
      typical = Math.round(between(profile.order_value))
      const freq = between(profile.purchase_frequency)
      monthly_spend = Math.round(clampTo(typical * freq, profile.monthly_spend))
      purchase_frequency = round(clamp(monthly_spend / typical, profile.purchase_frequency[0], profile.purchase_frequency[1]), 1)
    } else {
      monthly_spend = Math.round(between(profile.monthly_spend))
      purchase_frequency = round(between(profile.purchase_frequency), 1)
    }
    return {
      id: `${profile.id}-${i + 1}`,
      profile_id: profile.id,
      label: `${profile.name} #${i + 1}`,
      income_inr_per_month: Math.round(between(profile.income)),
      category_spend_inr_per_month: monthly_spend,
      purchases_per_month: purchase_frequency,
      typical_price_inr: typical ?? Math.max(1, Math.round(monthly_spend / Math.max(purchase_frequency, 0.1))),
      current_alternative: profile.current_alternative ?? null,
      pays_today_inr: profile.pays_today ?? null,
      price_sensitivity: profile.price_sensitivity ?? null,
    }
  })
}

// ── interviews ──
const cache = new Map() // same person + same price + same prompt version: same answer (also saves free-tier calls)

async function interviewOne(person, ctx, price, complete) {
  const product = { description: ctx.idea.pitch, category: ctx.idea.type, unit: ctx.idea.unit, city: ctx.idea.city }
  const key = JSON.stringify([PROMPT_VERSION, person, product, price])
  if (cache.has(key)) return cache.get(key)
  const traits = { ...person }
  delete traits.label
  const q1 = { person: traits, product, ...PANEL_STEP1, reply_shape: { tooCheap: 0, cheap: 0, expensive: 0, tooExpensive: 0 } }
  const m1 = [{ role: 'user', content: JSON.stringify(q1) }]
  const r1 = await complete({ task: 'panel', system: PANEL_PERSONA, messages: m1, maxTokens: 200, temperature: 0 })
  const s1 = panelStep1.safeParse(r1.data)
  if (!s1.success) return null
  const q2 = { price_inr: Math.round(price), question: PANEL_STEP2, reply_shape: { would_buy: true, first_month_orders: 0, reason: '', would_change_mind: '' } }
  const r2 = await complete({ task: 'panel', system: PANEL_PERSONA, messages: [...m1, { role: 'assistant', content: JSON.stringify(s1.data) }, { role: 'user', content: JSON.stringify(q2) }], maxTokens: 250, temperature: 0 })
  const s2 = panelStep2.safeParse(r2.data)
  if (!s2.success) return null
  const out = { person, answers: s1.data, buy: { ...s2.data, first_month_orders: s2.data.would_buy ? clamp(s2.data.first_month_orders, 0, 60) : 0 } }
  if (cache.size > 500) cache.clear()
  cache.set(key, out)
  return out
}

export const SPEND_CHECK = { bargainMin: 0.05, tooExpensiveMax: 5 }
/** Out-of-order answers and answers far outside the person's own spending are dropped (see SPEND_CHECK). */
export function answersAreValid(a, typicalPrice) {
  const v = [a.tooCheap, a.cheap, a.expensive, a.tooExpensive]
  if (v.some((x) => !(x > 0))) return false
  if (!(a.tooCheap < a.cheap && a.cheap < a.expensive && a.expensive < a.tooExpensive)) return false
  return a.cheap >= typicalPrice * SPEND_CHECK.bargainMin && a.tooExpensive <= typicalPrice * SPEND_CHECK.tooExpensiveMax
}

async function pool(items, size, fn) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = null
      for (let attempt = 0; attempt <= RETRIES; attempt++) {
        try { out[i] = await fn(items[i]); break } catch { /* a failed call: try once more, then leave the seat empty */ }
      }
    }
  }))
  return out
}

// ── Van Westendorp: pure maths (same as client/src/lib/sim/next.js) ──
export function vanWestendorp(answers) {
  const all = answers.flatMap((a) => [a.tooCheap, a.cheap, a.expensive, a.tooExpensive])
  const lo = Math.min(...all) * 0.9, hi = Math.max(...all) * 1.05
  const n = answers.length, steps = 80
  const grid = Array.from({ length: steps + 1 }, (_, i) => lo + ((hi - lo) * i) / steps)
  const share = (f) => grid.map((p) => answers.filter((a) => f(a, p)).length / n)
  const curves = {
    tooCheap: share((a, p) => a.tooCheap >= p),
    cheap: share((a, p) => a.cheap >= p),
    expensive: share((a, p) => a.expensive <= p),
    tooExpensive: share((a, p) => a.tooExpensive <= p),
  }
  curves.notCheap = curves.cheap.map((x) => 1 - x)
  curves.notExpensive = curves.expensive.map((x) => 1 - x)
  const cross = (a, b) => {
    for (let i = 0; i < grid.length; i++) {
      const d = a[i] - b[i]
      if (d === 0) {
        let j = i
        while (j + 1 < grid.length && a[j + 1] - b[j + 1] === 0) j++
        return (grid[i] + grid[j]) / 2
      }
      if (i && (a[i - 1] - b[i - 1]) * d < 0) {
        const d0 = a[i - 1] - b[i - 1]
        return grid[i - 1] + (grid[i] - grid[i - 1]) * (d0 / (d0 - d))
      }
    }
    return null
  }
  return { pmc: cross(curves.tooCheap, curves.notCheap), pme: cross(curves.tooExpensive, curves.notExpensive), opp: cross(curves.tooCheap, curves.tooExpensive), ipp: cross(curves.cheap, curves.expensive) }
}

/** Share of the panel still willing at price p: fully willing up to their "expensive" price, falling to none at "too expensive". */
export function willingAt(answers, p) {
  const one = (a) => (p <= a.expensive ? 1 : p >= a.tooExpensive ? 0 : (a.tooExpensive - p) / (a.tooExpensive - a.expensive))
  return answers.reduce((s, a) => s + one(a), 0) / answers.length
}

/** Demand relative to the founder's own price, over prices from 0.6x to 1.6x of it. */
export function demandMultipliers(answers, founderPrice) {
  const base = willingAt(answers, founderPrice)
  if (base <= 0) return []
  return Array.from({ length: 11 }, (_, i) => 0.6 + i * 0.1).map((r) => {
    const price = Math.round(founderPrice * r)
    return { price, multiplier: round(clamp(willingAt(answers, price) / base, 0, 3), 2) }
  })
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null }
const skipped = (note) => ({ status: 'skipped', note, label: PANEL_LABEL })

/** Why no profile could seat a buyer, naming the profiles: unknown ids, unsourced ones, or an empty library. */
function noProfilesNote(wanted, lib, template) {
  const fix = `Fill server/src/features/model/audiences/${template ?? '<template>'}.json from sources.`
  if (!lib.some(isSourced)) return `The audience profiles for this template have no sourced values yet, so the panel was skipped. ${fix}`
  const unknown = wanted.filter((w) => !lib.some((p) => p.id === w.id)).map((w) => w.id)
  const unsourced = wanted.map((w) => lib.find((p) => p.id === w.id)).filter((p) => p && !isSourced(p)).map((p) => p.name)
  const parts = [unknown.length && `not in the ${template} library: ${unknown.join(', ')}`, unsourced.length && `no sourced values yet: ${unsourced.join(', ')}`].filter(Boolean)
  return `None of the chosen audience profiles can seat a buyer (${parts.join('; ') || 'all weights are zero'}), so the panel was skipped. ${fix}`
}

/**
 * Runs the panel. `profiles` are the Customer Microscope's picks [{id, weight}]; `library` defaults to the template's audience files.
 * Returns { status: 'ok' | 'skipped', ... }. A skipped panel always says why.
 */
export async function runPanel(ctx, price, { template, complete, profiles, library, seed = 7, seats }) {
  if (!(price > 0)) throw new AgentError('A price above zero is needed to run the panel.', 400)
  const lib = library ?? audienceLibrary(template)
  const wanted = profiles?.length ? profiles : lib.map((p) => ({ id: p.id, weight: 1 }))
  const chosen = wanted.map((w) => ({ ...w, profile: lib.find((p) => p.id === w.id) })).filter((w) => w.profile && isSourced(w.profile) && w.weight > 0)
  if (!chosen.length) return skipped(noProfilesNote(wanted, lib, template))

  const total = seats ?? SEATS[template] ?? 20
  const seatMap = allocateSeats(chosen, total)
  const rand = rng(seed)
  const people = chosen.flatMap((c) => buildIndividuals(c.profile, seatMap[c.id], rand))
  const results = await pool(people, CONCURRENCY, (p) => interviewOne(p, ctx, price, complete))

  const valid = results.filter((r) => r && answersAreValid(r.answers, r.person.typical_price_inr))
  const need = Math.ceil(total * MIN_VALID)
  if (valid.length < need) return skipped(`Only ${valid.length} of ${total} interviews passed the checks (${need} needed), so the panel was skipped.`)

  const answers = valid.map((r) => r.answers)
  const vw = vanWestendorp(answers)
  if ([vw.pmc, vw.opp, vw.pme].some((x) => x === null) || !(vw.pmc <= vw.pme)) return skipped('The panel answers did not produce a price range, so the panel was skipped.')

  const buyRate = valid.filter((r) => r.buy.would_buy).length / valid.length
  const discount = DISCOUNT[template] ?? 0.5
  const byProfile = chosen.map((c) => {
    const mine = valid.filter((r) => r.person.profile_id === c.id)
    if (!mine.length) return null
    const objection = mine.find((r) => !r.buy.would_buy)?.buy.reason ?? mine[0].buy.would_change_mind
    return { profile_id: c.id, name: c.profile.name, seats: seatMap[c.id], valid: mine.length, buyRate: round(mine.filter((r) => r.buy.would_buy).length / mine.length, 2), typicalAcceptableInr: Math.round(median(mine.map((r) => (r.answers.cheap + r.answers.expensive) / 2))), topObjection: objection }
  }).filter(Boolean)

  return {
    status: 'ok',
    label: PANEL_LABEL,
    seats: total,
    valid: valid.length,
    dropped: total - valid.length,
    founderPriceInr: Math.round(price),
    low: Math.round(vw.pmc),
    optimal: Math.round(vw.opp),
    high: Math.round(vw.pme),
    indifference: vw.ipp === null ? null : Math.round(vw.ipp),
    priceInsideRange: price >= vw.pmc && price <= vw.pme,
    buyRate: round(buyRate, 2),
    trialShare: round(buyRate * discount, 3), // weak prior for the share of the reachable market that would ever try it; tagged AI guess
    discount,
    demandMultipliers: demandMultipliers(answers, price),
    byProfile,
    quotes: valid.slice(0, 5).map((r) => ({ who: r.person.label, text: r.buy.reason })),
    source: 'ai_guess',
  }
}

/** For tests: forget cached interviews. */
export const clearPanelCache = () => cache.clear()
