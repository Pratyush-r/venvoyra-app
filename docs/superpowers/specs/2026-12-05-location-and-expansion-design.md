# Location and expansion: design

Date: 2026-12-05. Status: draft for approval. Branch: builds on `feat/custom-shock` (local, not pushed; nothing goes to `integrator` until the user has tested it).

## Why

Many Indian startups launch in a small town or a tier-2 city, prove the idea there, then expand. Today Venvyora treats every
place the same: the venture stores a city name the agents read as text, and the engine's `cityTier` is fixed at 1 and never
used. A millet kitchen in Karaikudi gets the same numbers as one in Chennai. Founders need to ask three things:

1. **Where am I launching**, and what does that place do to my costs, prices and market?
2. **Where do I want to expand, and when**: at a set month, or once the first place is profitable?
3. **What scale am I aiming for** (places open, monthly revenue or customers by a month), and how likely am I to get there?

The answers show in a new screen, in a printable location report, and in what the AI agents say.

## Goals

- A founder sets a launch place, up to three expansion places and a scale target. The simulation runs the whole path.
- Every place-driven number is visible, sourced or labelled a calibration choice, and editable.
- Outputs: survival (unchanged definition), chance of reaching the target and the month it typically happens, when each
  expansion opens and in what share of futures, revenue by place, and comparisons ("launch in a metro instead", "never expand",
  "expand at month 12").
- The agents know the places and judge the plan by them; the decision engine flags scaling before the first place has proved itself.
- Works with no AI key.

## Non-goals

- A per-city dataset (population, income, rent per named town). Place types only, plus optional AI adjustments.
- Relocating (closing the first place). Expansion adds places.
- Maps, live data, other countries or currencies.
- The original engine (`engineV1.js`): location runs on the v2 engine only, like custom shocks.

## Anti-goals (a failure even if it works)

- The AI produces a survival figure, a probability or any outcome number. It may only propose a place type and factor adjustments.
- A venture with no location set gets different numbers from today. (Tested: byte-identical outputs.)
- A factor nobody can trace: every factor has a source URL or is shown as "our calibration choice".

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen, with C)** | Place types (rural, small town, tier-2, metro) with sourced factors against a metro; the founder picks the type | Works offline, transparent, fits "no black-box agents". Two towns of one type look alike. |
| B | Per-city dataset (Census, RBI, rent data) | Precise where it exists, but a large sourcing job and thinnest exactly in the small towns this is for. |
| C | AI estimates each town's figures | Any town, but needs a key and is only a guess. |

The user chose A with C on top: place-type factors are the base; with a key, an agent proposes the type and per-town
adjustments for a named town, shown as editable `ai_guess` values. (User: "GO WITH YOUR IDEA", 2026-12-05.)

## The design

### 1. Place types and factors

Four types: `rural`, `town` (tier 3), `tier2`, `metro`. Each has a factor per field, relative to a metro (metro = 1):

| Factor | Scales | Direction expected |
|---|---|---|
| `fixedCosts` | rent and wages | lower outside metros |
| `unitCost` | cost to make or deliver one unit | somewhat lower (local labour), but can be higher for delivered inputs |
| `price` | price buyers accept | lower |
| `cac` | cost to win a customer | lower (cheaper reach, word of mouth) |
| `referral` | new customers per active customer | higher in small places |
| `marketSize` | reachable customers | much lower |
| `platformFee` | share taken by aggregators | builder's call whether to include (aggregators are absent in many towns) |

The factor values are not set here. The builder sources each one (candidates: MoSPI Household Consumption Expenditure Survey
2022-23 for urban/rural spending, Census urban classification, published commercial rent reports), records `source`, `url`,
`checked` date and `reliability` like `server/src/features/model/benchmarks/*.json`, and marks any value without a source as
`"source": "calibration"`. The screen shows which is which.

Canonical table: `server/src/features/model/benchmarks/places.json`. The client keeps a copy in
`client/src/features/simulate/engine/places.js`; a server test checks the two match (as `disaster.test.js` does for custom shocks).

### 2. Venture shape (stored in `venture.location`, optional)

```js
location: {
  launch: { name: 'Karaikudi', type: 'town' },
  expansions: [                       // 0 to 3
    { id, name: 'Madurai', type: 'tier2',
      start: { kind: 'month', month: 12 } | { kind: 'afterProfit', months: 3 },   // afterProfit: N months profitable in a row, company-wide
      setupCost: 800000,              // one-off, paid the month it opens
      marketing: 40000,               // monthly marketing for that place
      overrides: { price: { low, likely, high }, ... } },   // founder or AI edits; otherwise derived (below)
  ],
  target: { kind: 'places' | 'revenue' | 'customers', value: 3, by: 36 },
  adjustments: { [placeId]: { factor: value, reason, source: 'ai_guess' } },   // option C, editable
}
```

No `location` means no change anywhere.

### 3. How an expansion place gets its numbers

The founder's assumption sheet describes the **launch** place. For an expansion place, each affected assumption is the launch
value times `factor[expansion type] / factor[launch type]` (adjusted by any AI or founder adjustment), unless the founder set an
override range. Because it is a ratio of the same draw, an optimistic future is optimistic in both places: the business is the
same business. Overrides are sampled on their own sub-stream (`subRng`), so adding one never changes other draws.

### 4. Engine (`client/src/features/simulate/engine/`)

