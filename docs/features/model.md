# Model agents (v2 plan, Stream B): `/api/model`

**Branch:** `integrator` · **Files:** `server/src/features/model/` · **Tests:** `npm --prefix server test` or `node --test 'server/test/*.test.js'` (155 with a fake model and the core Vertex tests; no key needed. Node 26 rejects a bare directory, so `node --test server/test/` fails)
**Status:** every route live with Zod on each request and response and a non-AI fallback on each AI route; the decision engine (`/decide`, `/predict`) is pure code. Checked live on Gemini 3.5 Flash through Vertex AI (Dec 2026).

Code map: `index.js` routes · `contract.js` request/response schemas · `http.js` `validated()` · `prompts.js` every system prompt ·
`agents.js` agent roles · `businessModel.js` mirror of the BusinessModel contract · `fallbacks.js` answers without AI ·
`fixtures/chennai-cloud-kitchen.json` the demo fixture.

## Agents and routes

| Feature | Agent | Forcing question (v2 plan) | Route | Endpoint |
|---|---|---|---|---|
| F1 | **Model Builder** | none: drafts the sheet from the idea | `council` | `POST /build` |
| F2 | **Idea Executioner** | Which assumption, if false, makes everything else irrelevant? Also triages flaws (fixable or fatal) | `council` | `POST /council` |
| F2 | **Customer Microscope** | Who exactly buys, and what do they abandon to use you? | `council` | `POST /council` |
| F2 | **Positioning Forge** | What would the customer genuinely use if you didn't exist? Also names the binding constraint and up to two second acts | `council` | `POST /council` |
| F2 | **Pricing Adversary** | What single competitor move makes your price look wrong overnight? | `council` | `POST /council` |
| F8 | **Panel interviewer** | 4 Van Westendorp questions, no price shown; then "would you buy at ₹X?" | `panel` | `POST /panel` |
| F9 | **Experiment ideas** | three cheap tests for the riskiest assumptions | `experiments` | `POST /experiments` |
| F10 | **Investment Committee** | five checks (below) | `committee` | `POST /committee` |
| n/a | **Confidence report** | pure code, no AI call | none | `POST /confidence` |
| n/a | **Final decision engine** | pure code: weighs every agent's vote | none | `POST /decide`, `POST /predict` |

Every route (council, committee, panel, experiments) runs on Gemini; see "Models" below.

## Rules for every route

