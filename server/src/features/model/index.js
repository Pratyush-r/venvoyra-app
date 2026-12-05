/*
 * Venvyora model feature (v2 plan, Stream B). Mounted at /api/model by server/src/index.js.
 * Contract, with an example of every request and response: docs/features/model.md. Schemas: contract.js.
 *
 *   POST /build         F1   { idea, template, city?, price?, capital?, marketing?, team? }      -> assumption sheet
 *   POST /council       F2   { context, template? }                                             -> four analysts in parallel
 *   POST /panel         F8   { context, template?, profiles? }                                  -> synthetic buyers, Van Westendorp
 *   POST /experiments   F9   { context, targets? }                                              -> three cheap tests
 *   POST /committee     F10  { context, council?, panel?, council_providers? }                  -> verdict capped by the engine
 *   POST /decide             { context, council?, panel?, committee? }    final decision engine: weighs the agents' votes, hard rules, prediction report (pure code)
 *   POST /predict            { context, template }                         council, panel and committee best-effort, then decide: one call, one report
 *   POST /confidence         { context, council?, panel?, committee? }    confidence report in words; pure code, no AI
 *   POST /place              { town, template?, context? }                 a place type and per-town factor adjustments (AI proposes, founder edits)
 *   POST /disaster           { text, context? }                            the founder's own disaster as custom-shock fields (AI proposes, founder edits)
 *   GET  /meta               the agents, their model routes and their exact system prompts
 *
 * `context` is the client's aiContext(venture, results) plus engine_verdict or outcome_class (`input` is accepted too).
 * Every AI route works without a key: on a missing or unusable AI it answers 200, same shape, mode "fallback", with a note.
 * When the AI fails, council and committee (and /predict) use the saved demo answer if the request is the Chennai cloud
 * kitchen demo (demo-cache.js); otherwise the rule-based fallback. The panel serves the saved demo answer first, before
 * any live call, because a live panel takes minutes. `provenance.source` says which: live_ai | demo_cache | rule_based_fallback.
 * Auth: requireAuth (in demo mode, with no Supabase env, it lets requests through as the demo user).
 * Rate: core's /api/ai limiter does not cover /api/model, so this router has its own (30 a minute per client).
 */
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { completeJSON, getRoute } from '../../lib/llm.js'
import { supabaseAdmin } from '../../lib/supabase.js'
import { requireAuth } from '../../middleware/auth.js'
import { AgentError, cleanContext, deepClean, founderPrice, str } from './validate.js'
import { COUNCIL, builder, committee, experiments, rankTargets } from './agents.js'
import { callAgent, publicError, PROMPT_VERSION } from './run.js'
import { legacyView, runCouncil } from './council.js'
import { runPanel } from './panel.js'
import { judgeIndependence } from './model-metadata.js'
import { confidenceReport } from './confidence.js'
import { decide } from './decide.js'
import { buildFallback, committeeFallback, councilFallback, experimentsFallback, fallbackNote } from './fallbacks.js'
import { BuildIn, BuildOut, CommitteeIn, CommitteeOut, CouncilIn, CouncilOut, ExperimentsIn, ExperimentsOut, PanelIn, PanelOut, templateFrom } from './contract.js'
import { validated } from './http.js'
import { createDemoCache, live, ruleBased } from './demo-cache.js'
import { DisasterIn, translateDisaster } from './disaster.js'
import { PlaceIn, suggestPlace } from './place.js'

/** One row per agent call in ai_logs, like /api/ai does. A failed insert never affects the response. */
const auditToSupabase = (req) => (m) =>
  supabaseAdmin?.from('ai_logs')
    .insert({ user_id: req.user?.id ?? null, task: `agent:${m.agent}`, provider: m.provider, model: m.model, latency_ms: m.ms })
    .then(() => {}, () => {})

/** Logs why the AI path failed (server side only) and returns the note the founder sees. */
const fellBack = (task, e) => {
  console.warn(`[model] ${task}: using the non-AI fallback.`, e?.message)
  return fallbackNote(task)
}
/** The template a context implies, or null (the committee request carries no template field). */
const templateOf = (ctx) => { try { return templateFrom(undefined, ctx) } catch { return null } }
/** A bad request is never hidden behind a fallback. */
const rethrowBadRequest = (e) => { if (e instanceof AgentError && e.status === 400) throw e }

/**
 * @param complete  ({ task, system, messages, ... }) => { data, meta }   default: completeJSON from server/src/lib/llm.js
 * @param audit     (req) => (meta) => void                                default: insert into ai_logs when Supabase is set
 * @param demoCache createDemoCache() from demo-cache.js                    default: cache/chennai-cloud-kitchen.json
 * @param routes    (task) => [{ provider, model }]                         default: getRoute from lib/llm.js (the configured, enabled
 *                  entries). Used only to say which family the council runs on when /committee is called on its own.
 */
