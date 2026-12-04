# Shravanth: Screens (Stream C)

**Your job:** finish every screen a judge sees, from the idea form through to the investment memo. Build on fixtures and example JSON first, then switch to the live engine and API at Gate 1.
Most screens already exist. Your work is adding the parts of plan v2 they're missing, and making each one survive with the API down.

| | |
|---|---|
| Your folders | `client/src/features/{idea,council,assumptions,overview,simulate,risks,strategies,panel,validate,reports}` |
| Your branch | `feat/screens` (or one branch per screen, e.g. `feat/strategies`) · commits as `feat(<id>): what changed` |
| Plan pages to read | 3 (user flow), 4–8 (what the founder sees, F1–F10), 14 (outputs), 27 (demo path) |
| You depend on | **Pratyus**: fixtures now, then the engine through `client/src/lib/sim/next.js`. **Suriya**: example JSON in `docs/features/model.md`, then the live `/api/model/*` routes. |
| Who depends on you | The judges. The demo path on plan page 27 must work end to end. |

---

## Rules for you

- Use the UI kit `@/components/ui/index.jsx` (Card, InkCard, CardHead, Button, Badge, Progress, Stat, Segmented, Empty, PageHeader) and the charts in `@/components/venture/charts.jsx`. Don't build new versions of these.
- Use `useVenture()` from `@/lib/venture.jsx` for state. Screen numbers come from the functions in `@/lib/sim/next.js` (contract in `docs/features/next.md`).
- **Design (from `DESIGN.md`):**
  - Use tokens only (`bg-ink`, `text-ink-3`, `border-rule`, `text-up`, …): no raw hex, gradients or emoji.
  - Black is the only accent. Green = money in or good, amber = review, red = wrong.
  - At most **one `InkCard`** per screen.
  - Every number gets the `num` class, Indian grouping via `inr()` / `lakh()` and a unit. Never invent a number: show data, or a value labelled as a sample.
- Every screen needs an **empty state**, and has to work, or say exactly which service it needs, when the API or ML service is down.
- **Do not edit** `client/src/components/`, `client/src/lib/`, `client/src/styles/` or `App.jsx`. If you need a change there, write it up in your PR description.
- Every chart gets a one-line text summary for screen readers.

---

## How to start

```bash
git checkout main && git pull
git checkout -b feat/screens
npm --prefix client i          # if not done
npm run dev:noml               # web on :5173, API on :5000
```

Sign in with `demo` / `demo123`. Click through every screen once before changing anything.

---

## Tasks, in order

### 1. Hide the old finance screens (first 30 minutes)

In `client/src/features/{transactions,import,scan}/index.js`, make sure each has `disabled: true`. Judges should see only PS3 screens.

### 2. New idea: `features/idea` (F1)

- Form fields: idea (2–3 lines), **template** (Local B2C / D2C product / B2B SaaS, as a `Segmented`), city, price, starting capital, monthly marketing budget, team size.
- One button, **Build my model**. It calls `api('/model/build', …)` and shows progress while waiting.
- If the API is down, the AI fails, or no key is set: open the closest sample and say "Opened a sample. Add an LLM key in Settings to draft your own."
- After building, go to the Council screen.

### 3. AI Council: `features/council` (F2)

- Four analyst cards: Idea Executioner, Customer Microscope, Positioning Forge, Pricing Adversary. Each card shows its verdict line, key finding and forcing question, and the tag **AI guess, please confirm**.
- If `status.<agent> === "skipped"`, show a muted card: "This analyst couldn't answer. The rest of the council still ran."
- The competitor list shows name, typical price and weakness, each tagged AI guess.
- Data: use `api('/model/council')` when it's live, and `councilFromFigures()` from `next.js` offline. Both have the same shape.

### 4. Assumptions: `features/assumptions` (F3)

- Every row shows low / likely / high, unit, the **source chip** and a one-line reason, with a slider.
- Source chips:

  | Tag | Look |
  |---|---|
  | Evidence | Green |
  | Your input | Solid black outline |
  | Benchmark | Grey, with a link to `url` |
  | AI guess | Amber, with "please confirm" |

- Editing a value retags it **Your input**. Flag clamped values with the LLM's reason.
- **Cost breakdown** view: startup vs monthly, and fixed vs variable. Use `costBreakdown()`.

### 5. Main results: `features/overview` and `features/simulate` (F4)

