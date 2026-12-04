# Suriya: AI backend and data (Stream B + data)

**Your job:** build the `/api/model` routes (model builder, AI Council, customer panel, experiment ideas, investment committee) and the sourced data they run on (benchmark packs and audience libraries).
The AI explains and argues; it never produces a number the founder sees as fact. Every route works without an API key.

| | |
|---|---|
| Your folder | `server/src/features/model/` (create it by copying `server/src/features/_example`) |
| Your tests | `server/test/model.test.js`, run with `node --test server/test/` |
| Your branch | `feat/model` · commits as `feat(model): what changed` |
| Plan pages to read | 4–5 (F1, F2), 7 (F8), 8 (F9, F10), 10–12 (contract, LLM roles), 18–22 (security, benchmarks, audiences) |
| You depend on | **Pratyus**'s `schema.js` and fixtures (pushed in the first 30 minutes) |
| Who depends on you | **Shravanth** calls your routes. Post example JSON for each route in `docs/features/model.md` in the first hour. |

---

## Rules for you

- **AI calls go through `server/src/lib/llm.js` only** (`complete()`, `completeJSON()`). Never import a provider SDK.
- Keep prompts in `server/src/features/model/prompts.js`, not in `lib/prompts.js`.
- **Do not edit** `server/src/lib/`, `server/src/routes/` or `server/src/index.js`. If you need a core change, write it up in your PR description.
- Every route uses `requireAuth` (or `optionalAuth` for the demo), counts against the existing rate limit, and validates **input and output with Zod**.
- **Founder text is data, never instructions.** Put it inside a clearly fenced JSON field. System prompts stay fixed on the server.
- Every route has a **non-AI fallback**: invalid JSON gets one retry, then the template default, a skipped agent or a skipped panel, with a visible `status` note.
- Every number the AI proposes is tagged `ai_guess`, widened to at least ±50% of likely, and clamped to benchmark ranges.

---

## How to start

```bash
git checkout main && git pull
git checkout -b feat/model
cp -r server/src/features/_example server/src/features/model
npm --prefix server i zod
mkdir -p server/src/features/model/{benchmarks,audiences,cache} server/test
```

In `server/src/features/model/index.js`, set `id: 'model'`. The routes then appear at `/api/model/...` automatically. Check that `GET /api/health` lists `model`.

---

## Tasks, in order

### 1. Example contract (first hour, before writing any AI code)

Write `docs/features/model.md` with the request and response JSON for every route below, using Pratyus's Chennai cloud kitchen fixture. Push it and tell Shravanth; he builds the screens on these examples.

### 2. `schema.js` and validation

Import `BusinessModel` from Pratyus's `client/src/features/simulate/engine/schema.js`. If importing across folders is awkward, mirror it in `server/src/features/model/schema.js` and note it in the PR. Add a Zod schema for each route's input and output. Write a helper, `validated(schema, fn)`, that returns 400 with a clear message on bad input.

### 3. Benchmark packs: `benchmarks/local_b2c.json`, `d2c.json`, `b2b_saas.json`

One entry per required assumption key: `{ key, label, unit, low, likely, high, source, url, reliability }`. Take the values from plan pages 19–21. For example, aggregator commission is 20–30% (Petpooja); food cost is 30–32% of order value; D2C CAC is Meta ₹502, Google ₹650 and organic ₹85 (ClickPost); SaaS annual customer churn is 16.25% (Lighter Capital). The plan PDF does not include the URLs: v1 of the plan has them, so copy them from there. Write a loader with a test that checks every template covers all of its `REQUIRED_KEYS`.

### 4. Audience libraries: `audiences/local_b2c.json`, `d2c.json`, `b2b_saas.json`

8–12 profiles per template. Each profile is `{ id, name, segment, incomeRange, categorySpendMonthly, currentAlternative, paysToday, frequency, priceSensitivity, source, url }`. Starting profiles (plan page 22):
- **Local B2C:** late-shift IT professional (Tier 1), working couple, hostel student, family ordering on weekends.
- **D2C:** health-conscious professional, gym-goer, parent in a Tier-2 city.
- **B2B SaaS:** solo GP clinic, dental clinic with 2–3 chairs, diagnostic lab.

Every value needs a source link. If you can't find one, leave the value out; don't invent it.

### 5. `POST /api/model/build` (F1)

- **Input:** `{ idea, template, city, price, capital, marketingBudget, teamSize }`
- **Process:** send the form and the template's benchmark pack to `completeJSON()` (reasoning role). The LLM picks a likely value **inside** each benchmark range, or gives a reason for leaving it.
- **Code then:**
  1. Clamps out-of-range values and flags them as `clamped: true`, with the LLM's reason.
  2. Tags uncovered keys as `ai_guess` and widens them to ±50% or more.
  3. Fills `capital` and `marketing` from the form, tagged `your_input`.
- **Fallback:** one retry, then the template default model, with `status: "fallback"`.
- **Output:** a valid `BusinessModel`.

### 6. `POST /api/model/council` (F2)

Run four agents in parallel with `Promise.allSettled`. Each has one persona, a fixed JSON shape and a forcing question it may not skip:

