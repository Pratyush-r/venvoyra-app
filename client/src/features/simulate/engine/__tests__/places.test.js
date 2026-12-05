import test from 'node:test'
import assert from 'node:assert/strict'
import { PLACE_FACTORS, PLACE_TYPES, normalizeLocation, ratio } from '../places.js'
import { runOne } from '../run.js'
import { monteCarlo } from '../montecarlo.js'
import { monteCarlo as legacyMC, compareLocations, relaunchAs } from '../legacy.js'
import { TEMPLATES, fromTemplate } from '../../../../lib/sim/templates.js'
import { kitchen } from './helpers.js'

const venture = () => fromTemplate(TEMPLATES[0])
const place = (o = {}) => ({ id: 'p1', name: 'Madurai', type: 'tier2', start: { kind: 'month', month: 12 }, setupCost: 500000, marketing: 30000, ...o })
const withLoc = (m, loc) => ({ ...m, location: normalizeLocation(loc) })
const loc = (o = {}) => ({ launch: { name: 'Karaikudi', type: 'town' }, expansions: [place()], ...o })
const draws = (m) => Object.fromEntries(m.assumptions.map((a) => [a.key, a.likely]))

test('the factor table: metro is 1 everywhere, every type has every factor', () => {
  for (const f of Object.values(PLACE_FACTORS)) {
    assert.equal(f.values.metro, 1)
    for (const t of PLACE_TYPES) assert.ok(f.values[t] > 0, `${f.label} ${t}`)
  }
  assert.equal(ratio({ type: 'town' }, { type: 'town' }, 'price'), 1)
  assert.ok(Math.abs(ratio({ type: 'town' }, { type: 'tier2' }, 'price') - 0.85 / 0.75) < 1e-12)
})

test('normalizeLocation: no launch means no location; months, counts, types and factor edits are clamped', () => {
  assert.equal(normalizeLocation(null), null)
  assert.equal(normalizeLocation({ launch: { type: 'moon' } }), null)
  const n = normalizeLocation({
    launch: { name: 'X', type: 'town', factors: { price: 9 } },
    expansions: [place({ start: { kind: 'month', month: -4 } }), place({ type: 'nope' }), place(), place(), place()],
    target: { kind: 'places', value: 3, by: 99 },
  })
  assert.equal(n.launch.factors.price, 0.75 * 2, 'an edit stays within 2x of its type')
  assert.equal(n.expansions.length, 3, 'at most three, unknown types dropped')
  assert.equal(n.expansions[0].start.month, 1)
  assert.equal(n.target.by, 36)
  assert.equal(normalizeLocation({ launch: { type: 'town' }, target: { kind: 'places', value: 0 } }).target, null)
  assert.equal(normalizeLocation({ launch: { type: 'town' }, expansions: [place({ start: { kind: 'afterProfit', months: 40 } })] }).expansions[0].start.months, 12)
})

test('no location: runOne and Monte Carlo give exactly what they gave before', () => {
  const m = kitchen()
  const a = monteCarlo(m, { runs: 500 }), b = monteCarlo({ ...m, location: null }, { runs: 500 })
  assert.equal(a.places, undefined)
  delete a.ms; delete b.ms
  assert.deepEqual(a, b)
  const v = venture()
  assert.deepEqual(legacyMC(v, { runs: 300 }), legacyMC({ ...v, location: { launch: { type: 'nope' } } }, { runs: 300 }))
})

test('a launch place with no expansions changes nothing but adds a launch row', () => {
  const m = kitchen()
  const a = monteCarlo(m, { runs: 500 }), b = monteCarlo(withLoc(m, { launch: { type: 'town' } }), { runs: 500 })
  assert.equal(b.survival, a.survival)
  assert.deepEqual(b.bands.cash, a.bands.cash)
  assert.equal(b.places.length, 1); assert.equal(b.places[0].openedShare, 1)
})

test('a month trigger opens the place exactly then, and its setup cost lands once', () => {
  const m = withLoc(kitchen(), loc()), d = draws(m)
  const r = runOne(m, d)
  const base = runOne(kitchen(), d)
  assert.equal(r.places[1].openedAt, 12)
  assert.deepEqual(Array.from(r.places[1].revenue.slice(0, 11)), Array(11).fill(0))
  assert.ok(r.places[1].revenue[12] > 0)
  for (let i = 0; i < 11; i++) assert.equal(r.cash[i], base.cash[i], `month ${i + 1} untouched before opening`)
  assert.ok(r.fixed[11] - base.fixed[11] >= 500000, 'setup cost paid in the opening month')
  assert.ok(r.fixed[12] - base.fixed[12] < 500000, 'and not again')
  assert.equal(runOne(withLoc(kitchen(), loc({ expansions: [place({ start: { kind: 'month', month: 40 } })] })), d).places[1].openedAt, null, 'past 36: never')
})

test('afterProfit: never opens when the company is never profitable; opens after the streak when it is', () => {
  const m = kitchen(), d = draws(m)
  const broke = withLoc({ ...m, assumptions: m.assumptions.map((a) => (a.key === 'aov' ? { ...a, low: 1, likely: 1, high: 1 } : a)) }, loc({ expansions: [place({ start: { kind: 'afterProfit', months: 3 } })] }))
  assert.equal(runOne(broke, draws(broke)).places[1].openedAt, null)
  const ok = withLoc(m, loc({ expansions: [place({ setupCost: 0, start: { kind: 'afterProfit', months: 3 } })] }))
  const r = runOne(ok, d), base = runOne(m, d)
  if (base.breakEven) assert.ok(r.places[1].openedAt >= base.breakEven + 3, `${r.places[1].openedAt} after break-even ${base.breakEven} + 3`)
})

