import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PLACES, PLACE_TYPES, cleanSuggestion, locationChecks } from '../src/features/model/place.js'
import { createRouter } from '../src/features/model/index.js'
import { cleanContext } from '../src/features/model/validate.js'
import { decide } from '../src/features/model/decide.js'
import { PLACE_FACTORS, PLACE_TYPES as CLIENT_TYPES } from '../../client/src/features/simulate/engine/places.js'

const FIXTURE = JSON.parse(readFileSync(new URL('../src/features/model/fixtures/chennai-cloud-kitchen.json', import.meta.url), 'utf8'))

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
const quiet = (t) => { const w = console.warn; console.warn = () => {}; t.after(() => { console.warn = w }) }

test('places.json and the client engine table match, and every factor says where it comes from', () => {
  assert.deepEqual(PLACE_TYPES, CLIENT_TYPES)
  assert.deepEqual(Object.keys(PLACES.factors).sort(), Object.keys(PLACE_FACTORS).sort())
  for (const [k, f] of Object.entries(PLACES.factors)) {
    assert.deepEqual(f.values, PLACE_FACTORS[k].values, k)
    assert.ok(f.source && f.checked && f.why, `${k} has source, checked and why`)
    if (!f.source.startsWith('calibration')) assert.ok(f.url, `${k}: a published source carries a url`)
  }
})

test('cleanSuggestion: a known type, known factors clamped to half..double, reasons only for what it changed', () => {
  assert.equal(cleanSuggestion({ type: 'city' }), null)
  const s = cleanSuggestion({ type: 'town', factors: { price: 5, cac: 0.01, survival: 0.9 }, reasons: { type: 'small', price: 'rich', survival: 'x', referral: 'y' } })
  assert.equal(s.factors.price, 1.5); assert.equal(s.factors.cac, 0.3); assert.equal(s.factors.survival, undefined)
  assert.deepEqual(Object.keys(s.reasons).sort(), ['price', 'type'])
})

test('POST /place: AI suggestion clamped; no AI gives 200 fallback; bad body 400', async (t) => {
  quiet(t)
  const ai = await serve(t, createRouter({ complete: async () => ({ data: { type: 'town', factors: { price: 3 }, reasons: { type: 'about 1 lakh people' } }, meta: { provider: 'groq', model: 'm' } }), audit: () => () => {} }))
  const r = await ai('/place', { town: 'Karaikudi', template: 'kitchen' })
  assert.equal(r.code, 200); assert.equal(r.json.data.mode, 'ai'); assert.equal(r.json.data.type, 'town'); assert.equal(r.json.data.factors.price, 1.5)
  const none = await serve(t, createRouter({ complete: async () => { throw new Error('No LLM provider configured') }, audit: () => () => {} }))
  const f = await none('/place', { town: 'Karaikudi' })
  assert.equal(f.code, 200); assert.equal(f.json.data.mode, 'fallback')
  assert.equal((await none('/place', { town: '' })).code, 400)
  const junk = await serve(t, createRouter({ complete: async () => ({ data: { type: 'planet' }, meta: {} }), audit: () => () => {} }))
  assert.equal((await junk('/place', { town: 'X town' })).json.data.mode, 'fallback', 'an unusable answer falls back')
})

const ctxWith = (location) => cleanContext({ context: { ...FIXTURE.context, location } })

test('the location block survives cleanContext and is absent when not sent', () => {
  assert.equal(cleanContext(FIXTURE).location, undefined)
  const c = ctxWith({ launch: { name: 'Karaikudi', type: 'town' }, expansions: [{ name: 'Madurai', type: 'tier2', opens_month: 12 }] })
  assert.equal(c.location.launch.name, 'Karaikudi'); assert.equal(c.location.expansions[0].opens_month, 12)
})

test('locationChecks: scaling before proof and a thin market fire on the right facts only', () => {
  assert.deepEqual(locationChecks({}), [])
  const early = locationChecks({ location: { break_even_median_month: 14, expansions: [{ name: 'Madurai', opens_month: 6 }] } })
  assert.equal(early[0].id, 'scaling_before_proof'); assert.match(early[0].finding, /month 6.*month 14/)
  assert.deepEqual(locationChecks({ location: { break_even_median_month: 14, expansions: [{ name: 'Madurai', opens_month: 18 }] } }), [])
  assert.deepEqual(locationChecks({ location: { break_even_median_month: 14, expansions: [{ name: 'Madurai', opens_month: null }] } }), [], 'after-profit openings are fine')
  assert.equal(locationChecks({ location: { break_even_median_month: null, expansions: [{ name: 'M', opens_month: 30 }] } })[0].id, 'scaling_before_proof', 'no break-even: any fixed opening is early')
  const thin = locationChecks({ location: { launch_market_customers: 300, breakeven_customers: 900 } })
  assert.equal(thin[0].id, 'thin_market')
  assert.deepEqual(locationChecks({ location: { launch_market_customers: 3000, breakeven_customers: 900 } }), [])
})

test('decide: location checks appear with a location and nothing else changes', () => {
  const plain = decide(cleanContext(FIXTURE))
  assert.deepEqual(plain.locationChecks, [])
  const withLoc = decide(ctxWith({ break_even_median_month: 14, launch_market_customers: 300, breakeven_customers: 900, expansions: [{ name: 'Madurai', opens_month: 6 }] }))
  assert.deepEqual(withLoc.locationChecks.map((c) => c.id), ['scaling_before_proof', 'thin_market'])
  assert.equal(withLoc.decision, plain.decision, 'findings, not a ceiling on the verdict')
})
