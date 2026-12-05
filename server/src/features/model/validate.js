// Small, dependency-free helpers. Everything a request sends, and everything an agent returns, passes through here or schemas.js.

/** 400 = the caller sent something wrong; 502 = the AI sent something unusable; 404 = unknown route target. */
export class AgentError extends Error {
  constructor(message, status = 502) {
    super(message)
    this.status = status
  }
}

/** Plain text, no control characters, bounded length. Anything that is not a string becomes ''. */
export const str = (v, max = 200) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '')

/** Finite number or null. Numeric strings are accepted; empty strings and booleans are not. */
export const num = (v) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) ? n : null
}

export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))
export const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d
export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** First `n` items of an array, mapped by `f`, with anything falsy dropped. Non-arrays give []. */
export const list = (v, n, f) => (Array.isArray(v) ? v.slice(0, n).map(f).filter(Boolean) : [])

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
/** Keys that are safe to copy from untrusted JSON. */
export const safeKey = (k) => typeof k === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k) && !UNSAFE.has(k)

/** Template ids. The v2 plan says local_b2c / d2c / b2b_saas; the client's sample ventures say kitchen / d2c / saas. Both work. */
const TEMPLATE_ALIASES = { kitchen: 'kitchen', local_b2c: 'kitchen', d2c: 'd2c', saas: 'saas', b2b_saas: 'saas' }
export const normTemplate = (t) => TEMPLATE_ALIASES[t] ?? null

/** The v2 plan's four outcome classes, lowest to highest. The client's older names map onto them. */
export const OUTCOME_CLASSES = ['Fragile', 'Unproven', 'Viable', 'Resilient']
/**
 * Client verdicts (client/src/lib/sim/next.js verdictOf) onto plan classes (plan p.15):
 *   Rethink (survival < 45%)        -> Fragile
 *   Risky   (survival 45% to 70%)   -> Viable if the Evidence Score is 40 or more, otherwise Unproven (the plan's rules
 *                                      for 40-70%; an unknown score counts as low). Never Fragile: that is under 40%.
 *   Unproven / Viable               -> same name (the client's thresholds are stricter, so this never flatters)
 */
export function toOutcomeClass(v, evidencePct = null) {
  if (OUTCOME_CLASSES.includes(v)) return v
  if (v === 'Rethink') return 'Fragile'
  if (v === 'Risky') return evidencePct !== null && evidencePct >= 40 ? 'Viable' : 'Unproven'
  return null
}

const MAX_CONTEXT_CHARS = 60_000

/**
 * The context every agent is grounded in: the client's aiContext() output plus outcome_class.
 * Rebuilt field by field, so extra or hostile fields never reach a prompt.
 */
export function cleanContext(body) {
  const c = body?.context ?? body?.input // `input` is what the Council screen sends today
  if (!isObj(c)) throw new AgentError('Send { "context": <aiContext> }.', 400)
  if (JSON.stringify(c).length > MAX_CONTEXT_CHARS) throw new AgentError('Context is too large.', 400)
  if (!isObj(c.idea) || !isObj(c.results)) throw new AgentError('context.idea and context.results are required.', 400)
  if (!Array.isArray(c.assumptions) || c.assumptions.length === 0 || c.assumptions.length > 40) throw new AgentError('context.assumptions must be a list of 1 to 40 items.', 400)
  const outcome = toOutcomeClass(str(c.outcome_class ?? c.engine_verdict, 20), num(c.results?.evidence_score_pct))
  if (!outcome) throw new AgentError(`context.outcome_class must be one of ${OUTCOME_CLASSES.join(', ')}.`, 400)

  const assumptions = c.assumptions.map((a) => {
    const low = num(a?.low), likely = num(a?.likely), high = num(a?.high)
    if (!safeKey(a?.key) || low === null || likely === null || high === null) throw new AgentError('Every assumption needs a key, low, likely and high.', 400)
    return { key: a.key, label: str(a.label, 80), unit: str(a.unit, 20), low, likely, high, source: str(a.source, 20) }
  })
  const results = {}
  for (const [k, v] of Object.entries(c.results).slice(0, 40)) if (safeKey(k)) results[k] = deepClean(v, 3)

  return {
    idea: { name: str(c.idea.name, 120), city: str(c.idea.city, 80), type: str(c.idea.type, 40), pitch: str(c.idea.pitch, 400), unit: str(c.idea.unit, 20) },
    decisions: isObj(c.decisions) ? deepClean(c.decisions, 2) : {},
    assumptions,
    results,
    competitors: list(c.competitors, 6, (x) => str(x?.name, 80) && { name: str(x.name, 80), note: str(x.note, 200) }),
    strategies: list(c.strategies, 8, (x) => str(x?.name, 80) && { name: str(x.name, 80), survival: num(x.survival) }),
    failure_causes: deepClean(c.failure_causes ?? [], 3),
    outcome_class: outcome,
    ...(isObj(c.location) ? { location: deepClean(c.location, 3) } : {}), // places and their results, built by the client
  }
}

export function deepClean(v, depth) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') return str(v, 120)
  if (v === null || typeof v === 'boolean') return v
  if (depth <= 0) return null
  if (Array.isArray(v)) return v.slice(0, 30).map((x) => deepClean(x, depth - 1))
  if (isObj(v)) {
    const out = {}
    for (const [k, x] of Object.entries(v).slice(0, 30)) if (safeKey(k)) out[k] = deepClean(x, depth - 1)
    return out
  }
  return null
}

/** The founder's current price: the price assumption's likely value times the price lever. */
export function founderPrice(ctx) {
  const p = ctx.assumptions.find((a) => a.key === 'price')
  if (!p || !(p.likely > 0)) throw new AgentError('context.assumptions needs a price with a likely value above zero.', 400)
  const mult = num(ctx.decisions?.price_multiplier)
  return p.likely * (mult !== null && mult > 0 ? mult : 1)
}
