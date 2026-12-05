/*
 * Custom shocks: a disaster (or a windfall) the founder describes in their own words.
 *
 * A custom shock is plain data, like the built-in ones in shocks.js: a window of months and a few factors. The engine runs it
 * on the same seeds as everything else, so "with" and "without" differ only by the shock. Words never reach the engine:
 *   text  ->  draft (AI on the server, or parseDisaster() below when there is no key)  ->  founder edits every field
 *         ->  normalizeCustom() clamps it  ->  modifiersAt() in shocks.js applies it month by month
 * The keyword reader is deliberately simple and says which words it matched; its factors are starting points, not estimates.
 */

export const HORIZON = 36

/**
 * Every field a custom shock can set. kind: mult = multiplier (1 changes nothing), points = added to a rate (0.05 = 5 points),
 * inr = rupees, months = a delay. `bad` is the direction that hurts: 'down' for a multiplier below 1, 'up' for one above.
 */
export const CUSTOM_FIELDS = [
  { key: 'demand', label: 'New customers', kind: 'mult', min: 0, max: 3, neutral: 1, bad: 'down' },
  { key: 'units', label: 'Orders from existing customers', kind: 'mult', min: 0, max: 3, neutral: 1, bad: 'down' },
  { key: 'aov', label: 'Price you can charge', kind: 'mult', min: 0.3, max: 1.5, neutral: 1, bad: 'down' },
  { key: 'varMult', label: 'Cost to make or deliver each unit', kind: 'mult', min: 0.5, max: 3, neutral: 1, bad: 'up' },
  { key: 'fixedMult', label: 'Fixed monthly costs (rent, salaries)', kind: 'mult', min: 0.5, max: 3, neutral: 1, bad: 'up' },
  { key: 'cpvMult', label: 'Cost to win a customer', kind: 'mult', min: 0.5, max: 4, neutral: 1, bad: 'up' },
  { key: 'churnAdd', label: 'Extra customers lost each month', kind: 'points', min: 0, max: 0.3, neutral: 0, bad: 'up' },
  { key: 'commissionAdd', label: 'Extra commission or tax on sales', kind: 'points', min: 0, max: 0.3, neutral: 0, bad: 'up' },
  { key: 'oneOffCost', label: 'One-off cost in the first month', kind: 'inr', min: 0, max: 100_000_000, neutral: 0, bad: 'up' },
  { key: 'fundingDelay', label: 'Outside funding arrives late by', kind: 'months', min: 0, max: 18, neutral: 0, bad: 'up' },
]
const FIELD = Object.fromEntries(CUSTOM_FIELDS.map((f) => [f.key, f]))

const num = (x, d) => (Number.isFinite(Number(x)) && x !== null && x !== '' ? Number(x) : d)
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))

/** Whether a field's value hurts (-1), helps (+1) or changes nothing (0). */
export function direction(key, value) {
  const f = FIELD[key]
  if (!f || value === f.neutral) return 0
  const up = value > f.neutral
  return (f.bad === 'up') === up ? -1 : 1
}

/**
 * A custom shock as the engine runs it: every field clamped to its range, months whole and inside the horizon,
 * `to` null for "to the end". Unknown keys are dropped. Never throws: rubbish in gives a shock that changes nothing.
 */
export function normalizeCustom(spec = {}) {
  const from = clamp(Math.round(num(spec.from, 6)), 1, HORIZON)
  const rawTo = spec.to === null || spec.to === undefined || spec.to === '' ? null : Math.round(num(spec.to, from))
  const to = rawTo === null || rawTo >= HORIZON ? null : clamp(rawTo, from, HORIZON)
  const out = {
    id: String(spec.id ?? 'custom'),
    custom: true,
    label: String(spec.label ?? '').trim().slice(0, 80) || 'Your own shock',
    text: String(spec.text ?? '').slice(0, 500),
    from,
    to,
  }
  for (const f of CUSTOM_FIELDS) {
    const v = clamp(num(spec[f.key], f.neutral), f.min, f.max)
    out[f.key] = f.kind === 'months' || f.kind === 'inr' ? Math.round(v) : v
  }
  const dirs = CUSTOM_FIELDS.map((f) => direction(f.key, out[f.key]))
  out.tone = dirs.includes(-1) ? (dirs.includes(1) ? 'mixed' : 'down') : dirs.includes(1) ? 'up' : 'none'
  return out
}

/** Is a custom shock active in month t? */
export const activeAt = (s, t) => t >= s.from && (s.to === null || s.to === undefined || t <= s.to)