Add whatever is missing from this list:
- **Verdict card** (the one `InkCard`): "X% chance you're still operating at month 24", the outcome class (Fragile / Unproven / Viable / Resilient), default alive or default dead, and the main risk.
- **Cash fan chart and revenue fan chart** side by side (P10 / P50 / P90 over 36 months). The revenue fan chart is new.
- **Best / realistic / worst cards** (P90 / P50 / P10): revenue, break-even month, runway, cash needed.
- **Monthly burn bar**, with a runway marker.
- **Monthly profit-and-loss table** (new): revenue, variable costs, fixed costs, marketing, profit and cash per month, with a `Segmented` toggle for best / realistic / worst.
- Sliders for price, marketing and capital, debounced about 100 ms. Once Pratyus's worker is in, the page must not freeze while you drag.

### 6. What kills you: `features/risks` (F5 + F6)

- **Failure causes:** bars for ran out of cash / no demand / outcompeted, each next to the CB Insights shares (38% / 35% / 20%, with the source named).
- **Shock toggles** for all 5 shocks: competitor price war, supply cost +30%, funding delayed 6 months, ad costs doubling, aggregator commission rising. Each shows survival before → after.
- **Downturn / Base / Boom** in three columns: survival, runway and break-even. State the scenario values on screen, as "our calibration, not measured".
- **Tornado chart:** which assumption moves survival most.
- **Bottleneck log:** which limit is hit first (capacity, marketing budget or cash), and in which month.

### 7. Strategies: `features/strategies` (F7)

- Six strategy cards with survival, break-even month and runway for each.
- Highlight the recommended one, with the reason taken from the engine, for example: "Value price at ₹249: survival 64% vs 58% today."
- When Pratyus's version lands, update the labels to: lean launch, aggressive marketing, penetration price, value price, premium price, raise at month 6.
- The recommendation comes from engine output, never from an LLM.

### 8. Customer panel: `features/panel` (F8)

- The label is always visible: **Synthetic panel: a first read, not real demand.**
- **Price range bar:** low, optimal and high, with the founder's price marked on it.
- One card per audience profile: buy rate, typical acceptable price, top objection.
- Five quotes.
- If `status === "skipped"`, show "Fewer than 15 usable answers, so the panel was skipped. Pricing strategies use template price points."
- Button: **Apply range to price assumption** (already exists; keep it).

### 9. Validate: `features/validate` (F9)

- A **Log a result** form: pick the assumption, then enter n (for example, 200 visitors) and k (for example, 14 orders).
- After logging: the fan chart visibly narrows, the Evidence Score rises, and the class can move up (Unproven → Viable). Animate the change briefly.
- **Test this next**, ranked by impact × remaining width. If the engine's top pick differs from the Idea Executioner's, say so.
- Experiment suggestions come from `api('/model/experiments')`, falling back to the built-in library.

### 10. Investment memo: `features/reports` (F10)

Reuse the existing print-to-PDF report and turn it into a memo of 3 pages or fewer:
1. **Verdict:** Invest / Test first / Pass, with the reason. Show "(judge fell back to same model family)" if `flagged`.
2. **Assumptions** with their source tags.
3. **Fan charts** for cash and revenue.
4. **Stress and scenario** results.
5. **Failure causes** and the main risk.
6. **Evidence Score**.
7. **Council vs simulation disagreements**.
8. **Next experiment**.
9. **The question you can't answer**.

The data comes from `api('/model/committee')`; numbers always come from the engine, never from the LLM text. **Download PDF** must produce the memo.

---

## Demo path to check before every push (plan page 27)

1. Type the cloud kitchen idea → four council cards appear (cached) → the assumptions fill with source tags.
2. Simulate → survival %, main risk, and the worst-case month when cash runs out on the cash chart.
3. Switch to Downturn → survival drops; the tornado's top item is shown.
4. Open Strategies → the recommendation appears, with its survival next to today's.
5. Log "200 visitors, 14 orders" → the fan narrows, the Evidence Score rises, the class moves up.
6. Open the memo → the verdict, one disagreement, and the question you can't answer.

Run it once with the **keyboard only**, and once with the API stopped.

---

## Definition of done

- [ ] All 10 screens show everything listed above.
- [ ] Every screen has an empty state and a clear "needs X" message when a service is down.
- [ ] Design rules hold: tokens only, one InkCard per screen, `num` and `inr()` on every figure.
- [ ] The demo path works end to end, including keyboard-only.
- [ ] `npm --prefix client run build` passes.
- [ ] Checked at 1440 px and 1100 px wide.

## Gates

| Gate | You must have |
|---|---|
| First 30 minutes | Old screens disabled |
| Gate 1: engine in UI | Steps 2–6 done on fixtures; switch to the live engine |
| Gate 2: feature freeze | Steps 7–10 done; switch to the live `/api/model/*` routes |
| Gate 3: code freeze | Only bug fixes; the demo path is clean |
