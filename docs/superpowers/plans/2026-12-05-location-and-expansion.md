# Location and Expansion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Simulate a launch place, up to three expansion places and a scale target; show it on a Places screen with a printable location report; give the agents the places.

**Architecture:** A place-type factor table (metro = 1) scales the launch place's drawn values into each expansion place. `runOne` adds open expansion places on top of the unchanged launch loop; Monte Carlo summarises per-place and target outcomes. A server agent proposes the place type and adjustments; decide.js adds two code checks.

**Tech Stack:** plain JS engine (node --test), React 19 + Vite, Express + Zod.

**Spec:** `docs/superpowers/specs/2026-12-05-location-and-expansion-design.md`

## Global Constraints

- No location set: every engine output identical to today (test with `deepEqual`).
- Location runs on the v2 engine only; flag off shows the "Switch on the new engine" button.
- The AI never produces an outcome number; adjustments clamped to 0.5x to 2x of the type factor.
- Every factor has `source` + `url` + `checked`, or `"source": "calibration"`.
- At most 3 expansion places. Place types: `rural`, `town`, `tier2`, `metro`.
- 5,000 runs with 3 expansions under the existing 2-second test.
- Do not push. Do not edit shared core except where this plan says (none planned). User wants few commits: one commit at the end, only when the user asks.

## Review Focus

- An expansion whose open month is past the horizon, or 0/negative: clamp to 1..36; past 36 never opens.
- Expansion type equal to launch type: ratio 1, place gets the launch values (test).
- `afterProfit` when the company is never profitable: the place never opens, `opened` share 0 (test).
- A target already met by the launch place alone (target `places: 1`): probability = survival-to-`by` share, month 1 (test).
- Removing all expansions after setting them: venture with `location.expansions: []` and no target gives launch-only numbers equal to no location except the launch factors are unused (test: identical to no location).

---

### Task 1: Factor table

**Files:** Create `server/src/features/model/benchmarks/places.json`, `client/src/features/simulate/engine/places.js` (table + helpers), `server/test/places.test.js`.

**Interfaces — Produces:** `PLACE_TYPES` (`['rural','town','tier2','metro']`), `PLACE_FACTORS[type][factor]` with factors `fixedCosts, unitCost, price, cac, referral, marketSize`; `ratio(fromType, toType, factor, adjust?) -> number`; `normalizeLocation(loc) -> { launch, expansions[], target } | null`.

- [ ] Tests: server table equals client table; every factor entry has `source`; metro all 1; `ratio('town','town','price') === 1`; `normalizeLocation` clamps months, caps 3 expansions, drops unknown types, returns null when no launch.
- [ ] Implement; values: price rural 0.6 (HCES 2022-23 rural MPCE ₹3,773 / urban ₹6,459), others calibration as recorded in places.json.

### Task 2: Engine per-place run

**Files:** Modify `engine/run.js`, `engine/montecarlo.js`, `engine/legacy.js`; test `engine/__tests__/places.test.js`.

**Interfaces — Consumes:** Task 1. **Produces:** `model.location` (normalised); `runOne` result gains `places: [{ id, openedAt|null, revenue: Float64Array }]`; `monteCarlo` result gains `places: [{ id, name, type, openedShare, medianOpen, revenue: [{m,p10,p50,p90}] }]` and `target: { kind, value, by, share, medianMonth } | null`; legacy `monteCarlo` passes `places`, `target` through.

- [ ] Tests: no-location identical; month trigger opens exactly at month; setup cost lands once; afterProfit never opens when never profitable; same-type expansion revenue ≈ launch revenue shape; target probability for `places:1`; three expansions 5,000 runs < 2 s.
- [ ] Implement: expansion place state `{active, acquired, openedAt}`; own Bass clock from open month; market = launch market × ratio; price, CAC, referral, variable, fixed scaled by ratio; capacity = launch capacity; marketing = place.marketing; shocks/scenario mods apply. Company-wide cash/failure unchanged.

### Task 3: Comparisons

**Files:** Modify `engine/legacy.js` (`compareLocations(venture, { runs })`); test in `places.test.js`.

**Produces:** `{ launch: [{ type, survival, target, cash36 }], timing: [{ id: 'never'|'plan'|'m6'|'m12'|'m18'|'profit3', label, survival, target, cash36 }] }`, same seed for all.

- [ ] Tests: launch rows cover 4 types with the plan's own type flagged; `never` equals launch-only; deterministic.

### Task 4: Server agent, context, checks

**Files:** Create `server/src/features/model/place.js`; modify `index.js` (route `POST /place`), `decide.js` (`locationChecks(ctx)` added to output as `locationChecks`), `prompts.js` (one line each for council/committee), `client/src/features/model-api/api.js` (`modelContext` adds `location`); tests `server/test/places.test.js`.

- [ ] Tests: `/place` clamps adjustments, falls back with no key, 400 on bad body; `locationChecks` fires `scaling_before_proof` and `thin_market` on built contexts, empty without location; decide output unchanged when no location.

### Task 5: Places screen and report

**Files:** Create `client/src/features/places/index.js`, `Places.jsx`, `LocationReport.jsx`; modify `client/src/features/reports/Reports.jsx` (one section when location set).

- [ ] Build: inputs (launch, expansions ≤3, target, Suggest for this town), results (target chance, survival, opening months, revenue by place chart, comparison tables), report print. Flag-off notice.
- [ ] Verify in browser: Karaikudi town -> Madurai tier-2 at month 12, target 2 places; print preview; other screens load.

### Task 6: Docs and full check

- [ ] Engine README "Location and expansion" section; client build; `npm --prefix client run test:engine`; `npm --prefix server test`.