/** One plain sentence per field that does something, for the stress-lab card. */
export function describeCustom(s) {
  const when = s.to === null ? `From month ${s.from} to the end` : s.to === s.from ? `Month ${s.from}` : `Months ${s.from} to ${s.to}`
  const parts = []
  for (const f of CUSTOM_FIELDS) {
    const v = s[f.key]
    if (v === f.neutral) continue
    if (f.kind === 'mult') parts.push(`${f.label.toLowerCase()} ${v > 1 ? '+' : '−'}${Math.round(Math.abs(v - 1) * 100)}%`)
    else if (f.kind === 'points') parts.push(`${f.label.toLowerCase()} +${Math.round(v * 1000) / 10} points`)
    else if (f.kind === 'inr') parts.push(`a one-off cost of ₹${v.toLocaleString('en-IN')}`)
    else parts.push(`funding ${v} month${v === 1 ? '' : 's'} late`)
  }
  return `${when}: ${parts.length ? parts.join(', ') : 'no change set yet'}.`
}

/* ── the keyword reader: used when the server has no AI key, or the AI fails ─────────────────────────────────────────── */

/**
 * Each rule: words that trigger it, the factors it suggests, how long it usually lasts (months; null = to the end),
 * and `oneOff` as a multiple of monthly fixed costs. Calibration choices, stated, and every one is editable before a run.
 */
const RULES = [
  { id: 'lockdown', words: /\b(lockdown|curfew|pandemic|covid|epidemic|shut ?down|section 144)\b/, set: { demand: 0.2, units: 0.3 }, months: 3, why: 'a lockdown stops most buying' },
  { id: 'disaster', words: /\b(flood|floods|flooding|cyclone|earthquake|fire|storm|landslide|heat ?wave|drought|tsunami|natural disaster)\b/, set: { demand: 0.4, units: 0.5 }, oneOff: 2, months: 2, why: 'a natural disaster cuts sales and costs money to repair' },
  { id: 'logistics', words: /\b(strikes?|truckers?|transport|logistics|courier|deliver(y|ies)|bandh|port|shipping|supply chain)\b/, set: { units: 0.5, demand: 0.7, varMult: 1.2 }, months: 2, why: 'deliveries stall and each one costs more' },
  { id: 'inputCost', words: /\b(inflation|fuel|petrol|diesel|raw materials?|ingredients?|commodity|shortage|supplier|vegetable|onion|tomato|packaging)\b/, set: { varMult: 1.25 }, months: 6, why: 'inputs cost more per unit' },
  { id: 'fixedCost', words: /\b(rent|lease|landlord|salar(y|ies)|wages?|minimum wage|electricity|power bill)\b/, set: { fixedMult: 1.2 }, months: null, why: 'fixed monthly costs rise' },
  { id: 'regulation', words: /\b(ban|banned|regulations?|licen[cs]e|fssai|permit|sealed|compliance|court|legal notice|raid)\b/, set: { demand: 0.5, units: 0.5 }, oneOff: 1, months: 2, why: 'a rule or a notice stops trading for a while and costs fees' },
  { id: 'tax', words: /\b(gst|tax|taxes|duty|cess|tariff)\b/, set: { commissionAdd: 0.05 }, months: null, why: 'a new tax takes a share of each sale' },
  { id: 'platformFee', words: /\b(commission|platform fee|swiggy|zomato|amazon|flipkart|meesho|marketplace fee)\b/, set: { commissionAdd: 0.05 }, months: null, why: 'the platform takes a bigger cut' },
  { id: 'delisted', words: /\b(delist(ed)?|suspend(ed)?|blocked|outage|app (is )?down|website (is )?down|account (banned|blocked))\b/, set: { demand: 0.3, units: 0.5 }, months: 2, why: 'the main channel goes dark' },
  { id: 'adCost', words: /\b(ads?|advertising|cpm|cpc|meta|instagram|google ads|algorithm|reach)\b/, set: { cpvMult: 1.6 }, months: 6, why: 'each customer costs more to reach' },
  { id: 'priceWar', words: /\b(price war|discount war|undercut|cheaper|slash(es|ed)? prices?|cuts? prices?)\b/, set: { aov: 0.85, churnAdd: 0.02 }, months: null, why: 'you match a lower price and lose some customers anyway' },
  { id: 'rival', words: /\b(competitors?|rivals?|new player|copycat|big brand|incumbent)\b/, set: { demand: 0.8, churnAdd: 0.01 }, months: null, why: 'a rival takes part of new demand' },
  { id: 'reputation', words: /\b(bad reviews?|scandal|food poisoning|recall|complaints?|boycott|pr crisis|negative press|lawsuit)\b/, set: { demand: 0.5, churnAdd: 0.05 }, months: 3, why: 'trust drops, fewer try you and more leave' },
  { id: 'people', words: /\b(co-?founder|chef|key (person|staff|employee)|staff|team|employees?)\b.*\b(quits?|leaves?|left|sick|resigns?|exits?)\b|\b(attrition|walkout)\b/, set: { units: 0.7, demand: 0.85 }, months: 3, why: 'you can serve fewer people while you replace them' },
  { id: 'fraud', words: /\b(theft|stolen|fraud|hack(ed)?|cyber ?attack|data breach|scam)\b/, set: { churnAdd: 0.03 }, oneOff: 1.5, months: 2, why: 'a direct loss, and some customers leave' },
  { id: 'funding', words: /\b(funding|investors?|vc|angel|loan|bank|grant|cheque|term sheet)\b.*\b(late|delay(ed)?|pulled|falls? through|withdrawn|rejected|stuck)\b/, set: { fundingDelay: 6 }, months: null, why: 'outside money arrives later' },
  { id: 'recession', words: /\b(recession|slowdown|layoffs?|downturn|unemployment|crash)\b/, set: { demand: 0.75, units: 0.85, cpvMult: 1.2 }, months: 12, why: 'people spend less and are harder to win' },
  { id: 'viral', words: /\b(viral|featured|celebrity|influencer|press|shark tank|award|trending)\b/, set: { demand: 2 }, months: 2, why: 'a burst of attention brings new buyers' },
  { id: 'festive', words: /\b(festival|festive|diwali|eid|christmas|wedding season|holiday season|ipl|world cup)\b/, set: { demand: 1.25, units: 1.25 }, months: 2, why: 'a busy season lifts demand' },
]

