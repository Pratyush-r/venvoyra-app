import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanDraft, FIELDS, SYSTEM } from '../src/features/model/disaster.js'
import { createRouter } from '../src/features/model/index.js'
import { CUSTOM_FIELDS } from '../../client/src/features/simulate/engine/custom.js'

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

test('the server ranges match the client engine field for field', () => {
  assert.deepEqual(Object.keys(FIELDS).sort(), CUSTOM_FIELDS.map((f) => f.key).sort())
  for (const f of CUSTOM_FIELDS) assert.deepEqual(FIELDS[f.key], [f.min, f.max, f.neutral], f.key)
  for (const k of Object.keys(FIELDS)) assert.ok(SYSTEM.includes(`- ${k}:`), `the prompt explains ${k}`)
})

test('cleanDraft clamps whatever the AI says and drops anything it should not', () => {
  const { draft, reasons } = cleanDraft({ label: 'Flood', from: 0, to: 99, demand: 7, units: '0.5', aov: -1, oneOffCost: 123.6, survival: 0.9, reasons: { demand: 'roads shut', survival: 'x', units: 5 } })
  assert.equal(draft.from, 1); assert.equal(draft.to, null); assert.equal(draft.demand, 3); assert.equal(draft.units, 0.5)
  assert.equal(draft.aov, 0.3); assert.equal(draft.oneOffCost, 124); assert.equal(draft.survival, undefined)
  assert.deepEqual(reasons, { demand: 'roads shut' })
  assert.equal(cleanDraft({}).draft.demand, 1)
  assert.equal(cleanDraft({ from: 10, to: 4 }).draft.to, 10)
})

test('POST /disaster: the AI proposes fields; the answer is clamped and says which model', async (t) => {
  const calls = []
  const complete = async (o) => { calls.push(o); return { data: { label: 'Truck strike', from: 4, to: 5, units: 0.4, varMult: 9, reasons: { units: 'no trucks' } }, meta: { provider: 'groq', model: 'm' } } }
  const post = await serve(t, createRouter({ complete, audit: () => () => {} }))
  const r = await post('/disaster', { text: 'truckers strike for two months', context: { fixedCosts: 90000, secret: 'x' } })
  assert.equal(r.code, 200)
  assert.equal(r.json.data.mode, 'ai')
  assert.equal(r.json.data.draft.units, 0.4); assert.equal(r.json.data.draft.varMult, 3)
  assert.equal(r.json.data.draft.text, 'truckers strike for two months')
  assert.equal(r.json.data.provider, 'groq')
  assert.match(calls[0].messages[0].content, /fixedCosts/)
  assert.doesNotMatch(calls[0].messages[0].content, /secret/, 'only the sizing figures reach the AI')
})

test('POST /disaster: no AI gives 200 fallback; a bad request gives 400', async (t) => {
  quiet(t)
  const post = await serve(t, createRouter({ complete: async () => { throw new Error('No LLM provider configured') }, audit: () => () => {} }))
  const r = await post('/disaster', { text: 'flood in the kitchen' })
  assert.equal(r.code, 200)
  assert.equal(r.json.data.mode, 'fallback')
  assert.ok(r.json.data.note)
  assert.equal((await post('/disaster', { text: 'x' })).code, 400)
  assert.equal((await post('/disaster', {})).code, 400)
})
