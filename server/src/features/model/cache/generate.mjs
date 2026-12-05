/*
 * Records the demo cache: runs the real council, panel and committee once, through the live AI (server/.env), on the
 * Chennai cloud kitchen fixture, and saves their answers to cache/chennai-cloud-kitchen.json (see demo-cache.js).
 *
 *   cd server && node src/features/model/cache/generate.mjs
 *
 * Re-run it when a prompt, the fixture or a response shape changes. It refuses to write a file in which any agent
 * fell back or was skipped, so the cache only ever holds complete live AI answers.
 *
 * The panel runs on the sourced audience library (audiences/kitchen.json), weighted by the Customer Microscope's picks.
 * The live /panel route serves this saved panel first for the demo request, because a live panel takes minutes.
 */
import 'dotenv/config'
import { readFileSync, writeFileSync } from 'node:fs'
import { completeJSON } from '../../../lib/llm.js'
import { cleanContext, deepClean, founderPrice, str } from '../validate.js'
import { committee } from '../agents.js'
import { callAgent } from '../run.js'
import { legacyView, runCouncil } from '../council.js'
import { runPanel, PANEL_LABEL } from '../panel.js'
import { sameFamily } from '../committee.js'
import { CommitteeOut, CouncilOut, PanelOut } from '../contract.js'
import { issuesOf } from '../schemas.js'

const SCENARIO = 'chennai-cloud-kitchen'
const OUT = new URL(`./${SCENARIO}.json`, import.meta.url)
const fixture = JSON.parse(readFileSync(new URL('../fixtures/chennai-cloud-kitchen.json', import.meta.url), 'utf8'))
const template = fixture.template
const ctx = cleanContext(fixture)
const complete = (opts) => completeJSON(opts)


const check = (name, schema, data) => {
  const r = schema.safeParse(data)
  if (!r.success) throw new Error(`${name} does not match its contract: ${issuesOf(r.error)}`)
  return r.data
}

// Wrapped in main(): Netlify's function packager rejects top-level await in files it picks up.
async function main() {
  // 1. council, exactly as POST /council builds a live answer
  const run = await runCouncil(ctx, template, { complete })
  if (!run.complete) throw new Error(`Not saved: council agents skipped: ${run.agents.filter((a) => !a.ok).map((a) => `${a.agent} (${a.error})`).join(', ')}`)
  const council = check('council', CouncilOut, legacyView({ ...run, mode: 'ai' }, template))
  console.log('council: 4 of 4 analysts answered')

  // 2. panel on the sourced audience library, weighted by the Customer Microscope's picks
  const picks = (council.council.customer?.profiles ?? []).map(({ id, weight }) => ({ id, weight }))
  const panelRun = await runPanel(ctx, founderPrice(ctx), { template, complete, profiles: picks.length ? picks : undefined })
  if (panelRun.status !== 'ok') throw new Error(`Not saved: panel skipped: ${panelRun.note}`)
  const panel = check('panel', PanelOut, { ...panelRun, mode: 'ai', label: PANEL_LABEL })
  console.log(`panel: ${panel.valid} of ${panel.seats} interviews valid`)

  // 3. committee, exactly as POST /committee builds a live answer
  const { out, meta } = await callAgent(committee, { ...ctx, council: deepClean(council.council, 4), panel: deepClean(panel, 3) }, { complete })
  const providers = council.agents.filter((a) => a.ok).map((a) => `${a.provider}:${a.model}`)
  const family = providers.some((p) => sameFamily(str(p, 80), `${meta.provider}:${meta.model}`))
  const committeeOut = check('committee', CommitteeOut, {
    ...out,
    judge: { provider: meta.provider, model: meta.model },
    sameFamilyAsCouncil: family,
    notes: family ? ['The judge runs on the same model family as the council. Its checks come from its own role and the verdict cap in code, not from a second model.'] : [],
    mode: 'ai',
  })
  console.log(`committee: ${committeeOut.verdict} (model said ${committeeOut.model_verdict}, cap ${committeeOut.max_verdict})`)

  const file = {
    _note: 'Saved AI answers for the Chennai cloud kitchen demo, served by demo-cache.js only when the live AI cannot answer and the request matches `match`. Recorded from a real AI run by cache/generate.mjs on fixtures/chennai-cloud-kitchen.json. Every figure inside is an AI guess on sample assumptions, not market data. Panel buyers were built from the sourced audience library (audiences/kitchen.json).',
    scenario: SCENARIO,
    generatedAt: new Date().toISOString(),
    generatedBy: { council: providers, committee: `${meta.provider}:${meta.model}`, prompt_version: run.agents[0]?.prompt_version ?? null },
    match: {
      template,
      city: ctx.idea.city,
      name: ctx.idea.name,
      assumptions: Object.fromEntries(ctx.assumptions.map((a) => [a.key, a.likely])),
      decisions: { price_multiplier: fixture.context.decisions.price_multiplier, marketing_per_month_inr: fixture.context.decisions.marketing_per_month_inr, capital_inr: fixture.context.decisions.capital_inr },
    },
    council,
    panel,
    committee: committeeOut,
  }
  writeFileSync(OUT, JSON.stringify(file, null, 2) + '\n')
  console.log(`wrote ${OUT.pathname}`)
}

main().catch((e) => { console.error(e); process.exit(1) })
