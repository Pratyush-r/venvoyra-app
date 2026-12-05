/*
 * POST /api/model/disaster { text, context? }: turns a founder's own disaster, in their words, into the fields of a custom
 * shock (client/src/features/simulate/engine/custom.js). The AI only proposes fields; it never sees or produces a survival
 * figure. The founder sees and can edit every field before the engine runs it, and the engine clamps them again.
 *
 *   AI answered    200 { data: { mode: 'ai', draft, reasons, provider, model } }   draft clamped to the ranges below
 *   no AI / fails  200 { data: { mode: 'fallback', note } }    the client then uses its own keyword reader (parseDisaster)
 *   bad request    400 { error }
 */
import { z } from 'zod'

/** Same ranges as CUSTOM_FIELDS in the client engine. Kept in step by a test. */
export const FIELDS = {
  demand: [0, 3, 1], units: [0, 3, 1], aov: [0.3, 1.5, 1], varMult: [0.5, 3, 1], fixedMult: [0.5, 3, 1], cpvMult: [0.5, 4, 1],
  churnAdd: [0, 0.3, 0], commissionAdd: [0, 0.3, 0], oneOffCost: [0, 100_000_000, 0], fundingDelay: [0, 18, 0],
}
const HORIZON = 36

export const DisasterIn = z.object({
  text: z.string().trim().min(3, 'describe the disaster in a few words').max(500, 'keep it under 500 characters'),
  context: z.record(z.string(), z.unknown()).optional(),
})

export const SYSTEM = `You translate a startup founder's description of a disaster (or a windfall) into the inputs of a monthly cash simulation.
You do NOT predict survival, revenue or any outcome. You only choose these fields, and give a short reason for each one you change.

Fields (leave a field at its neutral value if the description does not affect it):
- from: first month affected, 1 to 36. If not said, 6.
- to: last month affected (inclusive), or null if it lasts to the end of the 36 months.
- demand: multiplier on NEW customers won each month (neutral 1, range 0 to 3). 0.5 = half as many.
- units: multiplier on orders from EXISTING customers (neutral 1, range 0 to 3).
- aov: multiplier on the price the founder can charge (neutral 1, range 0.3 to 1.5).
- varMult: multiplier on the cost to make or deliver each unit (neutral 1, range 0.5 to 3).
- fixedMult: multiplier on fixed monthly costs such as rent and salaries (neutral 1, range 0.5 to 3).
- cpvMult: multiplier on the cost to win one customer through marketing (neutral 1, range 0.5 to 4).
- churnAdd: extra share of customers lost each month, as a fraction (neutral 0, range 0 to 0.3). 0.03 = 3 more in 100.
- commissionAdd: extra share of each sale taken by a platform or a tax (neutral 0, range 0 to 0.3).
- oneOffCost: a one-off cost in rupees paid in the first month (neutral 0). Size it from the monthly fixed costs in the context if given.
- fundingDelay: months by which outside funding arrives late (neutral 0, range 0 to 18).

Be moderate and realistic for an Indian small business. Prefer changing few fields.
Reply with ONLY this JSON:
{"label": "<at most 8 words>", "from": 6, "to": 7, "demand": 1, "units": 1, "aov": 1, "varMult": 1, "fixedMult": 1, "cpvMult": 1,
 "churnAdd": 0, "commissionAdd": 0, "oneOffCost": 0, "fundingDelay": 0, "reasons": {"<field>": "<one short sentence>"}}`

const num = (x, d) => (typeof x === 'number' && Number.isFinite(x) ? x : typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x)) ? Number(x) : d)
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))

/** Whatever the AI returned, as a safe draft: known fields only, each clamped; reasons only for known fields, trimmed. */
export function cleanDraft(raw = {}) {
  const from = clamp(Math.round(num(raw.from, 6)), 1, HORIZON)
  const to = raw.to === null || raw.to === undefined ? null : clamp(Math.round(num(raw.to, from)), from, HORIZON)
  const draft = { label: String(raw.label ?? '').trim().slice(0, 80) || 'Your own shock', from, to: to === HORIZON ? null : to }
  for (const [k, [lo, hi, neutral]] of Object.entries(FIELDS)) {
    const v = clamp(num(raw[k], neutral), lo, hi)
    draft[k] = k === 'oneOffCost' || k === 'fundingDelay' ? Math.round(v) : v
  }
  const reasons = {}
  for (const [k, v] of Object.entries(raw.reasons ?? {})) if ((k in FIELDS || k === 'from' || k === 'to') && typeof v === 'string') reasons[k] = v.slice(0, 200)
  return { draft, reasons }
}

/** The figures the AI may use to size things: monthly fixed costs and price, nothing else. */
const contextLine = (ctx = {}) => {
  const keep = {}
  for (const k of ['business', 'kind', 'city', 'fixed_costs_inr_per_month', 'fixedCosts', 'price_inr', 'price']) if (ctx[k] !== undefined) keep[k] = ctx[k]
  return Object.keys(keep).length ? `\nBusiness context: ${JSON.stringify(keep).slice(0, 600)}` : ''
}

/**
 * @param complete  ({ task, system, messages }) => { data, meta }   completeJSON from lib/llm.js
 */
export async function translateDisaster({ text, context }, { complete }) {
  try {
    const { data, meta } = await complete({ task: 'json', system: SYSTEM, messages: [{ role: 'user', content: `Disaster: ${text}${contextLine(context)}` }], maxTokens: 600 })
    const { draft, reasons } = cleanDraft(data)
    return { data: { mode: 'ai', draft: { ...draft, text }, reasons, provider: meta?.provider, model: meta?.model }, meta }
  } catch (e) {
    console.warn('[model] disaster: using the keyword reader on the client.', e?.message)
    return { data: { mode: 'fallback', note: 'AI not available. Read with the built-in keyword reader instead; check every number.' } }
  }
}
