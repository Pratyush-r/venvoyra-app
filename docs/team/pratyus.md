# Pratyus: Simulation engine (Stream A)

**Your job:** build the v2 simulation engine described in the PS3 plan, test it, and connect it to the screens that already exist.
Most of the testing score depends on your work. Every number a founder sees comes from your code.

| | |
|---|---|
| Your folder | `client/src/features/simulate/engine/` (create it) |
| Your tests | `client/src/features/simulate/engine/__tests__/*.test.js`, run with `node --test` |
| Your branch | `feat/engine` · commits as `feat(engine): what changed` |
| Plan pages to read | 5–6 (F4–F7), 8 (F9), 12–15 (models, monthly steps, scenarios, outcome classes) |
| You depend on | Nobody. You go first. |
| Who depends on you | **Suriya** imports your `schema.js`. **Shravanth** reads your output through `client/src/lib/sim/next.js`. |

---

## Rules for you

- Write plain JavaScript only: no React and no imports from `@/components`. The engine must run in a Web Worker and in Node tests.
- **Do not edit `client/src/lib/`.** It is shared core. The current engine (`lib/sim/engine.js`) and the screen adapter (`lib/sim/next.js`) stay as they are until the integrator (Hritik) switches `next.js` over to your engine (see step 12).
- Make everything seeded: the same model and the same seed must always give identical output.
- Use no LLM anywhere in the engine.
- Make sure every function is covered by a test before you move on.

---

## How to start

```bash
git checkout main && git pull
git checkout -b feat/engine
mkdir -p client/src/features/simulate/engine/{__tests__,fixtures}
```

Add the test script yourself. Node 20+ has a built-in test runner, so there is nothing to install:

```bash
node --test client/src/features/simulate/engine/__tests__/
```

Zod goes in the client: `npm --prefix client i zod`. Put that line in your PR description so the integrator knows a dependency was added.

---

## Tasks, in order

### 1. Contract: `schema.js` and two fixtures (first 30 minutes, commit straight away)

**Build:**
- `schema.js` exports a Zod `BusinessModel` that matches plan pages 10–11 exactly. Fields: `id`, `template` (`local_b2c | d2c | b2b_saas`), `name`, `city`, `cityTier`, `currency`, `horizonMonths`, `capital { founderCash, funding[{amount, month}] }`, `marketing { monthlySpend, costPerVisitor, source }`, `assumptions[{ key, label, unit, low, likely, high, source, ref?, why?, prior? }]`, `capacity`, `competitors[]`, `council`, `panel`, `shocks[]`, `scenario`, `experiments[{ assumption, n, k }]`, `strategies[]`, `committee`.
- Source tags: `evidence | your_input | benchmark | ai_guess`.
- Add a refinement that rejects `low > likely` or `likely > high`.
- Export `REQUIRED_KEYS` per template (plan pages 14–15). For example, `local_b2c`: aov, orders ramp, food cost %, commission, rent, staff, capacity, repeat rate.
- Write `fixtures/chennai-cloud-kitchen.json` and `fixtures/millet-snacks-d2c.json` with realistic Chennai numbers taken from the benchmark tables on plan pages 19–20.

**Test:** both fixtures pass `BusinessModel.parse()`, and a model missing a required key fails.

**Then:** commit and push at once. Message Suriya and Shravanth: "schema and fixtures are on `feat/engine`".

### 2. `rng.js` and `pert.js`

**Build:**
- `rng(seed)` uses mulberry32 and returns `() => number in [0,1)`.
- `pert(low, likely, high, r)` draws from Beta(α, β) with α = 1 + 4(likely − low)/(high − low) and β = 1 + 4(high − likely)/(high − low), scaled to [low, high]. To draw a Beta, use two Gamma draws (Marsaglia–Tsang); the Gamma needs a normal draw, so use Box–Muller with the same `r`.
- If `low === high`, return `low`.

**Test:** the mean of 10,000 draws is within 1% of (low + 4·likely + high) / 6; every draw stays inside [low, high]; the same seed gives the same sequence.

### 3. `run.js`: one 36-month run

**Build:** `runOne(model, draws, ctx)` where `draws` is one value per assumption and `ctx = { shocks, scenario, policy }`. Each month `t`:

