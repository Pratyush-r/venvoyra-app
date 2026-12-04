import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRouter } from '../src/features/model/index.js'
import { createDemoCache, loadDemoCache, matchesScenario } from '../src/features/model/demo-cache.js'
import { COUNCIL, builder, committee, experiments } from '../src/features/model/agents.js'
import { CommitteeOut, CouncilOut, PanelOut } from '../src/features/model/contract.js'
import { cleanContext } from '../src/features/model/validate.js'

// ── fixtures and helpers ────────────────────────────────────────────────────────────────────────────
const FIXTURE = JSON.parse(readFileSync(new URL('../src/features/model/fixtures/chennai-cloud-kitchen.json', import.meta.url), 'utf8'))
const demoBody = () => structuredClone({ template: FIXTURE.template, context: FIXTURE.context })
/** The same request with one change: a different idea, city or figure. */
const changed = (fn) => { const b = demoBody(); fn(b.context); return b }

const silent = () => {}
const tmp = mkdtempSync(join(tmpdir(), 'vy-demo-cache-'))

/** Every AI call fails, as with no key, a provider error or a timeout. */
const aiDown = async () => { throw new Error('No AI provider configured') }

/** Fake model that answers every agent (same shapes as model.test.js). */
const vote = { stance: 'Test first', confidence: 'Medium', reasons: ['Unproven guesses.'], receipts: [{ claim: 'Survival', figure: 'results.survival_3y = 0.69' }] }
const LIVE = {
  executioner: { riskiest_assumption: 'cac', kill_test: 'LIVE kill test.', kill_test_cost_inr: 6000, kill_test_days: 7, kill_line: 'CAC above 400.', flaws: [{ flaw: 'No tested CAC', kind: 'fixable', fix: 'Run the ad test' }], verdict: 'LIVE verdict.', finding: 'LIVE finding.', vote },
  customer: { profiles: [{ id: 'late_shift_it_t1', weight: 5, job: 'Quick healthy lunch', alternative: 'Office canteen', trigger: 'Deadline week' }], verdict: 'LIVE customer.', finding: 'LIVE.', vote },
  positioning: { real_alternative: 'A chain', binding_constraint: 'Delivery speed at lunch decides who wins.', adjacent_surfaces: [], competitors: [{ name: 'EatFit', price: 280, weakness: 'Price' }, { name: 'Freshmenu', price: 300, weakness: 'Menu' }, { name: 'Tiffin', price: 120, weakness: 'Slow' }], verdict: 'LIVE positioning.', finding: 'LIVE.', vote },
  pricing: { attacks: ['a', 'b', 'c'], penetration: 199, value: 249, premium: 329, verdict: 'LIVE pricing.', finding: 'LIVE.', vote },
  committee: { verdict: 'Test first', memo: 'LIVE memo.', receipts: [{ claim: 'Survival', figure: 'results.survival_3y = 0.69' }], disagreements: [], riskiest_vs_tornado: 'Both name CAC.', flattering_number: { what: 'Survival', why: 'Built on guesses' }, question_you_cant_answer: 'LIVE question?', conditions: ['Test CAC.'] },
}
const BY_SYSTEM = Object.fromEntries([...COUNCIL, builder, committee, experiments].map((d) => [d.system, d.id]))
const fake = (replies) => async (opts) => {
  const r = replies[BY_SYSTEM[opts.system] ?? 'panel']
  if (!r || r instanceof Error) throw r ?? new Error('no reply')
  return { data: r, meta: { provider: 'fake', model: 'test-1', ms: 3 } }
}

