import test from 'node:test'
import assert from 'node:assert/strict'
import { CUSTOM_FIELDS, normalizeCustom, parseDisaster, describeCustom, direction } from '../custom.js'
import { modifiersAt, fundingDelay, firedShocks } from '../shocks.js'
import { monteCarlo } from '../montecarlo.js'
import { monteCarlo as legacyMC, ventureToModel } from '../legacy.js'
import { TEMPLATES, fromTemplate } from '../../../../lib/sim/templates.js'
import { kitchen } from './helpers.js'

const mods = (t, shocks) => modifiersAt(t, shocks, 'base', { model: kitchen(), aov: 280 })
const shock = (o) => normalizeCustom({ id: 'custom-t', label: 'test', from: 4, to: 6, ...o })

test('normalizeCustom clamps every field to its range and never throws', () => {
  const s = normalizeCustom({ demand: 99, units: -3, aov: 0, churnAdd: 5, oneOffCost: 1.6, fundingDelay: 40.4, from: -2, to: 99, junk: 1 })
  assert.equal(s.demand, 3); assert.equal(s.units, 0); assert.equal(s.aov, 0.3); assert.equal(s.churnAdd, 0.3)
  assert.equal(s.oneOffCost, 2); assert.equal(s.fundingDelay, 18); assert.equal(s.from, 1); assert.equal(s.to, null)
  assert.equal(s.junk, undefined)
  const empty = normalizeCustom({ demand: 'abc', from: 'x' })
  for (const f of CUSTOM_FIELDS) assert.equal(empty[f.key], f.neutral, f.key)
  assert.equal(empty.tone, 'none')
  assert.equal(normalizeCustom({ from: 10, to: 3 }).to, 10, 'an end before the start becomes a one-month window')
  assert.equal(normalizeCustom(undefined).label, 'Your own shock')
})

test('tone: down if anything hurts, up if everything helps, mixed if both', () => {
  assert.equal(shock({ demand: 0.5 }).tone, 'down')
  assert.equal(shock({ demand: 1.5 }).tone, 'up')
  assert.equal(shock({ demand: 1.5, varMult: 1.2 }).tone, 'mixed')
  assert.equal(direction('varMult', 0.8), 1)
  assert.equal(direction('churnAdd', 0.02), -1)
})

test('a custom shock acts only inside its window, and stacks with built-in shocks', () => {
  const s = shock({ demand: 0.5, units: 0.6, varMult: 1.4, fixedMult: 1.2, cpvMult: 2, churnAdd: 0.04, commissionAdd: 0.03, aov: 0.9, oneOffCost: 50000 })
  const before = mods(3, [s]), first = mods(4, [s]), mid = mods(5, [s]), after = mods(7, [s])
  assert.deepEqual([before.demandMult, after.demandMult], [1, 1])
  assert.equal(first.demandMult, 0.5); assert.equal(first.unitsMult, 0.6); assert.equal(first.varMult, 1.4)
  assert.equal(first.fixedMult, 1.2); assert.equal(first.cpvMult, 2); assert.equal(first.churnAdd, 0.04)
  assert.equal(first.commissionAdd, 0.03); assert.equal(first.aovMult, 0.9)
  assert.equal(first.oneOffCost, 50000); assert.equal(mid.oneOffCost, 0, 'the one-off cost lands once, in the first month')
  assert.equal(mods(10, ['slump', s]).demandMult, 0.7, 'outside its window the custom shock leaves a slump alone')
  assert.ok(Math.abs(mods(8, ['slump', shock({ from: 8, to: 8, demand: 0.5 })]).demandMult - 0.35) < 1e-12, 'inside, they multiply')
  const open = shock({ to: null, demand: 0.8 })
  assert.equal(mods(36, [open]).demandMult, 0.8, 'no end month: lasts to the end')
})

test('custom funding delay adds to the built-in one; fired list carries the custom id', () => {
  const s = shock({ fundingDelay: 4 })
  assert.equal(fundingDelay([s], 'base'), 4)
  assert.equal(fundingDelay(['fundingDelay', s], 'downturn'), 16)
  assert.deepEqual(firedShocks(['slump', s], 36), ['slump', 'custom-t'])
  assert.deepEqual(firedShocks([shock({ from: 30 })], 24), [])
})

test('a shock that changes nothing gives exactly the baseline, on the same seeds', () => {
  const m = kitchen()
  const base = monteCarlo(m, { runs: 800 })
  const same = monteCarlo(m, { runs: 800, shocks: [shock({})] })
  assert.equal(same.survival, base.survival)
  assert.deepEqual(same.bands.cash.map((b) => b.p50), base.bands.cash.map((b) => b.p50))
})