1. `F(t)` follows the Bass curve: `F(t) = (1 − e^{−(p+q)t}) / (1 + (q/p)·e^{−(p+q)t})`. Use the Bass p and q from the model; default to p = 0.03 and q = 0.38.
2. `adopters = reachableMarket × trialShare × (F(t) − F(t−1))`
3. `CAC = costPerVisitor ÷ conversion`
4. `new = min(adopters, marketingSpend ÷ CAC + organic)`, then capped by capacity.
5. `active = active × (1 − churn) + new`
6. `revenue = active × ordersPerCustomer × aov × priceMultiplier × (1 − commission)`
7. `costs = variable + fixed + marketing`
8. `cash = cash + revenue − costs + funding due this month`

Also record:
- **Fail:** the first month cash is below zero with no funding left. The run stays failed and records the month it failed.
- **Break-even:** the first month of 3 in a row with revenue ≥ costs.
- **Bottleneck:** the first limit hit, with its month. **capacity** if demand is above capacity; **marketing** if spend ÷ CAC is below the adopters available; **cash** if the run fails.

Return per-month arrays (cash, revenue, costs, profit, active, new) plus `{ failedAt, breakEven, bottleneck, shockFired }`.

**Test:**
- Work out a 3-month case by hand in a comment and assert it exactly.
- Halving marketing gives fewer customers.
- Once a run fails, it never recovers.

### 4. `montecarlo.js` and `worker.js`

**Build:** `monteCarlo(model, { runs = 5000, seed = 7, shocks, scenario, policy })` returns:
- `survival`: the share of runs **not failed through month 24** (this is the only survival definition), plus `survivalCurve[36]`
- `bands.cash | revenue | profit`: P10 / P50 / P90 for each month
- `runway` and `cashNeeded` (the deepest dip), each as P10 / P50 / P90
- `burn[]`: monthly net from the realistic P50 run
- `pnl.best | realistic | worst`: monthly rows `{ m, revenue, variable, fixed, marketing, profit, cash }`. Use the runs closest to P90, P50 and P10 of month-24 cash.
- `breakEven`: a distribution and its P50; `paybackMonth`
- `defaultAlive`: true if the P50 run reaches profit before its cash runs out
- `bottlenecks`: share per limit, plus the median month
- `failed[]`: the per-run summaries `attribution.js` needs (keep them inside the worker; never send them to the page)

`worker.js` takes `{ model, opts }` and posts back the summary only, never raw runs. Shravanth can debounce slider calls by about 100 ms.

**Test:** the same seed gives deep-equal output; survival falls when capital is halved; 5,000 runs finish in under 2 s on a laptop (log the time).

### 5. `attribution.js` and `classify.js`

**Build:**
- **Failure label** for each failed run:
  - **no demand** if customers at failure are below 30% of the median run's customers that month
  - **outcompeted** if a competitor shock fired and churn or price passed its threshold
  - **cash** otherwise
- `causes`: share of failed runs per label, shown next to CB Insights' 38 / 35 / 20.
- **Outcome class** (plan page 15). With S = survival and E = Evidence Score:
  - **Fragile:** S < 40%
  - **Unproven:** S ≥ 40% and E < 40
  - **Viable:** 40% ≤ S ≤ 70% and E ≥ 40, or S > 70% and E ≥ 40 but not default alive
  - **Resilient:** S > 70%, E ≥ 40 and default alive
- `mainRisk`: the label with the largest share.

**Test:** one test per failure rule; every (S, E, defaultAlive) combination maps to exactly one class (loop over a grid).

### 6. `shocks.js` and `scenarios.js`

**Build:** a shock changes assumptions from a given month onward; a scenario changes them for the whole run.

| Shock | Effect |
|---|---|
| Competitor price war | AOV −15% and churn +3 points from month 6. Use the council's competitor price when there is one |
| Supply cost +30% | Variable cost × 1.3 from month 4 |
| Funding delayed 6 months | Funding month + 6 |
| Ad costs double | Cost per visitor × 2 from month 3 |
| Aggregator commission rises | Commission +5 points from month 6 |