const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, a: 1, an: 1 }
const n = (s) => (s in WORDS ? WORDS[s] : Number(s))

/** "for 2 months", "3-month", "six weeks", "a year", "permanently". Returns months, null (to the end) or undefined (not said). */
function readDuration(t) {
  if (/\b(permanent(ly)?|forever|for good|from now on|to the end|indefinitely)\b/.test(t)) return null
  let m = t.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a|an)[ -](months?|weeks?|years?)\b/)
  if (!m) return undefined
  const k = n(m[1])
  if (m[2].startsWith('week')) return Math.max(1, Math.round(k / 4.3))
  if (m[2].startsWith('year')) return k * 12
  return k
}
/** "from month 4", "in month 9", "starting month 3", "after 6 months", "now", "next month". */
function readStart(t) {
  let m = t.match(/\b(?:from|in|starting(?: in| from)?|at|by)\s+month\s+(\d+)\b/) || t.match(/\bmonth\s+(\d+)\b/)
  if (m) return Number(m[1])
  m = t.match(/\b(?:after|in)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a)\s+months?\b/)
  if (m) return n(m[1]) + 1
  if (/\b(now|today|immediately|right away|this month|from launch|at launch)\b/.test(t)) return 1
  if (/\bnext month\b/.test(t)) return 2
  if (/\bnext year\b/.test(t)) return 13
  return undefined
}

/**
 * Reads a description into a draft custom shock. Deterministic: the same words always give the same draft.
 * @param text   what the founder typed
 * @param ctx    { fixedCosts? } monthly fixed costs in rupees, to size one-off costs
 * @returns { draft, matched: [{ id, why }], reasons: { field: why }, source: 'rules' }
 */
export function parseDisaster(text, { fixedCosts = 0 } = {}) {
  const t = String(text ?? '').toLowerCase()
  const draft = Object.fromEntries(CUSTOM_FIELDS.map((f) => [f.key, f.neutral]))
  const reasons = {}
  const matched = []
  let months
  for (const r of RULES) {
    if (!r.words.test(t)) continue
    matched.push({ id: r.id, why: r.why })
    for (const [k, v] of Object.entries(r.set)) {
      const f = FIELD[k]
      if (f.kind === 'mult') draft[k] *= v
      else if (f.kind === 'months') draft[k] = Math.max(draft[k], v)
      else draft[k] += v
      reasons[k] = reasons[k] ? `${reasons[k]}; ${r.why}` : r.why
    }
    if (r.oneOff && fixedCosts > 0) {
      draft.oneOffCost += Math.round(r.oneOff * fixedCosts)
      reasons.oneOffCost = reasons.oneOffCost ? `${reasons.oneOffCost}; ${r.why}` : `${r.why} (about ${r.oneOff} month${r.oneOff === 1 ? '' : 's'} of fixed costs)`
    }
    months = months === null || r.months === null ? null : Math.max(months ?? 0, r.months)
  }

  // a stated percentage sets the size of the one main effect, when the description triggered exactly one rule
  const pctMatch = t.match(/(\d+(?:\.\d+)?)\s*(%|percent|per cent)/)
  if (pctMatch && matched.length === 1) {
    const p = Number(pctMatch[1]) / 100
    const key = Object.keys(RULES.find((r) => r.id === matched[0].id).set)[0]
    const f = FIELD[key]
    if (f.kind === 'mult') draft[key] = f.bad === 'down' ? (matched[0].id === 'viral' || matched[0].id === 'festive' ? 1 + p : 1 - p) : 1 + p
    else if (f.kind === 'points') draft[key] = p
    reasons[key] = `you said ${pctMatch[1]}%`
  }

  const said = readDuration(t)
  if (said !== undefined) months = said
  const from = readStart(t) ?? 6
  const to = months === null ? null : from + (months ?? 3) - 1 // nothing said and nothing matched: three months

  const label = String(text ?? '').trim().replace(/\s+/g, ' ').slice(0, 60) || 'Your own shock'
  const shock = normalizeCustom({ ...draft, label, text, from, to })
  return { draft: shock, matched, reasons, source: 'rules' }
}
