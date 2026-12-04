/*
 * Demo cache (v2 brief, task 10): saved AI answers for the Chennai cloud kitchen demo, served only when the live AI
 * cannot answer (no key, a provider error or a timeout) AND the request is that demo, so the demo still shows real
 * agent output offline.
 *
 *   live AI answered          -> the live answer, always (the cache is never consulted)
 *   AI failed + demo matches  -> the saved answer, re-checked against contract.js, tagged provenance.source "demo_cache"
 *   AI failed + no match      -> the existing rule-based fallback (fallbacks.js), tagged "rule_based_fallback"
 *   cache missing or broken   -> the rule-based fallback; logged once, never fatal
 *
 * The file is cache/chennai-cloud-kitchen.json, written by cache/generate.mjs from a real AI run on
 * fixtures/chennai-cloud-kitchen.json. It is read once, lazily, and each block is validated before it is ever served.
 * A saved answer is never presented as live: `mode` stays "fallback", `note` says it is saved, and `provenance` says
 * where it came from and when it was generated.
 */
import { readFileSync } from 'node:fs'
import { CommitteeOut, CouncilOut, PanelOut } from './contract.js'
import { issuesOf } from './schemas.js'
import { judgeIndependence } from './model-metadata.js'

export const DEFAULT_CACHE_FILE = new URL('./cache/chennai-cloud-kitchen.json', import.meta.url)
export const AGENTS = ['council', 'panel', 'committee']
const SCHEMAS = { council: CouncilOut, panel: PanelOut, committee: CommitteeOut }

/** A request matches the demo only if every saved figure is within 10% of the request's: edits beyond that get no saved answer. */
const TOLERANCE = 0.1
const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && (b === 0 ? a === 0 : Math.abs(a - b) / Math.abs(b) <= TOLERANCE)
const lower = (s) => String(s ?? '').trim().toLowerCase()

export const live = () => ({ source: 'live_ai', cached: false })
export const ruleBased = () => ({ source: 'rule_based_fallback', cached: false })

/** Reads and checks the cache file. Never throws: { ok: true, ... } or { ok: false, reason }. */
export function loadDemoCache(file = DEFAULT_CACHE_FILE) {
  let raw
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    return { ok: false, reason: e.code === 'ENOENT' ? 'the cache file is missing' : `the cache file could not be read (${e.message.slice(0, 120)})` }
  }
  if (!raw || typeof raw !== 'object' || typeof raw.scenario !== 'string' || typeof raw.generatedAt !== 'string' || !raw.match || typeof raw.match !== 'object') {
    return { ok: false, reason: 'the cache file has no scenario, generatedAt or match block' }
  }
  const answers = {}
  const problems = []
  for (const agent of AGENTS) {
    if (!raw[agent]) { problems.push(`${agent}: not in the file`); continue }
    const checked = SCHEMAS[agent].safeParse(raw[agent])
    if (checked.success) answers[agent] = checked.data
    else problems.push(`${agent}: does not match the contract (${issuesOf(checked.error)})`)
  }
  return { ok: true, scenario: raw.scenario, generatedAt: raw.generatedAt, match: raw.match, answers, problems }
}

/**
 * True when the request is the saved demo: same template, city and idea name, and the founder's figures still within
 * 10% of the saved ones (so the saved analysis still describes the sheet on screen).
 */
export function matchesScenario(match, ctx, template) {
  if (match.template !== template) return { ok: false, reason: `template ${template} is not ${match.template}` }
  if (lower(ctx.idea?.city) !== lower(match.city)) return { ok: false, reason: 'a different city' }
  if (lower(ctx.idea?.name) !== lower(match.name)) return { ok: false, reason: 'a different idea' }
  const likely = Object.fromEntries((ctx.assumptions ?? []).map((a) => [a.key, a.likely]))
  for (const [key, saved] of Object.entries(match.assumptions ?? {})) {
    if (!near(likely[key], saved)) return { ok: false, reason: `assumption ${key} was changed` }
  }
  for (const [key, saved] of Object.entries(match.decisions ?? {})) {
    if (!near(Number(ctx.decisions?.[key]), saved)) return { ok: false, reason: `decision ${key} was changed` }
  }
  return { ok: true }
}

const day = (iso) => iso.slice(0, 10)
const savedNote = (c) => `Saved demo answer: the AI could not be reached, so this is the AI's recorded answer for the ${c.scenario} sample (generated ${day(c.generatedAt)}), not a live call.`

/** Marks a saved block as saved, in the fields each screen already shows. */
function decorate(agent, data, c, provenance) {
  const note = savedNote(c)
  if (agent === 'council') {
    const tag = `Saved demo answer (${day(c.generatedAt)}), AI guess`
    return { ...data, mode: 'fallback', note, provenance, cards: data.cards.map((card) => (card.status === 'ok' ? { ...card, tag } : card)) }
  }
  if (agent === 'panel') return { ...data, mode: 'fallback', label: data.status === 'ok' ? `Saved demo. ${data.label}` : data.label, provenance }
  // committee: independence from the models the saved run recorded (its council's agents and its judge)
  const ji = judgeIndependence({ council: (c.answers.council?.agents ?? []).filter((a) => a.ok), judge: data.judge, basis: 'saved_answer' })
  return { ...data, mode: 'fallback', note, notes: [note, ...data.notes], provenance, judgeIndependence: ji, sameFamilyAsCouncil: !ji.independent && Boolean(ji.councilFamily && ji.judgeFamily) }
}

/**
 * @param file  path or URL of the cache file (tests point it elsewhere)
 * @param log   where fallback reasons go (server log only, never the response)
 * lookup(agent, ctx, template, { first }) -> the decorated saved answer, or null (then use the rule-based fallback).
 *   first: true when the saved answer is served before trying the AI (the panel), so the log does not blame the AI
 */
export function createDemoCache({ file = DEFAULT_CACHE_FILE, log = (m) => console.warn(m) } = {}) {
  let loaded = null
  let warned = false
  const load = () => {
    if (!loaded) {
      loaded = loadDemoCache(file)
      if (loaded.ok && loaded.problems.length) log(`[model] demo cache: some saved answers are unusable and will not be served: ${loaded.problems.join('; ')}`)
    }
    return loaded
  }
  return {
    lookup(agent, ctx, template, { first = false } = {}) {
      const c = load()
      if (!c.ok) {
        if (!warned) { log(`[model] demo cache unavailable (${c.reason}); using the rule-based fallback.`); warned = true }
        return null
      }
      const m = matchesScenario(c.match, ctx, template)
      if (!m.ok) { if (!first) log(`[model] ${agent}: not the ${c.scenario} demo (${m.reason}); using the rule-based fallback.`); return null }
      const data = c.answers[agent]
      if (!data) { log(`[model] ${agent}: no usable saved answer for ${c.scenario}; using the rule-based fallback.`); return null }
      log(`[model] ${agent}: ${first ? 'demo request' : 'AI unavailable'}; serving the saved ${c.scenario} answer (generated ${c.generatedAt}).`)
      const provenance = { source: 'demo_cache', cached: true, scenario: c.scenario, generatedAt: c.generatedAt }
      return { data: decorate(agent, structuredClone(data), c, provenance), provenance }
    },
    /** For /meta and tests: whether the cache loaded, and which answers it can serve. */
    status() {
      const c = load()
      return c.ok ? { ok: true, scenario: c.scenario, generatedAt: c.generatedAt, agents: Object.keys(c.answers), problems: c.problems } : { ok: false, reason: c.reason }
    },
  }
}
