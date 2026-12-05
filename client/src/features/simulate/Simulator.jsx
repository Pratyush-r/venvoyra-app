import { useMemo, useState } from 'react'
import { RotateCcw, Zap } from 'lucide-react'
import { Card, CardHead, Badge, Button, Segmented, cx } from '@/components/ui/index.jsx'
import { useVenture, lakh, pct, monthLabel } from '@/lib/venture.jsx'
import { FanChart, SurvivalChart, ScenarioChart, DecisionMap } from '@/components/venture/charts.jsx'
import { SHOCKS, decisionMap } from '@/lib/sim/engine.js'
import { TEMPLATES } from '@/lib/sim/templates.js'
import { recommendations } from '@/lib/sim/explain.js'
import { CustomShockEditor, CustomShockList } from './CustomShock.jsx'

function Slider({ label, value, display, min, max, step, onChange, hint }) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between text-[13px]"><span className="text-ink-2">{label}</span><span className="num font-medium">{display}</span></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="mt-2 w-full accent-[var(--color-ink)]" />
      {hint && <span className="text-[11.5px] text-ink-3">{hint}</span>}
    </label>
  )
}

export default function Simulator() {
  const { venture, results, update, stale } = useVenture()
  const [chart, setChart] = useState('Cash range')
  const [showMap, setShowMap] = useState(false)
  const [editing, setEditing] = useState(null) // a saved custom shock being edited, or null
  const shocksKey = venture?.shocks.join(',') + JSON.stringify(venture?.customShocks ?? [])
  const map = useMemo(() => (showMap && venture ? decisionMap(venture) : null),
    // the map depends on assumptions, shocks and capital — not on the price/spend sliders it searches over
    [showMap, venture?.assumptions, shocksKey, venture?.levers.capital]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!venture || !results) return null

  const L = venture.levers
  const price = venture.assumptions.find((a) => a.key === 'price')
  const base = TEMPLATES.find((t) => t.id === venture.template)?.levers || { marketing: venture.refMarketing, capital: L.capital }
  const setLever = (k, v) => update((x) => ({ levers: { ...x.levers, [k]: v } }))
  const toggle = (id) => update((x) => ({ shocks: x.shocks.includes(id) ? x.shocks.filter((s) => s !== id) : [...x.shocks, id] }))
  const mc = results.mc
  const recs = recommendations(venture, results, map)

  return (
    <div className="grid gap-4 xl:grid-cols-[320px_minmax(0,1fr)]">
      <div className="grid content-start gap-4">
        <Card>
          <CardHead title="Your decisions" meta="Things you control">
            <button onClick={() => update({ levers: { priceMult: 1, marketing: base.marketing, capital: base.capital } })} className="text-ink-3 hover:text-ink" aria-label="Reset decisions"><RotateCcw size={15} /></button>
          </CardHead>
          <div className="space-y-5">
            <Slider label="Price" min={0.7} max={1.4} step={0.05} value={L.priceMult}
              display={`₹${Math.round(price.likely * L.priceMult).toLocaleString('en-IN')}`}
              hint={L.priceMult === 1 ? 'Your likely price' : `${L.priceMult > 1 ? '+' : '−'}${Math.round(Math.abs(L.priceMult - 1) * 100)}% — fewer buyers at a higher price`}
              onChange={(v) => setLever('priceMult', v)} />
            <Slider label="Marketing per month" min={0} max={Math.round(base.marketing * 3)} step={Math.max(1000, Math.round(base.marketing / 20 / 1000) * 1000)} value={L.marketing} display={lakh(L.marketing)} onChange={(v) => setLever('marketing', v)} hint="Each extra rupee reaches a slightly less likely buyer" />
            <Slider label="Money available" min={Math.round(base.capital * 0.3)} max={Math.round(base.capital * 2.5)} step={Math.max(10000, Math.round(base.capital / 50 / 10000) * 10000)} value={L.capital} display={lakh(L.capital)} onChange={(v) => setLever('capital', v)} />
          </div>
        </Card>

        <Card>
          <CardHead title="Stress lab" meta="Switch on what could go wrong (or right)" />
          <ul className="space-y-2">
            {SHOCKS.map((s) => {
              const on = venture.shocks.includes(s.id)
              return (
                <li key={s.id}>
                  <button onClick={() => toggle(s.id)} className={cx('flex w-full items-start gap-3 rounded-[14px] p-3 text-left transition', on ? 'bg-ink text-white' : 'bg-wash hover:bg-black/[.04]')}>
                    <span className={cx('mt-0.5 grid size-4 shrink-0 place-items-center rounded-full', on ? 'bg-white' : 'shadow-[inset_0_0_0_1.5px_var(--color-rule-2)]')}>{on && <i className="size-2 rounded-full bg-ink" />}</span>
                    <span><span className="block text-[13px] font-medium">{s.label}</span><span className={cx('text-[12px]', on ? 'text-white/60' : 'text-ink-3')}>{s.detail}</span></span>
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="mt-4 grid gap-3 border-t border-rule pt-4">
            <CustomShockList venture={venture} update={update} onEdit={setEditing} />
            <CustomShockEditor key={editing?.id ?? 'new'} venture={venture} results={results} update={update} editing={editing} onDone={() => setEditing(null)} />
          </div>
        </Card>
      </div>

      <div className={cx('grid content-start gap-4 transition-opacity', stale && 'opacity-70')}>
        <div className="grid gap-4 md:grid-cols-4">
          <div className="card-ink p-5 md:col-span-1">
            <span className="text-[13px] text-white/60">Survives 3 years</span>
            <div className="num mt-3 text-[44px] leading-none tracking-[-.05em]">{pct(mc.survival)}</div>
            <span className="mt-2 block text-[12px] text-white/50">{venture.shocks.length ? `with ${venture.shocks.length} shock${venture.shocks.length > 1 ? 's' : ''} on` : 'no shocks on'}</span>
          </div>
          {[
            ['Break-even', mc.medianBreakEven ? `Month ${mc.medianBreakEven}` : '36+', `${pct(mc.breakEven18)} by month 18`],
            ['Runs out in year one', pct(mc.dead12), mc.medianDeath ? `typically month ${mc.medianDeath}` : 'none of the futures'],
            ['Cash at month 36', lakh(mc.months[35].p50), `80% between ${lakh(mc.months[35].p10)} and ${lakh(mc.months[35].p90)}`],
          ].map(([l, v, h]) => (
            <Card key={l}><span className="text-[13px] text-ink-2">{l}</span><div className="num mt-3 text-[30px] leading-none tracking-[-.04em]">{v}</div><span className="mt-2 block text-[12px] text-ink-3">{h}</span></Card>
          ))}
        </div>

        <Card>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <h3 className="text-[15px] font-medium tracking-tight">Cash over 36 months</h3>
            <Segmented className="ml-auto" options={['Cash range', 'Survival', 'Three futures']} value={chart} onChange={setChart} />
          </div>
          {chart === 'Cash range' && <><FanChart months={mc.months} height={280} /><p className="mt-2 text-[12px] text-ink-3">Line: the median future. Band: 80% of {mc.runs.toLocaleString('en-IN')} simulated futures. Below the red line, the company is out of cash.</p></>}
          {chart === 'Survival' && <><SurvivalChart months={mc.months} height={280} /><p className="mt-2 text-[12px] text-ink-3">Share of simulated companies that still have cash at each month.</p></>}
          {chart === 'Three futures' && (
            <>
              <ScenarioChart scenarios={results.scenarios} height={280} />
              <div className="mt-3 grid gap-2 sm:grid-cols-3">
                {results.scenarios.map((s) => (
                  <div key={s.id} className="rounded-[14px] bg-wash p-3 text-[12.5px]">
                    <span className="font-medium">{s.label}</span>
                    <p className="mt-1 text-ink-2">{s.dead ? <span className="text-down">Out of cash in month {s.dead}</span> : <>Break-even {monthLabel(s.breakEven)}</>}</p>
                    <p className="text-ink-3">Lowest cash {lakh(s.minCash)}</p>
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>

        <div className="grid gap-4 2xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <Card>
            <CardHead title="Decision map" meta="Survival for every price × marketing combination">
              {map && <Badge tone="soft">best: {pct(map.best.survival)}</Badge>}
            </CardHead>
            {map
              ? <DecisionMap map={map} current={L} onPick={(c) => update((x) => ({ levers: { ...x.levers, priceMult: c.price, marketing: Math.round(c.marketing) } }))} />
              : (
                <div className="grid place-items-center rounded-[16px] border border-dashed border-rule-2 px-6 py-10 text-center">
                  <p className="max-w-[40ch] text-[13.5px] text-ink-2">Runs 7,500 more simulations across 30 price and marketing combinations to find the plan most likely to survive.</p>
                  <Button className="mt-4" onClick={() => setShowMap(true)}><Zap size={15} /> Find the best plan</Button>
                </div>
              )}
          </Card>
          <Card>
            <CardHead title="What to do" meta="Recommendations backed by the numbers above" />
            <ol className="space-y-4">
              {recs.map((r, i) => (
                <li key={r.title} className="flex gap-3">
                  <span className="num grid size-6 shrink-0 place-items-center rounded-full bg-ink text-[11px] text-white">{i + 1}</span>
                  <span><span className="block text-[13.5px] font-medium">{r.title}</span><span className="text-[12.5px] leading-relaxed text-ink-2">{r.detail}</span></span>
                </li>
              ))}
              {!map && <li className="text-[12.5px] text-ink-3">Run the decision map for a price and spend recommendation.</li>}
            </ol>
          </Card>
        </div>
      </div>
    </div>
  )
}
