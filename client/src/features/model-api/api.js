/*
 * The client's calls to /api/model (server/src/features/model). Everything here degrades quietly: when the server or the AI is
 * unavailable the caller catches the error and keeps showing what it can compute in the browser.
 */
import { api } from '@/lib/api.js'
import { aiContext } from '@/lib/sim/context.js'
import { verdictOf } from '@/lib/sim/next.js'
import { locationContext } from '../places/context.js'

const TEMPLATES = { kitchen: 'kitchen', d2c: 'd2c', saas: 'saas' }
export const modelTemplate = (venture) => TEMPLATES[venture.template] ?? 'd2c'

/** aiContext plus what the decision engine also reads: strategies, failure causes and the engine's outcome class. */
export function modelContext(venture, results, { strategies, failures } = {}) {
  return {
    ...aiContext(venture, results),
    strategies: (strategies?.rows ?? []).map((r) => ({ name: r.label, survival: Math.round(r.survival * 100) / 100 })),
    failure_causes: failures?.causes ?? [],
    outcome_class: verdictOf(results).id, // the server maps Rethink to Fragile and Risky to Unproven
    ...(venture.location ? { location: locationContext(venture, results) } : {}),
  }
}

/** Final decision from the simulation and the code checks alone: pure code on the server, so it needs no AI key. */
export const decide = (context) => api('/model/decide', { method: 'POST', body: { context } }).then((r) => r.data)

/** One call: the council, the buyer panel and the committee, then the decision. Agents that fail are skipped with a note. */
export const predict = (context, template) => api('/model/predict', { method: 'POST', body: { context, template } }).then((r) => r.data)

/** F1: draft the assumption sheet for a new idea. */
export const buildModel = ({ idea, city, template }) => api('/model/build', { method: 'POST', body: { idea, city, template } })

/** F8: the AI buyer panel. Returns { status: 'ok' | 'skipped', ... }; skipped always says why. */
export const buyerPanel = (context, template, profiles) => api('/model/panel', { method: 'POST', body: { context, template, profiles } }).then((r) => r.data)

/** F9: three cheap tests for the riskiest assumptions. `targets` are assumption keys the screen already ranked. */
export const experimentIdeas = (context, targets) => api('/model/experiments', { method: 'POST', body: { context, targets } }).then((r) => r.data)