test('a custom disaster lowers survival, a custom windfall raises it, and a bigger one hurts more', () => {
  const m = kitchen()
  const base = monteCarlo(m, { runs: 1000 }).survival
  const mild = monteCarlo(m, { runs: 1000, shocks: [shock({ from: 3, to: 5, demand: 0.6, units: 0.7 })] }).survival
  const hard = monteCarlo(m, { runs: 1000, shocks: [shock({ from: 3, to: 8, demand: 0.2, units: 0.3, oneOffCost: 300000 })] }).survival
  const good = monteCarlo(m, { runs: 1000, shocks: [shock({ from: 3, to: 8, demand: 2 })] }).survival
  assert.ok(mild < base, `mild ${mild} < base ${base}`)
  assert.ok(hard < mild, `hard ${hard} < mild ${mild}`)
  assert.ok(good > base, `windfall ${good} > base ${base}`)
})

test('fixed costs and a one-off bill reach the cash line', () => {
  const m = kitchen()
  const p50 = (shocks) => monteCarlo(m, { runs: 500, shocks }).bands.cash[5].p50
  const base = p50([])
  assert.ok(p50([shock({ from: 2, to: null, fixedMult: 1.5 })]) < base)
  const bill = p50([shock({ from: 2, to: 2, oneOffCost: 200000 })])
  assert.ok(Math.abs(base - bill - 200000) < 1, `a ₹2L bill lowers median cash by ₹2L: ${base - bill}`)
})

test('the app layer runs a saved custom shock only while its id is switched on', () => {
  const v = fromTemplate(TEMPLATES[0])
  const c = { id: 'custom-flood', label: 'Flood', from: 3, to: 5, demand: 0.2, units: 0.3, oneOffCost: 200000 }
  const off = { ...v, customShocks: [c], shocks: [] }
  const on = { ...v, customShocks: [c], shocks: ['custom-flood'] }
  assert.equal(ventureToModel(off).shocks.length, 0)
  assert.equal(ventureToModel(on).shocks[0].custom, true)
  assert.equal(ventureToModel({ ...v, shocks: ['custom-missing'] }).shocks.length, 0, 'an id with no saved shock is ignored')
  assert.ok(legacyMC(on, { runs: 600 }).survival < legacyMC(off, { runs: 600 }).survival)
})

test('the keyword reader: a strike for two months from month 4', () => {
  const r = parseDisaster('A truckers strike stops deliveries for 2 months from month 4')
  assert.equal(r.source, 'rules')
  assert.ok(r.matched.some((x) => x.id === 'logistics'))
  assert.equal(r.draft.from, 4); assert.equal(r.draft.to, 5)
  assert.ok(r.draft.units < 1 && r.draft.varMult > 1)
  assert.ok(r.reasons.units)
  assert.equal(r.draft.tone, 'down')
})

test('the keyword reader: sizes one-off costs from fixed costs, reads percentages, permanence and good news', () => {
  const flood = parseDisaster('Chennai floods damage the kitchen', { fixedCosts: 100000 })
  assert.equal(flood.draft.oneOffCost, 200000)
  const rent = parseDisaster('Landlord raises the rent by 40% permanently')
  assert.equal(rent.draft.fixedMult, 1.4); assert.equal(rent.draft.to, null)
  const viral = parseDisaster('We go viral on Instagram next month')
  assert.ok(viral.draft.demand > 1); assert.equal(viral.draft.from, 2)
  assert.equal(parseDisaster('lockdown for six weeks starting now').draft.to - parseDisaster('lockdown for six weeks starting now').draft.from + 1, 1)
  const none = parseDisaster('something odd happens')
  assert.equal(none.matched.length, 0); assert.equal(none.draft.tone, 'none')
  assert.deepEqual(parseDisaster('x').draft, parseDisaster('x').draft, 'deterministic')
})

test('describeCustom says when and what in plain words', () => {
  assert.equal(describeCustom(shock({ demand: 0.5, oneOffCost: 20000 })), 'Months 4 to 6: new customers −50%, a one-off cost of ₹20,000.')
  assert.match(describeCustom(shock({ to: null, churnAdd: 0.02 })), /^From month 4 to the end: extra customers lost each month \+2 points\.$/)
  assert.match(describeCustom(shock({})), /no change set yet/)
})