| Scenario | Demand | CAC | Supply cost | Funding |
|---|---|---|---|---|
| Downturn | −25% | +40% | +15% | +6 months |
| Base | — | — | — | — |
| Boom | +20% | −15% | — | — |

**Test:** on the same seeds, survival in Downturn < Base < Boom; every shock lowers survival or leaves it equal.

### 7. `sensitivity.js` and `strategies.js`

**Build:**
- **Tornado:** each assumption at its low and then its high, with the others at likely; 1,000 runs each on the **same seeds**. Return `{ key, label, low, high, swing }`, sorted by swing.
- **Six strategies** on the same 5,000 seeds:

  | Strategy | What it changes |
  |---|---|
  | Lean launch | 0.5× marketing |
  | Aggressive marketing | 2× marketing |
  | Penetration price | Just above `panel.low` |
  | Value price | `panel.optimal` |
  | Premium price | Just below `panel.high` |
  | Raise at month 6 | Funding added at month 6 |

- If there is no panel yet, fall back to the council's pricing, then to likely × 0.85 / 1 / 1.2.
- **Recommendation:** the highest survival that meets the founder's minimum profit target, with a one-line reason.

**Test:** every run reuses the same seeds (assert that the seed is passed through); the recommendation is stable when the function is called twice.

### 8. `vanwestendorp.js`

**Build:** from the answers (too cheap, cheap, expensive, too expensive) build cumulative curves and find PMC, PME, OPP and IPP. Return the acceptable range [PMC, PME], the optimal price (OPP), `demandMultiplier(price)` and `trialShare = buyRate × 0.5` (× 0.3 for `b2b_saas`). Reuse the maths in `lib/sim/next.js` `vanWestendorp()` if it helps, but copy it into your folder.

**Test:** match a small dataset worked out by hand.

### 9. `bayes.js`

**Build:**
- `priorFromRange(low, likely, high, source)` returns Beta(α, β) with mean = likely. Strength: ai_guess about 10 (weak), benchmark and your_input about 40 (medium).
- `update({α, β}, n, k)` returns Beta(α + k, β + n − k).
- The engine samples rate assumptions (conversion, repeat rate, churn) from the posterior when `experiments[]` has entries for them.
- `evidenceScore(model, tornado) = 100 × Σ w × (1 − widthNow ÷ widthStart)`, where w = the assumption's share of total tornado swing and width = the P90 − P10 of its distribution.
- `testNext`: rank by tornado swing × remaining width.

**Test:** logging "200 visitors, 14 orders" on conversion narrows its P10–P90 and raises the score; the score stays between 0 and 100.

### 10. `capital.js`

**Build:** binary search over starting cash for the smallest amount that gives survival ≥ 70%, using 1,000 runs per step on a shared seed.

**Test:** converges to within ₹10,000 in 15 steps or fewer; a richer model needs less cash.

### 11. `index.js`

Export one entry point: `analyse(model, opts)` returns the summary, failure causes, class, main risk, tornado, scenarios, strategies, Evidence Score, test next and capital needed. This is all Shravanth and Suriya need.

### 12. Switch-over (Gate 1)

The screens call `client/src/lib/sim/next.js`. Its contract is in `docs/features/next.md`: keep the names and the return shapes. Write a short "how to point `next.js` at the new engine" note in your PR description, with a mapping like `failureAnalysis` → your `attribution` output and `verdictOf` → your `classify`. The integrator makes the edit.

---

## Definition of done

- [ ] All ten modules plus `index.js` exist, and every module has tests.
- [ ] `node --test client/src/features/simulate/engine/__tests__/` passes.
- [ ] `npm --prefix client run build` passes.
- [ ] 5,000 runs in a Worker; the page stays responsive while you drag a slider.
- [ ] Survival is defined once (month 24) and used everywhere.
- [ ] PR description includes the `next.js` switch-over note and the `zod` dependency.

## Gates

| Gate | You must have |
|---|---|
| First 30 minutes | Schema and fixtures pushed |
| Gate 1: engine in UI | Steps 2–7 merged; switch-over note given |
| Gate 2: feature freeze | Steps 8–10 merged |
| Gate 3: code freeze | Only bug fixes; tests green |
