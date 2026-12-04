# Venvyora v2: who does what

The remaining PS3 v2 work, split three ways. Each person owns separate folders, so the three streams merge without conflicts.

| Person | Stream | Owns | Detailed brief |
|---|---|---|---|
| **Pratyus** | A · Simulation engine | `client/src/features/simulate/engine/` | [pratyus.md](pratyus.md) |
| **Suriya** | B · AI backend and data | `server/src/features/model/` | [suriya.md](suriya.md) |
| **Shravanth** | C · Screens | `client/src/features/{idea,council,assumptions,overview,simulate,risks,strategies,panel,validate,reports}` | [shravanth.md](shravanth.md) |

## How the three connect

```
Pratyus ── schema.js + fixtures ──► Suriya (validates every route with it)
   │                                    │
   │ engine via lib/sim/next.js         │ /api/model/* + example JSON
   ▼                                    ▼
             Shravanth (screens: fixtures first, live at Gate 1)
```

1. **First 30 minutes:**
   - Pratyus pushes `schema.js` and two fixtures.
   - Suriya starts `docs/features/model.md` with example JSON for every route.
   - Shravanth disables the old finance screens.
2. **Nobody waits:** each person builds against the fixtures and example JSON until the real piece lands.
3. **Contracts don't change silently.** If you change a shape, update `docs/features/next.md` or `docs/features/model.md` in the same PR and tell the others.

## Gates

| Gate | Pratyus | Suriya | Shravanth |
|---|---|---|---|
| First 30 minutes | Schema and fixtures | Example JSON (first hour) | Old screens disabled |
| 1 · Engine in UI | PERT, run, Monte Carlo, failure labels, shocks, tornado, strategies | Benchmarks, `/build`, `/council` | Idea, council, assumptions, results on fixtures, then on the live engine |
| 2 · Feature freeze | Van Westendorp, Bayes, capital solver | `/panel`, `/experiments`, `/committee`, demo cache | Risks, strategies, panel, validate, memo on the live API |
| 3 · Code freeze | Bug fixes, tests green | Bug fixes, tests green | Demo path clean, keyboard-only |

## Rules for everyone (from CLAUDE.md)

- Branch `feat/<id>`, commit as `feat(<id>): what changed`, and pull before starting anything new. The integrator (Hritik) merges.
- Stay inside your folders. Changes to shared core go in your PR description.
- The AI never produces a number that skips the assumption sheet.
- `npm --prefix client run build` must pass before every push.
- Never commit `.env` files or keys.

**If time runs short, cut in this order:** F12 → F11 → F8 panel (fall back to template prices) → F9's LLM experiment ideas. Never cut a problem-statement item.