export function createRouter({ complete = (opts) => completeJSON(opts), audit = auditToSupabase, demoCache = createDemoCache(), routes = getRoute } = {}) {
  const router = Router()

  /**
   * The judge fields of a live committee answer. The judge is the model that actually answered (meta); the council is
   * the models that answered for it in this request, or, when /committee is called on its own, the configured council
   * route. Model names sent by the caller (council_providers) are never used: they could claim any family.
   */
  const judgeFields = (meta, councilRun) => {
    const ji = councilRun
      ? judgeIndependence({ council: councilRun.agents.filter((a) => a.ok), judge: meta, basis: councilRun.provenance?.source === 'demo_cache' ? 'saved_answer' : 'this_request' })
      : judgeIndependence({ council: routes('council'), judge: meta, basis: 'configured_route' })
    return {
      judge: { provider: meta.provider, model: meta.model },
      sameFamilyAsCouncil: !ji.independent && Boolean(ji.councilFamily && ji.judgeFamily),
      judgeIndependence: ji,
      notes: ji.flagged ? [ji.reason] : [],
    }
  }
  router.use(rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests. Wait a minute and try again.' } }))

  router.get('/meta', (_req, res) =>
    res.json({
      prompt_version: PROMPT_VERSION,
      pipeline: 'build -> (council: four analysts in parallel) -> panel -> simulation -> experiments -> committee. The committee verdict is capped by the engine outcome class.',
      agents: [builder, ...COUNCIL, experiments, committee].map(({ id, name, task, system }) => ({ id, name, route: task, system })),
      demo_cache: demoCache.status(),
      // from configuration alone: could the judge answer on the council's family? (each live answer reports what actually ran)
      judge_independence: judgeIndependence({ council: routes('council'), judge: routes('committee'), basis: 'configured_route' }),
    })
  )

  // F1 · Model Builder
  router.post('/build', requireAuth, validated({ input: BuildIn, output: BuildOut }, async (request, req) => {
    try {
      const { out, meta } = await callAgent(builder, request, { complete })
      audit(req)(meta)
      return { data: { ...out, status: 'ok', mode: 'ai' }, meta }
    } catch (e) {
      rethrowBadRequest(e)
      return { data: buildFallback(request, fellBack(builder.task, e)), meta: { agent: builder.id, fallback: true } }
    }
  }))

  // F2 · AI Council
  router.post('/council', requireAuth, validated({ input: CouncilIn, output: CouncilOut }, async ({ ctx, template }, req) => {
    try {
      return { data: legacyView({ ...(await runCouncil(ctx, template, { complete, log: audit(req) })), mode: 'ai', provenance: live() }, template) }
    } catch (e) {
      rethrowBadRequest(e)
      const saved = demoCache.lookup('council', ctx, template)
      if (saved) return { data: saved.data }
      return { data: legacyView({ ...councilFallback(ctx, fellBack('council', e)), provenance: ruleBased() }, template) }
    }
  }))

  // F8 · customer panel (falls back to "skipped" with a reason; it never throws for an AI failure). The demo request gets
  // the saved demo panel at once: a live panel is ~40 model calls and minutes of waiting, too slow for a demo click.
  // Any other request runs live; a skip and its reason stand.
  router.post('/panel', requireAuth, validated({ input: PanelIn, output: PanelOut }, async ({ ctx, template, profiles }) => {
    const demo = demoCache.lookup('panel', ctx, template, { first: true })
    if (demo) return { data: demo.data }
    const out = await runPanel(ctx, founderPrice(ctx), { template, complete, profiles })
    if (out.status === 'ok') return { data: { ...out, mode: 'ai', provenance: live() } }
    return { data: { ...out, mode: 'fallback', provenance: ruleBased() } }
  }))

  // F9 · experiment ideas
  router.post('/experiments', requireAuth, validated({ input: ExperimentsIn, output: ExperimentsOut }, async ({ ctx, targets: asked = [] }, req) => {
    const keys = ctx.assumptions.map((a) => a.key)
    const picked = asked.map((k) => str(k, 40)).filter((k) => keys.includes(k)).slice(0, 3)
    const targets = picked.length ? picked : rankTargets(ctx)
    try {
      const { out, meta } = await callAgent(experiments, { ...ctx, targets }, { complete })
      audit(req)(meta)
      return { data: { targets, experiments: out, mode: 'ai' }, meta }
    } catch (e) {
      rethrowBadRequest(e)
      return { data: experimentsFallback(targets, fellBack(experiments.task, e)), meta: { agent: experiments.id, fallback: true } }
    }
  }))

  // F10 · investment committee
  router.post('/committee', requireAuth, validated({ input: CommitteeIn, output: CommitteeOut }, async ({ ctx, council, panel }, req) => {
    const withBlocks = { ...ctx, council: council ? deepClean(council, 4) : null, panel: panel ? deepClean(panel, 3) : null }
    try {
      const { out, meta } = await callAgent(committee, withBlocks, { complete })
      audit(req)(meta)
      return { data: { ...out, ...judgeFields(meta), mode: 'ai', provenance: live() }, meta }
    } catch (e) {
      rethrowBadRequest(e)
      const saved = demoCache.lookup('committee', ctx, templateOf(ctx))
      if (saved) return { data: saved.data, meta: { agent: committee.id, fallback: true, cached: true } }
      return { data: { ...committeeFallback(withBlocks, fellBack(committee.task, e)), provenance: ruleBased() }, meta: { agent: committee.id, fallback: true } }
    }
  }))

  const block = (v, depth) => (v && typeof v === 'object' ? deepClean(v, depth) : null)
  const extrasOf = (b) => ({ council: block(b.council, 6), panel: block(b.panel, 4), committee: block(b.committee, 5) })
  const fail = (res, e) => {
    if (!(e instanceof AgentError)) console.error('[model]', e.message)
    res.status(e.status || 500).json({ error: publicError(e) })
  }

  // Confidence report and decision engine: pure code, no AI call, so no fallback is needed.
  router.post('/confidence', requireAuth, (req, res) => {
    try {
      res.json({ data: confidenceReport(cleanContext(req.body), extrasOf(req.body)) })
    } catch (e) { fail(res, e) }
  })

  router.post('/decide', requireAuth, (req, res) => {
    try {
      res.json({ data: decide(cleanContext(req.body), extrasOf(req.body)) })
    } catch (e) { fail(res, e) }
  })

  /** One call: council, panel and committee run best-effort (a failure is reported, never fatal), then the engine decides. */
  router.post('/predict', requireAuth, async (req, res) => {
    try {
      const ctx = cleanContext(req.body)
      const template = templateFrom(str(req.body?.template, 20) || undefined, ctx)
      const notes = []
      const provenance = { council: null, panel: null, committee: null }
      // a saved demo answer stands in for an agent the live AI could not run (only for the demo request); its note says so
      const useSaved = (agent, first = false) => {
        const saved = demoCache.lookup(agent, ctx, template, { first })
        if (!saved) return null
        provenance[agent] = saved.provenance
        notes.push(`${agent[0].toUpperCase()}${agent.slice(1)}: ${saved.data.note ?? saved.data.label}`)
        return saved.data
      }
      let council = null, panel = null, committeeOut = null, councilRun = null
      try {
        councilRun = await runCouncil(ctx, template, { complete, log: audit(req) }); council = councilRun.council; provenance.council = live()
      } catch (e) {
        const saved = useSaved('council')
        if (saved) { councilRun = saved; council = saved.council } else notes.push(`Council unavailable: ${publicError(e)}`)
      }
      // the demo's panel is served saved at once (a live panel is minutes of model calls); any other request runs live
      panel = useSaved('panel', true)
      if (!panel) {
        try { panel = await runPanel(ctx, founderPrice(ctx), { template, complete }) } catch (e) { notes.push(`Panel unavailable: ${publicError(e)}`) }
        if (panel?.status === 'ok') provenance.panel = live()
      }
      try {
        const r = await callAgent(committee, { ...ctx, council, panel }, { complete })
        audit(req)(r.meta)
        committeeOut = { ...r.out, ...judgeFields(r.meta, councilRun ? { agents: councilRun.agents ?? [], provenance: { source: provenance.council?.source } } : { agents: [] }), mode: 'ai' }
        provenance.committee = live()
      } catch (e) {
        // a saved committee weighed the saved council, so it only stands in when the council is saved too
        const saved = provenance.council?.source === 'demo_cache' ? useSaved('committee') : null
        if (saved) committeeOut = saved
        else notes.push(`Committee unavailable: ${publicError(e)}`)
      }
      // the screens need the agents' own outputs as well as the decision, so they come back too
      res.json({ data: { report: decide(ctx, { council, panel, committee: committeeOut }), council, competitors: councilRun?.competitors ?? [], cards: councilRun?.cards ?? [], panel, committee: committeeOut, notes, provenance } })
    } catch (e) { fail(res, e) }
  })

  /** The founder's own disaster in words -> custom-shock fields. Never a number about the outcome; fallback when there is no AI. */
  router.post('/disaster', requireAuth, async (req, res) => {
    const parsed = DisasterIn.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ error: `${parsed.error.issues[0].path.join('.') || 'request'}: ${parsed.error.issues[0].message}` })
    const r = await translateDisaster(parsed.data, { complete })
    if (r.meta) audit(req)({ ...r.meta, agent: 'disaster' })
    res.json({ data: r.data })
  })

  /** A named town -> place type and factor adjustments. Never an outcome number; fallback when there is no AI. */
  router.post('/place', requireAuth, async (req, res) => {
    const parsed = PlaceIn.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ error: `${parsed.error.issues[0].path.join('.') || 'request'}: ${parsed.error.issues[0].message}` })
    const r = await suggestPlace(parsed.data, { complete })
    if (r.meta) audit(req)({ ...r.meta, agent: 'place' })
    res.json({ data: r.data })
  })

  return router
}

export default { id: 'model', router: createRouter(), tables: [] }