test('afterProfit keeps a cushion: no future dies in the month its place opens, and it is safer than a fixed month', async () => {
  const { ventureToModel } = await import('../legacy.js')
  const { drawAll } = await import('../montecarlo.js')
  const { posteriors } = await import('../bayes.js')
  const v = (start) => ({ ...venture(), location: loc({ expansions: [place({ setupCost: 560000, marketing: 60000, start })] }) })
  const m = ventureToModel(v({ kind: 'afterProfit', months: 3 })), posts = posteriors(m)
  for (let i = 0; i < 500; i++) {
    const r = runOne(m, drawAll(m, 7, i, posts))
    if (r.places[1].openedAt) assert.notEqual(r.failedAt, r.places[1].openedAt, `run ${i}`)
  }
  assert.ok(legacyMC(v({ kind: 'afterProfit', months: 3 }), { runs: 800 }).survival > legacyMC(v({ kind: 'month', month: 12 }), { runs: 800 }).survival)
})

test('an expansion of the same type as the launch earns like the launch did from its own month 1', () => {
  const m = withLoc(kitchen(), loc({ launch: { type: 'tier2' }, expansions: [place({ start: { kind: 'month', month: 1 }, marketing: kitchen().marketing.monthlySpend, setupCost: 0 })] }))
  const r = runOne(m, draws(m))
  for (let i = 0; i < 6; i++) assert.ok(Math.abs(r.places[1].revenue[i] - r.places[0].revenue[i]) < 1e-6 * (1 + r.places[0].revenue[i]), `month ${i + 1}`)
})

test('cheaper places cost less to run: a town outlet has lower fixed costs than a metro one', () => {
  const run = (type) => { const m = withLoc(kitchen(), loc({ launch: { type: 'metro' }, expansions: [place({ type, setupCost: 0, start: { kind: 'month', month: 1 } })] })); return runOne(m, draws(m)) }
  assert.ok(run('town').fixed[5] < run('metro').fixed[5])
})

test('the target: places, revenue and customers; share and median month', () => {
  const m = kitchen()
  const one = monteCarlo(withLoc(m, loc({ target: { kind: 'places', value: 1, by: 36 } })), { runs: 400 })
  assert.equal(one.target.medianMonth, 1)
  assert.ok(Math.abs(one.target.share - monteCarlo(m, { runs: 400 }).survivalCurve[0]) < 1e-12, 'one place = trading in month 1')
  const two = monteCarlo(withLoc(m, loc({ target: { kind: 'places', value: 2, by: 36 } })), { runs: 400 })
  assert.equal(two.target.medianMonth, 12)
  assert.ok(two.target.share <= one.target.share)
  const early = monteCarlo(withLoc(m, loc({ target: { kind: 'places', value: 2, by: 6 } })), { runs: 400 })
  assert.equal(early.target.share, 0, 'not open by month 6')
  const rev = monteCarlo(withLoc(m, loc({ target: { kind: 'revenue', value: 1e12, by: 36 } })), { runs: 200 })
  assert.equal(rev.target.share, 0); assert.equal(rev.target.medianMonth, null)
})

test('app layer: places and target come back; comparisons run on the same seeds', () => {
  const v = { ...venture(), location: loc({ target: { kind: 'places', value: 2, by: 36 } }) }
  const r = legacyMC(v, { runs: 400 })
  assert.equal(r.places.length, 2); assert.ok(r.target.share >= 0)
  const c = compareLocations(v, { runs: 300 })
  assert.deepEqual(c.launch.map((x) => x.type), PLACE_TYPES)
  assert.equal(c.launch.filter((x) => x.current).length, 1)
  assert.deepEqual(c.timing.map((x) => x.id), ['never', 'plan', 'm6', 'm12', 'm18', 'profit3'])
  const never = legacyMC({ ...v, location: { ...v.location, expansions: [] } }, { runs: 300 })
  assert.equal(c.timing[0].survival, never.survival)
  assert.equal(c.timing[1].survival, legacyMC(v, { runs: 300 }).survival)
  assert.deepEqual(compareLocations(v, { runs: 300 }), c, 'deterministic')
  assert.equal(compareLocations(venture()), null)
})

test('relaunching in a metro scales the sheet up by the factor ratio; expansion places keep their own numbers', () => {
  const v = { ...venture(), location: loc() }
  const m = relaunchAs(v, 'metro')
  const price = (x) => x.assumptions.find((a) => a.key === 'price').likely
  assert.ok(Math.abs(price(m) - price(v) / 0.75) < 1e-9)
  assert.equal(m.location.launch.type, 'metro')
  assert.equal(relaunchAs(v, 'town'), v)
})

test('three expansions: 5,000 runs stay under 2 seconds', () => {
  const m = withLoc(kitchen(), loc({ expansions: [place({ id: 'a' }), place({ id: 'b', type: 'metro', start: { kind: 'month', month: 18 } }), place({ id: 'c', start: { kind: 'afterProfit', months: 3 } })], target: { kind: 'places', value: 3, by: 36 } }))
  const t = performance.now()
  monteCarlo(m, { runs: 5000 })
  const ms = performance.now() - t
  console.log(`  5,000 runs with three expansions: ${Math.round(ms)} ms`)
  assert.ok(ms < 2000)
})