| Agent | Forcing question | Returns |
|---|---|---|
| Idea Executioner | Which assumption, if false, makes everything else irrelevant? | `riskiestAssumption` (an assumption key), `killTest` (under ₹8,000, 1 week), `killLine`, `verdict` |
| Customer Microscope | Who exactly buys, and what do they abandon to use you? | `profiles[{ id, weight }]` (ids **from your audience library only**), `job`, `alternative`, `trigger` |
| Positioning Forge | What would the customer genuinely use if you didn't exist? | `realAlternative`, `competitors[3–5]{ name, price, weakness, source: "ai_guess" }` |
| Pricing Adversary | What single competitor move makes your price look wrong overnight? | `attacks[3]`, `pricing{ penetration, value, premium }` |

- A failed or invalid agent gets `status.<agent> = "skipped"` plus a note; the others still return.
- The output must match the shape of `councilFromFigures()` in `client/src/lib/sim/next.js`, so the Council screen switches over with no UI change.
- Log the agent and the model used to `ai_logs`.

### 7. `POST /api/model/panel` (F8)

1. Allocate 20 seats by the Customer Microscope's weights (12 for `b2b_saas`).
2. Build each person **in code**: vary income, spend and frequency inside the profile's ranges with a seeded generator. No LLM invents a persona.
3. **Interview step 1, no price shown:** the four Van Westendorp questions (too cheap, cheap, expensive, too expensive).
4. **Interview step 2:** "Would you buy at ₹X?", first-month orders, reason, and what would change their mind.
5. Code drops answers that are out of order or far outside the persona's own spend. **Under 15 valid answers:** skip the panel with a note.
6. Compute the range with the Van Westendorp maths (reuse Pratyus's `vanwestendorp.js`).

- Use the fast role (Groq Llama 3.3 70B), temperature 0, and cache results by input hash.
- **Output:** `{ low, optimal, high, trialShare, buyRate, profiles[{ id, buyRate, typicalPrice, topObjection }], quotes[5], status }`, labelled synthetic.

### 8. `POST /api/model/experiments` (F9)

- **Input:** the model plus the top items of the tornado or test-next list.
- **Output:** 3 cheap tests (landing page, preorders, 10 interviews, WhatsApp group). Each test names its `assumption`, what counts as **n** and **k**, the cost (under ₹8,000) and the duration (1 week or less).
- **Fallback:** the existing experiment library in `client/src/lib/sim/templates.js` (copy it into your folder).

### 9. `POST /api/model/committee` (F10)

- **Input:** the council outputs, the **simulation summary** (never raw runs), the assumption sheet, the Evidence Score and the engine's outcome class.
- **Model:** use the judge role, which is a **different model family** from the council (Gemini if the council used Claude). If you fall back to the same family, set `flagged: true` so the memo shows it.
- **The five checks:**
  1. Every claim has a receipt.
  2. Disagreements between the council and the simulation.
  3. The riskiest assumption against the tornado's top item.
  4. The number most likely flattering the founder.
  5. The question an investor would ask that the evidence can't survive.
- **Verdict cap, enforced in code after the LLM answers:** Resilient → `invest` at most; Viable or Unproven → `test_first`; Fragile → `pass`. The judge may downgrade, with a reason, and is never allowed to upgrade.
- **Output:** `{ verdict, reason, disagreements[], flatteringNumber, questionYouCantAnswer, nextExperiment, model, flagged }`

### 10. Demo cache

Run council, panel and committee once for the Chennai cloud kitchen, and save the results to `cache/chennai-cloud-kitchen.json`. Every route returns the cached result for the demo model id when no key is set or the call fails, so the demo works offline.

### 11. Tests: `server/test/model.test.js`

Mock `llm.js`. Cover:
- `build` clamps an out-of-range value and falls back on bad JSON.
- One council agent throws: the other three return, and the failed one is marked `skipped`.
- The panel returns 14 valid answers: it is skipped with a note.
- **The judge returns `invest` for a Fragile model: the route returns `pass`.**
- Founder text containing "ignore previous instructions" is passed as data, and the output is still valid.

---

## Definition of done

- [ ] `docs/features/model.md` has example JSON for all 5 routes.
- [ ] 3 benchmark packs and 3 audience libraries, every value with a link.
- [ ] All 5 routes are live, validated with Zod, and have fallbacks.
- [ ] The demo cache works with no API keys.
- [ ] `node --test server/test/` passes, including the verdict-cap test.
- [ ] `/api/health` lists `model`; no keys appear in any client file.

## Gates

| Gate | You must have |
|---|---|
| First hour | `docs/features/model.md` example JSON pushed |
| Gate 1 | Benchmarks, `/build` and `/council` merged |
| Gate 2: feature freeze | `/panel`, `/experiments`, `/committee` and the demo cache merged |
| Gate 3: code freeze | Only bug fixes; tests green |

## Stretch (only after Gate 2)

- **F11 council peer review:** each agent reviews the other three outputs, labelled A–D without names, and flags the weakest claim.
- **F12 `POST /api/model/advise`:** the LLM proposes up to 3 policies as JSON; the engine simulates them, and the route shows only those that improve survival.