- New `places.js`: the factor table, `placeValues(launchValues, launchType, place)`, normalisation and clamping of a location.
- `run.js` tracks active customers **per open place**. Each place has its own market ceiling, capacity (an added place brings
  its own capacity: a new outlet; builder's call for SaaS, where capacity may be shared), price, unit cost, CAC, referral,
  fixed costs and marketing. Revenue and costs are summed; cash, failure, break-even and the bridge rule are company-wide as now.
- An expansion opens at its month, or the month after the company has had N profitable months in a row (never, if that never
  happens). On opening: `setupCost` is paid; fixed costs and marketing for that place start.
- Shocks and scenarios apply to every open place (a custom shock may later get a place filter; not in this version).
- `montecarlo.js` adds: `places[]` (share of runs that opened it, median opening month, revenue p10/p50/p90 by month),
  `target` (share of runs reaching it by `by`, median month reached), using the same seeds.
- `legacy.js` maps `venture.location` into the model; the facade is unchanged.
- Performance: 5,000 runs with three expansions stay under the existing 2-second test.

### 5. Comparisons (common random numbers)

- **Where to launch:** the same plan with the launch type swapped to each other type (assumptions rescaled by the factor ratio).
- **When to expand:** never / the founder's plan / month 6, 12, 18 / after 3 profitable months.
Each shows survival, chance of reaching the target and median cash at month 36.

### 6. Screen: `client/src/features/places/` (route `/app/places`, sidebar "Places and scale")

New feature folder per CLAUDE.md; reuses `Card`, `Input`, `Button`, `Badge` and the charts.

```
Places and scale
+------------------------------+---------------------------------------------+
| Launch  [Karaikudi ] [Town v]| Reach 3 places by month 36:  41%            |
|   factors vs a metro (source)| Survival 3 years: 68%   Madurai opens: m14  |
| Expand  [Madurai ] [Tier-2 v]| (median, in 77% of futures)                 |
|   when  (o) month 12          | [revenue by place, stacked, 36 months]      |
|         ( ) after 3 profitable| Where to launch   town 68% | tier-2 61% ... |
|   setup ₹8.0L  marketing ₹40k | When to expand    never 74% | m12 68% ...   |
| + add a place (max 3)         |                                             |
| Target [3] [places v] by [36] | [Location report]  [Download PDF]           |
| [Suggest for this town] (AI)  |                                             |
+------------------------------+---------------------------------------------+
```

"Suggest for this town" calls the agent (section 7); without a key it says so and the founder picks the type.
The printable **location report** (same print approach as the Investor report: `window.print()`, print styles) holds: the plan,
the factors with sources, the results above, the comparisons, the location checks from the decision engine, and the limits.
The Investor report gains one "Location plan" section when a location is set (a few lines; otherwise unchanged).

### 7. Agents (`server/src/features/model/`)

- `POST /api/model/place { town, template, context? }` -> `{ mode: 'ai', type, adjustments: { factor: { value, reason } } }`,
  adjustments clamped to 0.5x to 2x of the type's factor; or `{ mode: 'fallback', note }`. Same pattern as `/disaster`.
- `/build` (Model Builder) accepts `launch` and drafts the sheet for that place, and its benchmarks block carries the place factors.
- Council, panel and committee receive a `location` block in the context (places, types, factors, place-level results, target
  chance). Prompts gain one instruction: judge the launch place on its own figures, and treat expansion as a separate risk.
  The synthetic buyer panel draws buyers from the launch place type.
- `decide.js` adds **location checks**, pure code, shown with the decision (the seven-mistake audit is unchanged):
  `scaling_before_proof` (an expansion scheduled before the median break-even month, or opening in more than half the futures
  before the company is profitable) and `thin_market` (the launch place's market ceiling binds in more than half the futures).
  They are findings, not ceilings on the verdict (builder's call to propose a ceiling later).
- Client context: `features/model-api/api.js` `modelContext()` adds the location block. Shared core `lib/sim/context.js` is
  not changed (CLAUDE.md); if a change there turns out to be needed, it is written up for the integrator instead.

### 8. Flag

Location needs the v2 engine. With the flag off, the Places screen explains that and offers the same "Switch on the new
engine" button as the custom-shock box.

## Testing

- Engine: no location gives identical results; factors and ratios; an expansion opens only at its trigger; `afterProfit`
  never opens when the company is never profitable; setup cost lands once; per-place market and capacity limits; the target
  probability and median month; comparisons use common random numbers; 5,000 runs with three expansions under 2 s.
- Server: `places.json` matches the client table and every factor has a source or `calibration`; `/place` clamps and falls
  back with no key; context carries the location block; the two location checks fire on built fixtures and stay quiet otherwise.
- Browser: set Karaikudi (town) -> Madurai (tier-2) at month 12 -> target 2 places; results, comparisons, print preview, and
  every existing screen still loads with a location set.

## Calls made in writing this (check these)

- Changing the launch type does not rescale the founder's assumption sheet: the sheet is their own numbers for their own
  town. The type only sets the ratios for expansion places and the "where to launch" comparison.
- Each place has its own adoption clock (Bass curve) starting the month it opens.
- An `afterProfit` expansion also waits until cash covers its setup cost; a month-based one opens on its month regardless,
  and its setup cost can push the company under (that is a real risk the founder should see).
- The target counts the launch place: "3 places" means the launch place plus two expansions. A revenue or customer target is
  met if any month up to `by` reaches it.
- Survival, failure and the 3-month funding bridge stay company-wide; a weak expansion can sink a healthy launch place.

## Left to the builder

The factor values and their sources; whether `platformFee` gets a factor; capacity sharing for SaaS; exact chart choices;
copy. Each choice is listed in the engine README with its reason.