- **Models:** Vertex AI first; see "Models" below.
- **Auth:** `requireAuth`. With no Supabase env (demo mode) requests pass as the demo user.
- **Rate:** 30 requests a minute per client on `/api/model` (core's `/api/ai` limiter does not cover this path).
- **`mode`:** every response has `data.mode`: `"ai"` when a model answered, `"fallback"` when it was built without AI (no key, or an unusable answer). A fallback has `data.note` saying why. Show it, with an "AI not used" tag.
- **Errors:** `400 { "error": "<field>: <problem>" }` for a bad request · `429` over the rate limit · `500` only for a server bug (including a response that broke its own schema). A missing or failing AI is never an error.
- **`context`** is the client's `aiContext(venture, results)` plus `engine_verdict` (client names) or `outcome_class` (plan names), with optional `strategies` and `failure_causes`, exactly as the Council screen builds it. `input` is accepted as another name for `context`.
- **`template`:** `kitchen | d2c | saas` (or `local_b2c | b2b_saas`). On context routes it may be left out; it is then read from `context.idea.type` (`Local B2C`, `D2C product`, `Simple SaaS`).
- **Outcome class:** client `Rethink` → Fragile; `Risky` → Viable if `results.evidence_score_pct` ≥ 40, otherwise Unproven (no score counts as low); `Unproven` and `Viable` keep their names.

## Models: Gemini on Vertex AI for every agent (`routes.js`)

Every route (`LLM_ROUTE_COUNCIL`, `_COMMITTEE`, `_PANEL`, `_EXPERIMENTS`) defaults to:
`vertex:google/gemini-3.5-flash` (asia-south1) → `vertex:google/gemini-3.5-flash|global` → `gemini:gemini-3.6-flash` (AI Studio key).

- **Agents differ by role, not by model.** Each has its own fixed system prompt, forcing question and JSON shape in `prompts.js`. The judge's independence comes from its role (check receipts, never score quality) and the verdict cap enforced in code, **not** from a second model family, and every committee answer says so in `judgeIndependence` (below).
- **Judge independence (`model-metadata.js`).** Every committee answer (`/committee` and `/predict`'s `committee`) carries:
  `judgeIndependence: { councilProvider, judgeProvider, councilFamily, judgeFamily, independent, flagged, reason, basis }`, with `flagged = !independent`.
  - The family comes from the **model name**, not the host: Gemini on AI Studio and on Vertex are one family, Claude on Vertex is Claude, and versions never matter (`gemini-3.5-flash` and `gemini-3.6-pro` are one family). A host alone (`vertex`, `groq`, `openrouter`, `ollama`) is unknown.
  - `independent: true` only when every family on both sides is known and the sides share none. Unknown on either side, or no AI judge, is flagged.
  - The judge is the model that actually answered. The council is, by `basis`: `this_request` (the analysts that answered in this `/predict` call), `configured_route` (a standalone `/committee`: the server's configured council route), `saved_answer` (the demo cache: the models the saved run recorded) or `no_judge` (rule-based answer).
  - `council_providers` sent by a caller is still accepted but **ignored** for this: a caller could claim any family.
  - With the shipped routes (all Gemini) every live answer is `flagged: true` and its reason is added to `notes`. `GET /meta` returns `judge_independence` for the configuration alone. `sameFamilyAsCouncil` stays as before, now `true` only when both families are known and the same.
- **Setup:** `server/.env` needs `VERTEX_PROJECT` (project number works), `VERTEX_LOCATION=asia-south1` and `VERTEX_API_KEY` (a Vertex API key; Gemini accepts keys). Needs the core change on branch `core/vertex-provider`; until it is merged the router skips `vertex` and the Gemini API entry answers.
- **Checked live (Dec 2026, on the team project):** `gemini-3.5-flash` answers in asia-south1 through the OpenAI-compatible endpoint with the key; `gemini-3.6-flash` answers 404 there; the global endpoint once refused with "requires an eligible paid billing account", so Mumbai is first.

## Request context
`context` is the client's `aiContext(venture, results)` plus `outcome_class`: `Fragile | Unproven | Viable | Resilient`. The client's older names are accepted (`Rethink`, under 45% survival, counts as `Fragile`; `Risky`, 45% to 70%, counts as `Viable` when `results.evidence_score_pct` is 40 or more and `Unproven` otherwise; both have the Test first ceiling). It is rebuilt field by field before any prompt sees it. `template` is `kitchen | d2c | saas` (also `local_b2c`, `b2b_saas`).

## What each endpoint returns

Every response also carries `mode` (`ai` | `fallback`) and, for a fallback, a `note`; examples of each are below.

- `POST /council` returns `{ data: { council, competitors, cards[], agents[], complete } }`. `council` follows the v2 BusinessModel block: `executioner {riskiestAssumption, killTest, killLine}`, `customer {profiles[{id, weight, job, alternative, trigger}]}`, `positioning {realAlternative}`, `pricing {penetration, value, premium, attacks}`, plus `status` per agent (`ok | skipped`). Each also carries `verdict` and `finding` for its card. `competitors` is `[{name, price, weakness, source:'ai_guess', confirm:true}]`.
- `POST /panel` returns `{ status:'ok', seats, valid, low, optimal, high, trialShare, buyRate, demandMultipliers[], byProfile[], quotes[5], label }` or `{ status:'skipped', note }`.
- `POST /experiments` returns `{ targets[], experiments[{assumption, test, durationDays, costInr, passIf}] }`. **Code** ranks the targets (tornado share × how wide the range still is); the AI only writes the tests.
- `POST /decide` and `POST /predict` return the prediction report described above (`/predict` returns `{ report, council, competitors, cards, panel, committee, notes }`, so a screen gets the agents' outputs as well as the decision).
- `POST /committee` returns `{ verdict: Invest|Test first|Pass, model_verdict, max_verdict, capped, memo, receipts[], disagreements[], riskiest_vs_tornado, flattering_number, question_you_cant_answer, conditions[], judge, sameFamilyAsCouncil, judgeIndependence, notes }`.
- `POST /build` returns `{ name, oneLiner, unit, assumptions[{key, low, likely, high, source, note, ref?, flag?}], missing[], competitors[], caveats[] }`.

## The demo fixture: Chennai cloud kitchen

`fixtures/chennai-cloud-kitchen.json`, generated by the client engine from the kitchen **sample** template (`node server/src/features/model/fixtures/generate.mjs`). Every figure is simulation output on sample assumptions, not market data. This `context` is the request body for `/council`, `/panel`, `/experiments` and `/committee`:

```json
{
  "template": "kitchen",
  "context": {
    "idea": {
      "name": "Millet bowl cloud kitchen",
      "city": "Chennai",
      "type": "Local B2C",
      "pitch": "Healthy millet bowls for office workers in OMR, sold on Swiggy, Zomato and our own WhatsApp line.",
      "unit": "order"
    },
    "decisions": {
      "price_multiplier": 1,
      "marketing_per_month_inr": 60000,
      "capital_inr": 1500000,
      "shocks_on": []
    },
    "assumptions": [
      {
        "key": "price",
        "label": "Price",
        "unit": "₹",
        "low": 199,
        "likely": 229,
        "high": 269,
        "source": "user"
      },
      {
        "key": "unitCost",
        "label": "Cost per unit",
        "unit": "₹",
        "low": 95,
        "likely": 110,
        "high": 130,
        "source": "benchmark"
      },
      {
        "key": "platformFee",
        "label": "Platform and payment fees",
        "unit": "%",
        "low": 0.15,
        "likely": 0.2,
        "high": 0.25,
        "source": "benchmark"
      },
      {
        "key": "ordersPerCustomer",
        "label": "Purchases per customer",
        "unit": "×",
        "low": 2,
        "likely": 3.2,
        "high": 5,
        "source": "ai"
      },
      {
        "key": "cac",
        "label": "Cost to win a customer",
        "unit": "₹",
        "low": 120,
        "likely": 220,
        "high": 400,
        "source": "ai"
      },
      {
        "key": "churn",
        "label": "Customers lost each month",
        "unit": "%",
        "low": 0.12,
        "likely": 0.18,
        "high": 0.28,
        "source": "ai"
      },
      {
        "key": "referral",
        "label": "Word of mouth",
        "unit": "%",
        "low": 0.04,
        "likely": 0.08,
        "high": 0.12,
        "source": "ai"
      },
      {
        "key": "marketSize",
        "label": "Reachable customers",
        "unit": "#",
        "low": 15000,
        "likely": 30000,
        "high": 60000,
        "source": "user"
      },
      {
        "key": "capacity",
        "label": "Capacity",
        "unit": "#",
        "low": 4500,
        "likely": 6000,
        "high": 7500,
        "source": "user"
      },
      {
        "key": "fixedCosts",
        "label": "Fixed costs",
        "unit": "₹",
        "low": 160000,
        "likely": 190000,
        "high": 230000,
        "source": "user"
      },
      {
        "key": "startupCost",
        "label": "Launch cost",
        "unit": "₹",
        "low": 600000,
        "likely": 800000,
        "high": 1100000,
        "source": "user"
      }
    ],
    "results": {
      "runs": 2000,
      "survival_3y": 0.69,
      "break_even_by_month_18": 0.69,
      "runs_out_in_year_1": 0.31,
      "median_break_even_month": 6,
      "median_month_cash_runs_out": 4,
      "capacity_bottleneck_share": 0.62,
      "capacity_bottleneck_first_month": 11,
      "cash_month_36_inr": {
        "p10": -243534,
        "median": 4221348,
        "p90": 8952704
      },
      "scenarios": [
        {
          "name": "Worst case",
          "cash_out_month": 2,
          "break_even_month": null,
          "lowest_cash_inr": -9281689
        },
        {
          "name": "Realistic",
          "cash_out_month": null,
          "break_even_month": 5,
          "lowest_cash_inr": 272091
        },
        {
          "name": "Best case",
          "cash_out_month": null,
          "break_even_month": 1,
          "lowest_cash_inr": 1014125
        }
      ],
      "what_drives_outcome": [
        {
          "assumption": "Price",
          "share": 0.22
        },
        {
          "assumption": "Cost to win a customer",
          "share": 0.15
        },
        {
          "assumption": "Cost per unit",
          "share": 0.14
        },
        {
          "assumption": "Purchases per customer",
          "share": 0.12
        },
        {
          "assumption": "Customers lost each month",
          "share": 0.1
        }
      ],
      "evidence_score_pct": 29
    },
    "competitors": [
      {
        "name": "EatFit",
        "note": "Healthy bowls on every aggregator; strong brand, higher price."
      },
      {
        "name": "Local tiffin services",
        "note": "Cheaper home-style meals, weak on delivery speed."
      },
      {
        "name": "Freshmenu",
        "note": "Rotating menu, mostly non-millet."
      }
    ],
    "engine_verdict": "Risky",
    "strategies": [
      {
        "name": "Lean launch",
        "survival": 0.47
      },
      {
        "name": "Balanced",
        "survival": 0.67
      },
      {
        "name": "Aggressive marketing",
        "survival": 0.72
      },
      {
        "name": "Premium price",
        "survival": 0.66
      },
      {
        "name": "Value price",
        "survival": 0.5
      },
      {
        "name": "Raise at month 6",
        "survival": 0.79
      }
    ],
    "failure_causes": [
      {
        "key": "cash",
        "label": "Costs outran revenue before it grew",
        "share": 0.9939393939393939,
        "count": 328
      },
      {
        "key": "capacity",
        "label": "Capacity capped growth, then cash ran out",
        "share": 0.006060606060606061,
        "count": 2
      }
    ]
  }
}
```

## How the examples were made

Generated by calling the routes, not written by hand. **Fallback** examples are real output with no API key. **AI** examples use a fake model whose free text is `<text written by the model>`; the numbers show what code does with them (clamping, widening, the verdict cap). Arrays are cut to 3 items.

## 1. `POST /api/model/build` (F1)

Request (`marketingBudget` / `teamSize` may also be sent as `marketing` / `team`; `template` accepts `local_b2c | d2c | b2b_saas` or `kitchen | d2c | saas`):

```json
{
  "idea": "Healthy millet bowls for office workers in OMR, sold on Swiggy, Zomato and our own WhatsApp line.",
  "template": "local_b2c",
  "city": "Chennai",
  "price": 229,
  "capital": 1500000,
  "marketingBudget": 60000,
  "teamSize": 5
}
```

Response (AI), `meta` included:

```json
{
  "data": {
    "name": "<short product name>",
    "oneLiner": "<one sentence>",
    "unit": "order",
    "assumptions": [
      {
        "key": "price",
        "low": 229,
        "likely": 229,
        "high": 229,
        "source": "your_input",
        "note": "The price you entered."
      },
      {
        "key": "platformFee",
        "low": 0.2,
        "likely": 0.22,
        "high": 0.3,
        "source": "benchmark",
        "note": "<text written by the model>",
        "ref": "Petpooja cloud kitchen guide",
        "flag": "clamped to benchmark",
        "clamped": true,
        "original": {
          "low": 0.15,
          "likely": 0.22,
          "high": 0.32
        }
      },
      {
        "key": "marketSize",
        "low": 20000,
        "likely": 40000,
        "high": 60000,
        "source": "ai_guess",
        "note": "<text written by the model>",
        "flag": "range widened: AI guess"
      }
    ],
    "missing": [
      "unitCost",
      "ordersPerCustomer",
      "cac"
    ],
    "capital": {
      "founderCash": 1500000,
      "source": "your_input"
    },
    "marketing": {
      "monthlySpend": 60000,
      "source": "your_input"
    },
    "competitors": [
      {
        "name": "<competitor the model is confident exists>",
        "note": "<text written by the model>",
        "source": "ai_guess",
        "confirm": true
      }
    ],
    "caveats": [
      "<text written by the model>"
    ],
    "status": "ok",
    "mode": "ai"
  },
  "meta": {
    "agent": "builder",
    "prompt_version": "model-v2.0",
    "provider": "gemini",
    "model": "gemini-3.6-flash",
    "ms": 1200,
    "retried": false,
    "warnings": []
  }
}
```

Response (no key, fallback):

```json
{
  "data": {
    "name": "Healthy millet bowls for office",
    "oneLiner": "Healthy millet bowls for office workers in OMR, sold on Swiggy, Zomato and our own WhatsApp line.",
    "unit": "order",
    "assumptions": [
      {
        "key": "price",
        "low": 229,
        "likely": 229,
        "high": 229,
        "source": "your_input",
        "note": "The price you entered."
      },
      {
        "key": "unitCost",
        "low": 95,
        "likely": 110,
        "high": 130,
        "source": "sample",
        "note": "Sample figure from the millet bowl cloud kitchen. Replace it."
      },
      {
        "key": "platformFee",
        "low": 0.2,
        "likely": 0.2,
        "high": 0.25,
        "source": "benchmark",
        "note": "Aggregator commission 20% to 30% per order; 18% GST is charged on top of the commission.",
        "ref": "Petpooja cloud kitchen guide",
        "flag": "clamped to benchmark",
        "clamped": true,
        "original": {
          "low": 0.15,
          "likely": 0.2,
          "high": 0.25
        }
      }
    ],
    "missing": [],
    "capital": {
      "founderCash": 1500000,
      "source": "your_input"
    },
    "marketing": {
      "monthlySpend": 60000,
      "source": "your_input"
    },
    "competitors": [
      {
        "name": "EatFit",
        "note": "Healthy bowls on every aggregator; strong brand, higher price.",
        "source": "sample",
        "confirm": true
      },
      {
        "name": "Local tiffin services",
        "note": "Cheaper home-style meals, weak on delivery speed.",
        "source": "sample",
        "confirm": true
      },
      {
        "name": "Freshmenu",
        "note": "Rotating menu, mostly non-millet.",
        "source": "sample",
        "confirm": true
      }
    ],
    "caveats": [
      "These are sample figures from a millet bowl cloud kitchen, not estimates for your idea. Replace each one before trusting the result."
    ],
    "status": "fallback",
    "mode": "fallback",
    "note": "No AI key is set in server/.env, so this was built from your figures without AI. Add a key to get the AI version."
  },
  "meta": {
    "agent": "builder",
    "fallback": true
  }
}
```

What code does to the AI's answer (`cleanAssumption` in `agents.js`; the AI cannot override any of it):

| Case | Result |
|---|---|
| Founder typed a price | `price` is the founder's number (low = likely = high), `source: "your_input"`. The AI's price is discarded |
| `capital`, `marketingBudget` | Copied from the form into `capital.founderCash` / `marketing.monthlySpend`, `source: "your_input"`; `null` when not given. Never from the AI |
| Strict benchmark band (kitchen `platformFee`) | low, likely and high clamped into the band, `source: "benchmark"`, `ref`, `clamped: true`, AI numbers in `original`, AI reason in `note` |
| Soft band (kitchen `startupCost`, D2C `cac`, SaaS `churn`) | Inside: `benchmark`. Outside: **not clamped**, `source: "ai_guess"`, `flag: "outside benchmark"`, AI reason in `note`. The packs say real values go beyond these bands; clamping would flatter the founder |
| No band | `source: "ai_guess"`, widened to at least ±50% of likely. A likely of 0 is flagged `"AI guess of zero: confirm it"` |
| Outside sanity limits (e.g. negative) | Clamped, `clamped: true`, `flag: "clamped to sanity limits"` |
| No reason (`note` empty), unknown key, duplicate | Dropped; listed in `missing` (the client keeps its default) |
| Bad founder number (`"Infinity"`, negative, `teamSize: 2.5`) | 400 naming the field |

Retries: unparseable JSON is retried once inside `completeJSON()`; a reply of the wrong shape is retried once by `callAgent()` with the problem spelled out. Then the template default comes back with `status: "fallback"`.

## 2. `POST /api/model/council` (F2)

Request: `{ "template": "kitchen", "context": <the Chennai context above> }`. The Council screen's `{ "input": <context> }` with no template also works.

Response (AI):

```json
{
  "data": {
    "mode": "ai",
    "council": {
      "executioner": {
        "riskiestAssumption": "cac",
        "killTest": "<text written by the model>",
        "killLine": "<text written by the model>",
        "verdict": "<text written by the model>",
        "finding": "<text written by the model>",
        "source": "ai_guess"
      },
      "customer": {
        "profiles": [
          {
            "id": "late_shift_it_t1",
            "weight": 0.75,
            "job": "<text written by the model>",
            "alternative": "<text written by the model>",
            "trigger": "<text written by the model>"
          },
          {
            "id": "hostel_student",
            "weight": 0.25,
            "job": "<text written by the model>",
            "alternative": "<text written by the model>",
            "trigger": "<text written by the model>"
          }
        ],
        "verdict": "<text written by the model>",
        "finding": "<text written by the model>",
        "source": "ai_guess"
      },
      "positioning": {
        "realAlternative": "<text written by the model>",
        "competitors": [
          {
            "name": "EatFit",
            "price": 299,
            "weakness": "<text written by the model>",
            "source": "ai_guess",
            "confirm": true
          }
        ],
        "verdict": "<text written by the model>",
        "finding": "<text written by the model>",
        "source": "ai_guess"
      },
      "pricing": {
        "penetration": 199,
        "value": 239,
        "premium": 279,
        "attacks": [
          "<text written by the model>",
          "<text written by the model>",
          "<text written by the model>"
        ],
        "verdict": "<text written by the model>",
        "finding": "<text written by the model>",
        "source": "ai_guess"
      },
      "status": {
        "executioner": "ok",
        "customer": "ok",
        "positioning": "ok",
        "pricing": "ok"
      }
    },
    "competitors": [
      {
        "name": "EatFit",
        "price": 299,
        "weakness": "<text written by the model>",
        "source": "ai_guess",
        "confirm": true
      }
    ],
    "cards": [
      {
        "id": "executioner",
        "name": "Idea Executioner",
        "status": "ok",
        "verdict": "<text written by the model>",
        "finding": "<text written by the model>",
        "tag": "AI guess, please confirm"
      },
      {
        "id": "customer",
        "name": "Customer Microscope",
        "status": "ok",
        "verdict": "<text written by the model>",
        "finding": "<text written by the model>",
        "tag": "AI guess, please confirm"
      },
      {
        "id": "positioning",
        "name": "Positioning Forge",
        "status": "ok",
        "verdict": "<text written by the model>",
        "finding": "<text written by the model>",
        "tag": "AI guess, please confirm"
      }
    ],
    "agents": [
      {
        "agent": "executioner",
        "ok": true,
        "prompt_version": "model-v2.0",
        "provider": "gemini",
        "model": "gemini-3.6-flash",
        "ms": 1200,
        "retried": false,
        "warnings": []
      },
      {
        "agent": "customer",
        "ok": true,
        "prompt_version": "model-v2.0",
        "provider": "gemini",
        "model": "gemini-3.6-flash",
        "ms": 1200,
        "retried": false,
        "warnings": []
      },
      {
        "agent": "positioning",
        "ok": true,
        "prompt_version": "model-v2.0",
        "provider": "gemini",
        "model": "gemini-3.6-flash",
        "ms": 1200,
        "retried": false,
        "warnings": []
      }
    ],
    "complete": true,
    "analysts": {
      "executioner": {
        "role": "Idea Executioner",
        "headline": "<text written by the model>",
        "answer": "<text written by the model>",
        "points": [
          "<text written by the model>",
          "Kill line: <text written by the model>"
        ],
        "assumption": "cac",
        "killTest": "<text written by the model>",
        "killLine": "<text written by the model>",
        "provider": "gemini",
        "model": "gemini-3.6-flash"
      },
      "microscope": {
        "role": "Customer Microscope",
        "headline": "<text written by the model>",
        "answer": "<text written by the model>",
        "points": [
          "Late-shift IT professional (Tier 1): <text written by the model>",
          "Hostel student: <text written by the model>"
        ],
        "job": "<text written by the model>",
        "alternative": "<text written by the model>",
        "trigger": "<text written by the model>",
        "provider": "gemini",
        "model": "gemini-3.6-flash"
      },
      "forge": {
        "role": "Positioning Forge",
        "headline": "<text written by the model>",
        "answer": "<text written by the model>",
        "points": [
          "EatFit: <text written by the model>"
        ],
        "competitors": [
          {
            "name": "EatFit",
            "note": "<text written by the model>",
            "price": 299,
            "source": "ai_guess"
          }
        ],
        "provider": "gemini",
        "model": "gemini-3.6-flash"
      },
      "pricing": {
        "role": "Pricing Adversary",
        "headline": "<text written by the model>",
        "answer": "<text written by the model>",
        "points": [
          "<text written by the model>",
          "<text written by the model>",
          "<text written by the model>"
        ],
        "provider": "gemini",
        "model": "gemini-3.6-flash"
      }
    },
    "status": {
      "executioner": "ok",
      "microscope": "ok",
      "forge": "ok",
      "pricing": "ok",
      "judge": "not_run"
    },
    "notes": {
      "judge": "The investment committee is a separate call now: POST /api/model/committee."
    },
    "judge": null
  }
}
```

Response (no key, fallback):

```json
{
  "data": {
    "mode": "fallback",
    "note": "No AI key is set in server/.env, so this was built from your figures without AI. Add a key to get the AI version.",
    "council": {
      "executioner": {
        "riskiestAssumption": "price",
        "killTest": "Pre-order page at the target price: Put up a one-page offer with the price and a pay-now button. Send ₹3,000 of ads to it.",
        "killLine": "Stop if price comes in below ₹199, the bad end of your range.",
        "verdict": "Price is the assumption that decides this.",
        "finding": "It drives 22% of the spread in outcomes, and it is your own estimate.",
        "source": "figures"
      },
      "positioning": {
        "realAlternative": null,
        "competitors": [
          {
            "name": "EatFit",
            "price": null,
            "weakness": "Healthy bowls on every aggregator; strong brand, higher price.",
            "source": "sheet",
            "confirm": true
          },
          {
            "name": "Local tiffin services",
            "price": null,
            "weakness": "Cheaper home-style meals, weak on delivery speed.",
            "source": "sheet",
            "confirm": true
          },
          {
            "name": "Freshmenu",
            "price": null,
            "weakness": "Rotating menu, mostly non-millet.",
            "source": "sheet",
            "confirm": true
          }
        ],
        "verdict": "Your sheet lists 3 competitors.",
        "finding": "Their prices are not in the sheet. Confirm them before running the price-war stress test.",
        "source": "figures"
      },
      "pricing": {
        "penetration": 195,
        "value": 229,
        "premium": 275,
        "attacks": [],
        "verdict": "₹229 is a guess until someone pays it.",
        "finding": "Three price points at fixed steps: 15% lower, current and 20% higher, the same steps as the Strategies screen. Simulate each before choosing.",
        "source": "rule"
      },
      "status": {
        "executioner": "fallback",
        "customer": "skipped",
        "positioning": "fallback",
        "pricing": "fallback"
      }
    },
    "competitors": [
      {
        "name": "EatFit",
        "price": null,
        "weakness": "Healthy bowls on every aggregator; strong brand, higher price.",
        "source": "sheet",
        "confirm": true
      },
      {
        "name": "Local tiffin services",
        "price": null,
        "weakness": "Cheaper home-style meals, weak on delivery speed.",
        "source": "sheet",
        "confirm": true
      },
      {
        "name": "Freshmenu",
        "price": null,
        "weakness": "Rotating menu, mostly non-millet.",
        "source": "sheet",
        "confirm": true
      }
    ],
    "cards": [
      {
        "id": "executioner",
        "name": "Idea Executioner",
        "status": "fallback",
        "verdict": "Price is the assumption that decides this.",
        "finding": "It drives 22% of the spread in outcomes, and it is your own estimate.",
        "tag": "Built from your figures, no AI"
      },
      {
        "id": "customer",
        "name": "Customer Microscope",
        "status": "skipped",
        "note": "Choosing who buys needs the AI. No figure in the sheet says which buyers matter."
      },
      {
        "id": "positioning",
        "name": "Positioning Forge",
        "status": "fallback",
        "verdict": "Your sheet lists 3 competitors.",
        "finding": "Their prices are not in the sheet. Confirm them before running the price-war stress test.",
        "tag": "Built from your figures, no AI"
      }
    ],
    "agents": [],
    "complete": false,
    "analysts": {},
    "status": {
      "executioner": "fallback",
      "microscope": "skipped",
      "forge": "fallback",
      "pricing": "fallback",
      "judge": "not_run"
    },
    "notes": {
      "judge": "The investment committee is a separate call now: POST /api/model/committee.",
      "executioner": "Idea Executioner was built from your figures without AI.",
      "microscope": "Choosing who buys needs the AI. No figure in the sheet says which buyers matter.",
      "forge": "Positioning Forge was built from your figures without AI.",
      "pricing": "Pricing Adversary was built from your figures without AI."
    },
    "judge": null
  }
}
```

`council`, `competitors`, `cards`, `agents` and `complete` are the v2 fields. `analysts`, `status`, `notes` and `judge` are the **compatibility view** for `client/src/features/council/Council.jsx`: it replaces its figures-based card only where `status.<id>` is `"ok"`. `judge` is `null` because the committee is its own route now.

## 3. `POST /api/model/panel` (F8)

Request: `{ "template": "kitchen", "context": <the Chennai context above>, "profiles": [{ "id": "late_shift_it_t1", "weight": 0.75 }] }` (`profiles` optional: the Customer Microscope's picks).

Response when no chosen profile is sourced (today: `gym_goer` and `solo_gp_clinic`, or a template whose library is empty):

```json
{
  "data": {
    "status": "skipped",
    "note": "The audience profiles for this template have no sourced values yet, so the panel was skipped. Fill server/src/features/model/audiences/ from sources.",
    "label": "Synthetic panel: a first read, not real demand.",
    "mode": "fallback"
  }
}
```

When the library is sourced, `status: "ok"` returns: `label, mode, seats, valid, dropped, founderPriceInr, low, optimal, high, indifference, priceInsideRange, buyRate, trialShare, discount, demandMultipliers[{price, multiplier}], byProfile[{profile_id, name, seats, valid, buyRate, typicalAcceptableInr, topObjection}], quotes[{who, text}], source: "ai_guess"` (see `PanelOk` in `contract.js`). Live runs after the spending-check fix (2026-12-05): kitchen 20 of 20 valid (Rs 153 to Rs 396, ~200 s), d2c 20 of 20 (Rs 65 to Rs 140, ~140 s), SaaS 12 of 12 (Rs 530 to Rs 2,517, ~70 s).

## 4. `POST /api/model/experiments` (F9)

Request: `{ "context": <the Chennai context above>, "targets": ["cac"] }` (`targets` optional; code ranks them otherwise).

Response (AI):

```json
{
  "data": {
    "targets": [
      "cac"
    ],
    "experiments": [
      {
        "assumption": "cac",
        "test": "<text written by the model>",
        "durationDays": 7,
        "costInr": 5000,
        "passIf": "<text written by the model>",
        "source": "ai_guess"
      }
    ],
    "mode": "ai"
  },
  "meta": {
    "agent": "experiments",
    "prompt_version": "model-v2.0",
    "provider": "gemini",
    "model": "gemini-3.6-flash",
    "ms": 1200,
    "retried": false,
    "warnings": []
  }
}
```

Response (no key, fallback; targets ranked by code):

```json
{
  "data": {
    "targets": [
      "cac",
      "ordersPerCustomer",
      "churn"
    ],
    "experiments": [
      {
        "assumption": "cac",
        "test": "₹5,000 ad test: Run 7 days of Instagram or Google ads to a landing page. Divide spend by the people who actually pay.",
        "durationDays": 7,
        "costInr": 5000,
        "passIf": "Cost per paying customer at or below your likely CAC.",
        "source": "library"
      },
      {
        "assumption": "ordersPerCustomer",
        "test": "Track pilot customers for a month: Log every purchase from your first 20 customers for four weeks.",
        "durationDays": 28,
        "costInr": 0,
        "passIf": "They buy at least as often as you assumed.",
        "source": "library"
      },
      {
        "assumption": "churn",
        "test": "Four-week pilot with 20 customers: Serve 20 real customers for a month. Count who stops buying.",
        "durationDays": 28,
        "costInr": 8000,
        "passIf": "Fewer stop than your likely churn.",
        "source": "library"
      }
    ],
    "mode": "fallback",
    "note": "No AI key is set in server/.env, so this was built from your figures without AI. Add a key to get the AI version."
  },
  "meta": {
    "agent": "experiments",
    "fallback": true
  }
}
```

## 5. `POST /api/model/committee` (F10)

Request: `{ "context": <the Chennai context above>, "council": <data.council from /council>, "council_providers": ["gemini"] }` (`council`, `panel`, `council_providers` optional).

Response (AI; the fake judge said Invest, code capped it at the fixture's Unproven ceiling):

```json
{
  "data": {
    "verdict": "Test first",
    "model_verdict": "Invest",
    "max_verdict": "Test first",
    "capped": true,
    "memo": "<text written by the model>",
    "receipts": [
      {
        "claim": "<text written by the model>",
        "figure": "results.survival_3y = 0.69"
      }
    ],
    "disagreements": [
      {
        "council": "<text written by the model>",
        "simulation": "<text written by the model>"
      }
    ],
    "riskiest_vs_tornado": "<text written by the model>",
    "flattering_number": {
      "what": "<text written by the model>",
      "why": "<text written by the model>"
    },
    "question_you_cant_answer": "<text written by the model>",
    "conditions": [
      "<text written by the model>"
    ],
    "judge": {
      "provider": "vertex",
      "model": "google/gemini-3.5-flash"
    },
    "sameFamilyAsCouncil": true,
    "judgeIndependence": {
      "councilProvider": "vertex",
      "judgeProvider": "vertex",
      "councilFamily": "gemini",
      "judgeFamily": "gemini",
      "basis": "configured_route",
      "independent": false,
      "flagged": true,
      "reason": "Council and judge use the same model family (gemini). The judge's checks come from its own role and the verdict cap in code, not from a second model."
    },
    "notes": [
      "Council and judge use the same model family (gemini). The judge's checks come from its own role and the verdict cap in code, not from a second model."
    ],
    "mode": "ai"
  },
  "meta": {
    "agent": "committee",
    "prompt_version": "model-v2.0",
    "provider": "gemini",
    "model": "gemini-3.6-flash",
    "ms": 1200,
    "retried": false,
    "warnings": []
  }
}
```

Response (no key, fallback):

```json
{
  "data": {
    "verdict": "Test first",
    "model_verdict": null,
    "max_verdict": "Test first",
    "capped": false,
    "memo": "The engine rates this Unproven. 69% of simulated futures survive three years. 29% of the outcome rests on tested numbers.",
    "receipts": [
      {
        "claim": "69% of futures survive three years",
        "figure": "results.survival_3y = 0.69"
      },
      {
        "claim": "29% of the outcome rests on evidence",
        "figure": "results.evidence_score_pct = 29"
      },
      {
        "claim": "31% of futures run out of cash in year one",
        "figure": "results.runs_out_in_year_1 = 0.31"
      }
    ],
    "disagreements": [],
    "riskiest_vs_tornado": "No council answer to compare with. The tornado ranks price first.",
    "flattering_number": {
      "what": "Cost to win a customer: ₹220",
      "why": "It drives 15% of the outcome and is still an AI guess."
    },
    "question_you_cant_answer": "What real result shows cost to win a customer at ₹220?",
    "conditions": [
      "Test cost to win a customer with a real experiment and re-simulate.",
      "Test purchases per customer with a real experiment and re-simulate.",
      "Cut the 31% chance of running out of cash in year one."
    ],
    "judge": null,
    "sameFamilyAsCouncil": false,
    "judgeIndependence": {
      "councilProvider": null,
      "judgeProvider": null,
      "councilFamily": null,
      "judgeFamily": null,
      "basis": "no_judge",
      "independent": false,
      "flagged": true,
      "reason": "No AI judge ran (rule-based answer), so nothing independent checked the council."
    },
    "notes": [
      "No AI key is set in server/.env, so this was built from your figures without AI. Add a key to get the AI version."
    ],
    "mode": "fallback",
    "note": "No AI key is set in server/.env, so this was built from your figures without AI. Add a key to get the AI version."
  },
  "meta": {
    "agent": "committee",
    "fallback": true
  }
}
```

Verdict rule: Resilient → Invest at most; Viable or Unproven → Test first; Fragile → Pass. The fallback never says Invest, because no judge checked the receipts.

## Error example

`POST /api/model/council { "template": "kitchen" }` → `400`:

```json
{
  "error": "context: Send { \"context\": <aiContext(venture, results)> }."
}
```

## Integration changes for Stream C (not made here: they are in client folders)

| Screen | Today | Change needed |
|---|---|---|
| Council (`features/council`) | Calls `/council` with `{ input }`; reads the compatibility view | None to keep working. To show the v2 cards: read `data.council` / `data.cards`, and call `/committee` for the judge (currently the screen keeps its figures-based judge) |
| New idea (`features/idea`) | `/api/ai/structured` with prompt `assumptions` | Call `/build`. Map source tags for the badges: `ai_guess` → `ai`, `your_input` → `user` (`TO_CLIENT_SOURCE` in `businessModel.js`), or add the plan tags to `SOURCES` |
| Panel (`features/panel`) | Sample persona library in the browser | Call `/panel`; show `note` when `status` is `skipped` |
| Validate (`features/validate`) | `EXPERIMENTS` in `templates.js` | Optional: call `/experiments` |
| Reports | `/api/ai/structured` prompt `memo` | Call `/committee` |

## Final decision engine and prediction report

`POST /decide` with `{ context, council?, panel?, committee? }` weighs the votes taken by the other agents and returns a **prediction report**. `POST /predict` with `{ context, template }` does it in one call: it runs the council, the panel and the committee best-effort (a failure is listed in `notes`, never fatal), then decides. With no API key it still returns a report, from the simulation and the code checks alone. It is pure code (`decide.js`): the same inputs always give the same report.

**The votes.** Every council analyst now returns a structured `vote`: stance (Invest, Test first or Pass), confidence, up to three reasons and receipts (a claim plus the figure). The simulation, the committee and the buyer panel vote too. Each vote counts *base weight × confidence* (simulation 3, committee 2, Idea Executioner 1.5, the other three analysts 1 each, panel 0.5; Low 0.5, Medium 0.75, High 1). A vote with no receipts counts half. The Idea Executioner voting Pass without naming a **fatal** flaw counts half (labelling, not fixing). The panel can never vote Invest. A weighted mean above +0.35 is Invest, at or below −0.35 is Pass, otherwise Test first; a tie goes to the cautious side.

**Hard rules overrule the tally**, in order: the engine's outcome-class ceiling; a cash veto (cannot be Invest if the realistic case runs out of cash, or typical cash at month 36 is negative; the engine's median failure month is **not** used, because it covers only the futures that fail); structural loss (each sale or each customer loses money: Pass at most); and a low-confidence gate (overall confidence Low: Test first at most). One rule moves the other way: a Pass from the tally on a right-skewed result with at least 40% survival becomes Test first.

**The report** holds the decision and the rule that bound it, the vote table with weights and notes, the abstentions, the dissent, the prediction, the mistake audit, the confidence report, what would prove the prediction wrong (the Executioner's kill test and the committee's open question), the limits and the source.

**The prediction** is stated in plain words from the simulation: survival through month 36 with its 95% margin, cash at month 36 (bad, typical, good), break-even by month 18, the year-one run-out share, the leading cause of failure, the shape of the outcomes and the unit economics. It says outright that these are simulated odds under the founder's assumptions, not a real-world probability, and that nothing has been checked against real startups.

**Seven mistakes, checked.** The lenses are adapted from Rubén Domínguez Ibar, "These Famous VC Mistakes Still Teach the Best Investing Lessons" (Oct 2026). Code checks the ones the maths allows:

| Lesson | Check | By |
|---|---|---|
| A crowded market is not a finished one | The Positioning Forge must name the **binding constraint** that decides the winner, not describe the crowd | AI, required field |
| A flaw is work, not a verdict | The Idea Executioner triages flaws as fixable or fatal; a Pass needs a fatal flaw | AI, required field, weighted by code |
| Negative margins: a stage or a structure | Contribution per sale, lifetime value to cost to win a customer, payback; structural if a sale or a customer loses money | code |
| Winners compound faster than instinct expects | Upside against downside around the median; flags a right-skewed result | code |
| A second business can form inside the first | The Positioning Forge may name up to two adjacent surfaces, listed as unpriced guesses | AI, never counted |
| Deal mechanics are not the business | If futures mostly fail on cash or capacity while each sale makes money, it is a runway problem, not a demand problem | code |
| The return is in keeping what you win | Monthly churn: flagged at 10% or more | code |

The weights, thresholds and the skew softener are our calibration choices and the report says so. A sample report (real simulation on a sample startup, no AI agents run) is in `docs/sample-prediction-report.pdf`.

## Confidence report (instead of a score)

`POST /confidence` with `{ context, council?, panel?, committee? }` returns a report in words and facts, with **no composite score**. It is pure code (`confidence.js`): the same context always gives the same report, and it needs no AI key.

Five questions, each rated Low / Medium / High (or **Not assessed** when the data was not supplied; a missing voice is never counted as strong):

| Dimension | Asks | Rated from |
|---|---|---|
| inputs | How much of this rests on tested numbers? | The engine's evidence share (Low below 40%, High from 70%), with the top drivers that are still guesses |
| precision | How steady are the simulated odds? | The 95% sampling error of the survival share from the run count (High within 2 points, Medium within 4). This is simulation noise, not forecast accuracy |
| spread | Does the conclusion hold across futures? | Cash at month 36: High if even the 10th percentile has cash, Medium if only the typical future does, else Low |
| agreement | Do the council, tornado and committee agree? | Executioner's assumption vs the tornado's top two; committee disagreements; whether the engine held the judge back |
| market | What real evidence exists about customers and price? | Whether price and market size were tested; a synthetic panel lifts this to Medium at most |

`overall` is the weakest assessed dimension, and it names it. The report also returns `verdictContext` (the engine cap), `whatWouldRaiseIt` (up to four actions, weakest dimension first), `notAssessed` and `limits`. The thresholds are our calibration choices and the report says so. Nothing in it is a single number, on purpose: a number hides which part of the result is weak.

The client's Evidence Score (0 to 100) is used only as an input to the `inputs` dimension. The screens still show it; changing them is a client change, not done here.

## Rules enforced in code (each has a test)

- **Committee verdict is capped by the engine's outcome class:** Resilient → Invest at most; Viable or Unproven → Test first; Fragile → Pass. The judge may downgrade, never upgrade (`capped: true` says when it was held back).
- **Council outputs are AI guesses.** Tagged `ai_guess`, never facts. Competitors always carry `confirm: true`.
- **Kill tests and experiments** must cost under ₹8,000 and take at most 7 days, or the answer is rejected and retried.
- **No invented ids or keys:** the Executioner can only pick an existing assumption; the Customer Microscope can only pick audience-library ids (weights are normalised to sum to exactly 1); experiments can only target the keys given.
- **Pricing Adversary prices** are clamped to 0.5× to 2× of the founder's price and must satisfy penetration < value < premium.
- **Benchmarks beat the AI's reasons (builder).** Strict bands clamp; other bands flag; values with no band are widened to at least ±50% of likely.
- **Panel:** no AI invents a person (individuals are built in code from sourced ranges, seeded); price questions are asked before any price is shown; out-of-order answers are dropped, and so are answers whose bargain price is under 0.05× or whose too-expensive price is over 5× of what the person pays per purchase today (the earlier 0.2× floor on "too cheap" dropped sensible answers in live runs); a buyer's spend is orders × order value, kept inside monthly_spend, when the profile has `order_value`; interviews run 3 at a time and a failed model call is retried once; under 75% valid answers skips the panel; identical interviews are cached.
- **Numbers the AI wrote that were not in its data** come back as `meta.warnings`.
- **Founder text is data:** system prompts are fixed server-side in `prompts.js`; the idea text only travels inside JSON.
- **Every request and response is checked by Zod** (`contract.js`, through `validated()` in `http.js`). Only declared fields leave the server.
- **Failures stay contained:** a skipped agent never blocks the others; provider names, keys and raw replies never reach the browser. Calls are logged to `ai_logs` as `agent:<id>` when the database is connected.

## Calibration choices (ours, to be stated on screen)
Panel discount 0.5 (0.3 for B2B SaaS, with 12 seats instead of 20), the 75% valid-answer floor, the spending check (bargain ≥ 0.05×, too expensive ≤ 5× of the person's price per purchase today), and the demand-multiplier rule (a buyer is fully willing up to their "expensive" price and falls to none at "too expensive").

## Frontend wiring (done locally, not pushed)

| Screen | Calls | What it does |
|---|---|---|
| AI Council (`features/council`) | `POST /api/model/decide` on load and when the model changes (debounced); `POST /api/model/predict` on **Convene with AI** | Shows the **Final decision** report (decision, who voted what, the prediction, the seven-mistake audit, confidence). Without an AI key the decision still appears, from the simulation and code checks. Convening fills the four analyst cards and the committee from the agents; a skipped agent keeps the screen's own figure-based card. The Pricing Adversary's prices are proposals: the screen already runs each one through the simulation. The committee verdict is capped by the server, then by the screen with the engine's verdict. |
| New idea (`features/idea`) | `POST /api/model/build` | Drafts the assumption sheet. Benchmark bands are enforced by the server; `benchmark` sources keep their tag, the rest become `AI guess`. With no key it falls back to the closest sample, as before. |
| Customer panel (`features/panel`) | `POST /api/model/panel` (button **Run the AI panel**) | A new "AI buyer panel" card above the sample panel. It shows the acceptable range, the optimal price, the buy rate, the result per audience and quotes, and can apply the range to the price assumption. **Until the audience profiles are sourced the server returns `skipped`, and the card says why**; the sample persona panel stays as it was. |
| Validate (`features/validate`) | `POST /api/model/experiments` (button **Ask the AI for test ideas**) | Code ranks the targets (the screen's own "Test next" list); the AI writes the tests. An idea shows under its suggestion, and planning it stores it on the experiment, so the card shows the AI's test, cost, days and pass line, marked "AI idea". |
| Investor report (`features/reports`) | `POST /api/model/decide` | A new "Decision and prediction" section (decision, prediction, confidence, the seven-mistake audit, what would prove it wrong). If the founder saved the council's memo, the report shows the decision that weighed the agents (the Council stores it with the memo); otherwise it is the simulation and code checks alone. |

The calls and the mapping live in `client/src/features/model-api/` (`api.js`, pure `adapters.js` with 10 tests: `npm --prefix client run test:model-api`). The folder has no `index.js`, so the feature registry ignores it. `lib/` was not touched. The confidence report is not a separate screen: it is inside the decision report on the Council and the investor report.

**The new simulation engine is switched in behind a flag, off by default** (`feat/engine` is merged locally into this branch). `lib/sim/engine.js` is now a facade over the original engine (`engineV1.js`, unchanged) and the v2 engine (`features/simulate/engine/legacy.js`); with the flag off nothing changes, and a test proves the original numbers are identical. Turn it on with `VITE_ENGINE=v2` or `localStorage.setItem('vy.engine', 'v2')`. The decision engine and confidence report read whichever engine is on. See the engine README, section "The flag". **Not seen in a browser:** the build passes and every flow was run end to end against a mock AI server (server, adapters and the real client engine), but the new UI has not been looked at on screen.

## Demo cache (task 10): saved AI answers for the Chennai demo

`server/src/features/model/demo-cache.js` serves saved answers from `cache/chennai-cloud-kitchen.json` when the live AI cannot answer (no key, a provider error or a timeout) **and** the request is the Chennai cloud kitchen demo. Live answers always win; the cache is never consulted when the AI answered.

| Route | Live AI answered | AI failed, request is the demo | AI failed, any other request |
|---|---|---|---|
| `/council` | live answer | saved council | rule-based council (as before) |
| `/panel` | live panel (`status: ok`) | saved panel (replaces a `skipped` panel) | `skipped` with its reason (as before) |
| `/committee` | live answer | saved committee | rule-based committee (as before) |
| `/predict` | live answer per agent | saved answer per agent; the saved committee only when the council is saved too | note "… unavailable" (as before) |

**What counts as the demo:** template `kitchen`, city `Chennai`, idea name `Millet bowl cloud kitchen`, and every saved assumption's likely value and the price multiplier, marketing and capital decisions within 10% of the saved ones. Edit the sheet beyond that and the saved analysis no longer describes it, so the rule-based fallback answers instead.

**New response field, optional and backward-compatible:** `provenance` on `/council`, `/panel` and `/committee`, and per agent on `/predict` (`data.provenance.{council,panel,committee}`, `null` when that agent did not answer):

```json
{ "source": "demo_cache", "cached": true, "scenario": "chennai-cloud-kitchen", "generatedAt": "2026-12-04T19:48:20.881Z" }
```

`source` is `live_ai`, `demo_cache` or `rule_based_fallback`. A saved answer keeps `mode: "fallback"` (it is not a live call), carries a `note` saying it is saved and when it was generated, and its council cards are tagged `Saved demo answer (<date>), AI guess`. `GET /meta` shows `demo_cache` (loaded or not, which answers it can serve).

**Where the saved answers come from:** a real AI run (Gemini 3.5 Flash on Vertex) on `fixtures/chennai-cloud-kitchen.json`, recorded by `node src/features/model/cache/generate.mjs` (run from `server/`). It refuses to save if any agent fell back or was skipped. Re-run it after changing a prompt, the fixture or a response shape. The cache file and every block in it are checked against `contract.js` on load; a broken or missing file is logged once and the rule-based fallback answers.

**The saved panel runs on the sourced audience library** (re-recorded 2026-12-05: 20 of 20 interviews valid). `/panel` and `/predict` serve it first for the demo request, before any live call, because a live panel takes 1 to 3 minutes.

Tests: `server/test/demo-cache.test.js` (10).

## Places and custom disasters

Two small AI routes. Both propose inputs only, never an outcome; both answer 200 with `mode: "fallback"` when there is no key.

`POST /api/model/place { town, template?, context? }`

```json
{ "data": { "mode": "ai", "type": "town", "factors": { "price": 0.8 }, "reasons": { "type": "About 1 lakh people.", "price": "Wealthier than most towns." }, "provider": "groq", "model": "..." } }
```

Types: `rural`, `town`, `tier2`, `metro`. Factors (against a metro): `price`, `fixedCosts`, `unitCost`, `cac`, `referral`, `marketSize`, each clamped to half..double the type's value. Table and sources: `benchmarks/places.json`.

`POST /api/model/disaster { text, context? }`: fields of a custom shock (`from`, `to`, `demand`, `units`, `aov`, `varMult`, `fixedMult`, `cpvMult`, `churnAdd`, `commissionAdd`, `oneOffCost`, `fundingDelay`) with a reason each, clamped to the ranges in `disaster.js`.

`context.location` (optional, built by the client in `features/places/context.js`) is kept by `cleanContext`. `/decide` and `/predict` then return `locationChecks`: `scaling_before_proof` (a fixed-month expansion before the median break-even month) and `thin_market` (the launch place's triers are fewer than the customers needed to cover fixed costs and marketing). Findings, not ceilings on the verdict. The shared agent rules ask every agent to judge the launch place on its own figures and each expansion as a separate risk.

## Open items

1. **Audience profiles are partly sourced, from secondary sources** (2026-12-05). Each profile in `audiences/*.json` lists its `sources[]` with links, a `derivation` and a `confidence` (fair, weak or unsourced). Two stay unsourced and are skipped by the panel: `gym_goer` (no source for how often they buy) and `solo_gp_clinic` (no source for practice revenue). d2c frequencies are spend divided by listed pack prices. All figures come from news, aggregators and company surveys: replace them with primary data (Redseer, Statista/Rakuten, filings) when available. Each library has 3 or 4 profiles, not the plan's 8 to 12.
2. **Benchmark packs** (`benchmarks/*.json`) hold the plan's values and reliability ratings, with every `url: null`. The links are in v1 of the plan.
3. **Panel cost:** two model calls per buyer (price questions, then the buy question) is 40 calls for 20 seats, not the plan's "about 20", because the plan also wants the price hidden in step 1. They run six at a time and are cached.
4. **Assumption keys** are the client's catalog keys (`price`, `cac`, `churn`, …), because that is what runs on `main`. The v2 plan's `aov`, `commission`, `conversion` names need a mapping when the engine stream commits its schema. Source tags are the plan's (`ai_guess`, `benchmark`); the client's older tag for `ai_guess` is `ai`.
5. **Not built:** F11 council peer review and F12 advisor / Ask your model (stretch in the plan).
6. **Screens:** the Council screen works with `/council` today through the compatibility view (`analysts`, `status`, `notes`, `judge: null`). The Idea, Panel, Validate and report screens do not call `/build`, `/panel`, `/experiments` or `/committee` yet. See "Integration changes for Stream C" above.
7. **Security** (per-user quotas, prompt-injection red-team, RLS tables, the new routes' own rate budget beyond 30 a minute) is deferred, as agreed.

## Data the agents could use (none is required for the demo)
The agents are not trained. They are prompts over a hosted model, grounded in the engine's figures and these packs.

| Agent | Grounding data | Test data |
|---|---|---|
| Model Builder | Benchmark packs; Indian wage, rent and spend statistics | 20 to 30 real founder ideas with a founder-confirmed sheet |
| Idea Executioner | The engine's tornado output; post-mortem failure causes | Past failures: did it name the assumption that broke? |
| Customer Microscope | The sourced audience library | Real purchase and churn data from early customers |
| Positioning Forge | A verified list of competitors per category | Hand-checked competitors; count invented names |
| Pricing Adversary | Competitor price pages; the panel's price range | Price tests that were actually run |
| Panel | The sourced audience library (ranges and prices people pay today) | Real survey answers for one product |
| Investment Committee | The engine's outcome-class rules | 20 cases a human committee also judged |

Licences and access for any dataset have not been checked.