async function serve(t, router) {
  const { default: express } = await import('express')
  const app = express()
  app.use(express.json())
  app.use('/api/model', router)
  const server = app.listen(0)
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}/api/model`
  return async (path, b) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
    return { code: r.status, json: await r.json() }
  }
}
const quiet = (t) => { const w = console.warn, e = console.error; console.warn = silent; console.error = silent; t.after(() => { console.warn = w; console.error = e }) }
const router = (opts = {}) => createRouter({ complete: aiDown, audit: () => silent, demoCache: createDemoCache({ log: silent, ...opts }), ...opts.router })

// ── 1. loading ──────────────────────────────────────────────────────────────────────────────────────
test('1. the Chennai cloud kitchen cache loads, with all three saved answers', () => {
  const c = loadDemoCache()
  assert.equal(c.ok, true)
  assert.equal(c.scenario, 'chennai-cloud-kitchen')
  assert.ok(!Number.isNaN(Date.parse(c.generatedAt)))
  assert.deepEqual(Object.keys(c.answers).sort(), ['committee', 'council', 'panel'])
  assert.deepEqual(c.problems, [])
})

// ── 2-4. fallback per agent ─────────────────────────────────────────────────────────────────────────
test('2. council: when the AI fails, the demo request gets the saved council', async (t) => {
  quiet(t)
  const post = await serve(t, router())
  const { code, json } = await post('/council', demoBody())
  assert.equal(code, 200)
  const saved = loadDemoCache().answers.council
  assert.equal(json.data.council.executioner.killTest, saved.council.executioner.killTest)
  assert.deepEqual(json.data.council.status, { executioner: 'ok', customer: 'ok', positioning: 'ok', pricing: 'ok' })
  assert.equal(json.data.analysts.executioner.headline, saved.analysts.executioner.headline) // the legacy view the screen reads
  assert.ok(json.data.cards.every((c) => /Saved demo answer/.test(c.tag)))
})

test('3. panel: when the AI is unavailable, the demo request gets the saved panel', async (t) => {
  quiet(t)
  const post = await serve(t, router())
  const { code, json } = await post('/panel', demoBody())
  assert.equal(code, 200)
  assert.equal(json.data.status, 'ok')
  assert.equal(json.data.optimal, loadDemoCache().answers.panel.optimal)
  assert.match(json.data.label, /^Saved demo\./)
  assert.doesNotMatch(json.data.label, /ILLUSTRATIVE/) // re-recorded on the sourced audience library (Dec 2026)
})

test('3b. panel: the demo request gets the saved panel at once, with no model call, even when the AI is up', async (t) => {
  quiet(t)
  let calls = 0
  const counting = async (opts) => { calls++; return fake(LIVE)(opts) }
  const post = await serve(t, createRouter({ complete: counting, audit: () => silent, demoCache: createDemoCache({ log: silent }) }))
  const { json } = await post('/panel', demoBody())
  assert.equal(json.data.provenance.source, 'demo_cache')
  assert.equal(calls, 0)
})

test('4. committee: when the AI fails, the demo request gets the saved committee', async (t) => {
  quiet(t)
  const post = await serve(t, router())
  const { code, json } = await post('/committee', demoBody())
  assert.equal(code, 200)
  const saved = loadDemoCache().answers.committee
  assert.equal(json.data.memo, saved.memo)
  assert.equal(json.data.verdict, saved.verdict)
  assert.equal(typeof json.data.sameFamilyAsCouncil, 'boolean')
  assert.match(json.data.notes[0], /Saved demo answer/)
})

// ── 5. matching ─────────────────────────────────────────────────────────────────────────────────────
test('5. an unrelated idea, another city or an edited sheet never gets the Chennai answer', async (t) => {
  quiet(t)
  const post = await serve(t, router())
  const cases = [
    changed((c) => { c.idea.name = 'Dog grooming van' }),
    changed((c) => { c.idea.city = 'Bengaluru' }),
    changed((c) => { c.assumptions.find((a) => a.key === 'price').likely = 299 }), // +31%
    changed((c) => { c.decisions.capital_inr = 3000000 }),
  ]
  for (const b of cases) {
    for (const path of ['/council', '/committee']) {
      const { code, json } = await post(path, b)
      assert.equal(code, 200)
      assert.equal(json.data.provenance.source, 'rule_based_fallback', `${path} ${b.context.idea.name} ${b.context.idea.city}`)
    }
    const panel = await post('/panel', b)
    assert.equal(panel.json.data.status, 'skipped')
    assert.equal(panel.json.data.provenance.source, 'rule_based_fallback')
  }
  // a small edit (within 10%) still counts as the demo
  const near = changed((c) => { c.assumptions.find((a) => a.key === 'price').likely = 239 })
  assert.equal(matchesScenario(loadDemoCache().match, cleanContext(near), 'kitchen').ok, true)
  // another template never matches
  assert.equal(matchesScenario(loadDemoCache().match, cleanContext(demoBody()), 'saas').ok, false)
})

// ── 6-7. broken or missing cache ────────────────────────────────────────────────────────────────────
test('6. a malformed cache file falls back to the rule-based answer', async (t) => {
  quiet(t)
  const bad = join(tmp, 'malformed.json')
  writeFileSync(bad, '{ "scenario": "chennai-cloud-kitchen", "council": ')
  const logs = []
  const post = await serve(t, createRouter({ complete: aiDown, audit: () => silent, demoCache: createDemoCache({ file: bad, log: (m) => logs.push(m) }) }))
  for (const path of ['/council', '/committee']) {
    const { code, json } = await post(path, demoBody())
    assert.equal(code, 200)
    assert.equal(json.data.mode, 'fallback')
    assert.equal(json.data.provenance.source, 'rule_based_fallback')
  }
  assert.equal(logs.filter((m) => /demo cache unavailable/.test(m)).length, 1) // logged once, not per request

  // a well-formed file whose answers break the contract: those answers are not served
  const wrong = join(tmp, 'wrong-shape.json')
  const file = JSON.parse(readFileSync(new URL('../src/features/model/cache/chennai-cloud-kitchen.json', import.meta.url), 'utf8'))
  file.committee = { verdict: 'Definitely invest' }
  writeFileSync(wrong, JSON.stringify(file))
  const c = loadDemoCache(wrong)
  assert.equal(c.ok, true)
  assert.equal(c.answers.committee, undefined)
  assert.match(c.problems.join(' '), /committee: does not match the contract/)
  const post2 = await serve(t, createRouter({ complete: aiDown, audit: () => silent, demoCache: createDemoCache({ file: wrong, log: silent }) }))
  assert.equal((await post2('/committee', demoBody())).json.data.provenance.source, 'rule_based_fallback')
  assert.equal((await post2('/council', demoBody())).json.data.provenance.source, 'demo_cache') // the valid parts still serve
})

test('7. a missing cache file does not crash the server', async (t) => {
  quiet(t)
  const missing = join(tmp, 'does-not-exist.json')
  assert.deepEqual(loadDemoCache(missing), { ok: false, reason: 'the cache file is missing' })
  const post = await serve(t, createRouter({ complete: aiDown, audit: () => silent, demoCache: createDemoCache({ file: missing, log: silent }) }))
  for (const path of ['/council', '/panel', '/committee', '/predict']) {
    const { code } = await post(path, demoBody())
    assert.equal(code, 200, path)
  }
})

// ── 8. contract ─────────────────────────────────────────────────────────────────────────────────────
test('8. every saved answer passes its response schema, before and after it is marked as saved', () => {
  const raw = JSON.parse(readFileSync(new URL('../src/features/model/cache/chennai-cloud-kitchen.json', import.meta.url), 'utf8'))
  assert.equal(CouncilOut.safeParse(raw.council).success, true)
  assert.equal(PanelOut.safeParse(raw.panel).success, true)
  assert.equal(CommitteeOut.safeParse(raw.committee).success, true)
  const cache = createDemoCache({ log: silent })
  const ctx = cleanContext(demoBody())
  for (const [agent, schema] of [['council', CouncilOut], ['panel', PanelOut], ['committee', CommitteeOut]]) {
    const r = schema.safeParse(cache.lookup(agent, ctx, 'kitchen').data)
    assert.equal(r.success, true, agent)
  }
})

// ── 9. live first ───────────────────────────────────────────────────────────────────────────────────
test('9. a live AI answer always wins over the saved one', async (t) => {
  quiet(t)
  const post = await serve(t, createRouter({ complete: fake(LIVE), audit: () => silent, demoCache: createDemoCache({ log: silent }) }))
  const council = await post('/council', demoBody())
  assert.equal(council.json.data.mode, 'ai')
  assert.equal(council.json.data.council.executioner.verdict, 'LIVE verdict.')
  assert.deepEqual(council.json.data.provenance, { source: 'live_ai', cached: false })
  const committeeRes = await post('/committee', demoBody())
  assert.equal(committeeRes.json.data.memo, 'LIVE memo.')
  assert.equal(committeeRes.json.data.provenance.source, 'live_ai')

  // /predict: a live council with a failing committee does not borrow the saved committee (it weighed another council)
  const post2 = await serve(t, createRouter({ complete: fake({ ...LIVE, committee: new Error('timeout') }), audit: () => silent, demoCache: createDemoCache({ log: silent }) }))
  const p = (await post2('/predict', demoBody())).json.data
  assert.equal(p.provenance.council.source, 'live_ai')
  assert.equal(p.committee, null)
  assert.equal(p.provenance.committee, null)
  assert.ok(p.notes.some((n) => /Committee unavailable/.test(n)))
})

// ── 10. metadata ────────────────────────────────────────────────────────────────────────────────────
test('10. saved answers say so: provenance demo_cache, mode fallback, a note, and when they were generated', async (t) => {
  quiet(t)
  const post = await serve(t, router())
  const { generatedAt } = loadDemoCache()
  for (const path of ['/council', '/panel', '/committee']) {
    const d = (await post(path, demoBody())).json.data
    assert.deepEqual(d.provenance, { source: 'demo_cache', cached: true, scenario: 'chennai-cloud-kitchen', generatedAt }, path)
    assert.equal(d.mode, 'fallback', path) // never presented as a live answer
  }
  const council = (await post('/council', demoBody())).json.data
  assert.match(council.note, /Saved demo answer.*not a live call/)

  // /predict reports the source of each agent and feeds the saved answers into the decision
  const p = (await post('/predict', demoBody())).json.data
  assert.equal(p.provenance.council.source, 'demo_cache')
  assert.equal(p.provenance.panel.source, 'demo_cache')
  assert.equal(p.provenance.committee.source, 'demo_cache')
  assert.equal(p.cards.length, 4)
  assert.equal(p.notes.length, 3)
  assert.ok(p.report)
})
