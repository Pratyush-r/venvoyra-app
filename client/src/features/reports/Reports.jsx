import { useEffect, useState } from 'react'
import { Download, Sparkles, Loader2 } from 'lucide-react'
import { Button, Badge } from '@/components/ui/index.jsx'
import Mark from '@/components/Mark.jsx'
import { useAuth } from '@/lib/auth.jsx'
import { api } from '@/lib/api.js'
import { useVenture, lakh, pct, fmtValue, monthLabel } from '@/lib/venture.jsx'
import { FanChart } from '@/components/venture/charts.jsx'
import { SOURCES, EXPERIMENTS } from '@/lib/sim/templates.js'
import { verdict, riskiest } from '@/lib/sim/explain.js'
import { aiContext } from '@/lib/sim/context.js'
import { failureAnalysis } from '@/lib/sim/next.js'
import { decide, modelContext } from '../model-api/api.js'
import './report.css'
import { PLACE_LABELS, normalizeLocation } from '../simulate/engine/places.js'

/** Written from the figures alone when no AI is configured — same shape as the AI memo. */
function localMemo(venture, results) {
  const v = verdict(results)
  const top = results.sens.rows.slice(0, 3)
  const tested = venture.assumptions.filter((a) => a.source === 'test')
  return {
    headline: `${venture.name}: ${v.headline.charAt(0).toLowerCase() + v.headline.slice(1)}`,
    summary: `${venture.oneLiner} With ${lakh(venture.levers.capital)} of capital, the realistic case breaks even in ${monthLabel(results.scenarios[1].breakEven)}. ${v.detail} The outcome depends most on ${top.map((r) => r.label.toLowerCase()).join(', ')}.`,
    strengths: [
      results.mc.breakEven18 > 0.5 ? `${pct(results.mc.breakEven18)} of futures break even by month 18.` : `The best case breaks even in ${monthLabel(results.scenarios[2].breakEven)}.`,
      tested.length ? `${tested.length} assumption${tested.length > 1 ? 's are' : ' is'} already backed by experiments.` : 'Every number is explicit and editable, with its source shown.',
    ],
    risks: [
      `${top[0].label} alone explains ${pct(top[0].share)} of the spread between good and bad outcomes.`,
      results.mc.bottleneck.share > 0.25 ? `Capacity limits growth in ${pct(results.mc.bottleneck.share)} of futures.` : `In the worst case, cash ${results.scenarios[0].dead ? `runs out in month ${results.scenarios[0].dead}` : `falls to ${lakh(results.scenarios[0].minCash)}`}.`,
    ],
    next_steps: riskiest(venture, results.sens).map((r) => `${EXPERIMENTS[r.key].title} (tests ${r.label.toLowerCase()}).`),
  }
}

export default function Reports() {
  const { name } = useAuth()
  const { venture, results } = useVenture()
  const [memo, setMemo] = useState(null)
  const [src, setSrc] = useState('')
  const [writing, setWriting] = useState(false)
  const [decision, setDecision] = useState(null)

  useEffect(() => { if (venture && results) { setMemo(localMemo(venture, results)); setSrc('Written from the figures (no AI)') } }, [venture?.id, results]) // eslint-disable-line react-hooks/exhaustive-deps
  // the decision and prediction: the council's saved one if there is one, else the simulation and code checks alone
  useEffect(() => {
    if (!venture || !results) return undefined
    if (venture.committee?.decision) { setDecision(venture.committee.decision); return undefined }
    let alive = true
    decide(modelContext(venture, results, { failures: failureAnalysis(venture) })).then((r) => alive && setDecision(r)).catch(() => alive && setDecision(null))
    return () => { alive = false }
  }, [venture?.id, results, venture?.committee?.decision]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!venture || !results || !memo) return null
  const { mc, scenarios } = results

  async function writeWithAI() {
    setWriting(true)
    try {
      const res = await api('/ai/structured', { method: 'POST', body: { prompt: 'memo', input: aiContext(venture, results) } })
      setMemo(res.data); setSrc(`Written by ${res.provider} · ${res.model} from the simulation results`)
    } catch { setSrc('AI not available — kept the memo written from the figures') }
    setWriting(false)
  }

  const List = ({ title, items }) => (
    <div className="avoid-break">
      <h2 className="report-h">{title}</h2>
      <ul className="mt-3 space-y-1.5 text-[13.5px]">{items?.map((t) => <li key={t} className="flex gap-2.5"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-ink" />{t}</li>)}</ul>
    </div>
  )

  return (
    <div className="report-page">
      <div className="no-print mb-4 flex flex-wrap items-center gap-2">
        <span className="text-[14px] text-ink-2">A one-page memo you can send to a mentor, an incubator or an angel.</span>
        <span className="ml-auto" />
        <Button variant="white" onClick={writeWithAI} disabled={writing}>
          {writing ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />} {writing ? 'Writing' : 'Rewrite with AI'}
        </Button>
        <Button onClick={() => window.print()}><Download size={15} /> Download PDF</Button>
      </div>

      <article className="report card mx-auto max-w-[860px] p-10">
        <header className="flex items-start justify-between border-b border-ink pb-6">
          <div>
            <span className="flex items-center gap-2 text-[14px] font-semibold"><Mark size={16} /> Venvyora</span>
            <h1 className="mt-6 text-[34px] leading-none tracking-[-.04em]">{venture.name}</h1>
            <p className="mt-2 text-[14px] text-ink-2">{venture.kind}{venture.city && ` · ${venture.city}`} · prepared by {name}</p>
          </div>
          <div className="text-right text-[12px] text-ink-3">
            <p>{new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
            <p className="num">{mc.runs.toLocaleString('en-IN')} simulations · 36 months</p>
            {venture.sample && <p className="mt-1"><Badge tone="warn">sample data</Badge></p>}
          </div>
        </header>

        <section className="grid grid-cols-4 border-b border-rule">
          {[['Survives 3 years', pct(mc.survival)], ['Break-even (median)', mc.medianBreakEven ? `Month ${mc.medianBreakEven}` : '36+'], ['Capital planned', lakh(venture.levers.capital)], ['Evidence Score', `${results.evidence}%`]].map(([l, v], i) => (
            <div key={l} className={'py-5 ' + (i ? 'border-l border-rule pl-5' : '')}>
              <p className="text-[12px] text-ink-3">{l}</p>
              <p className="num mt-1 text-[22px] tracking-[-.03em]">{v}</p>
            </div>
          ))}
        </section>

        <section className="avoid-break border-b border-rule py-7">
          <h2 className="report-h">Summary</h2>
          <p className="mt-3 text-[19px] leading-snug tracking-[-.015em]">{memo.headline}</p>
          <p className="mt-3 text-[14px] leading-relaxed text-ink-2">{memo.summary}</p>
          <p className="mt-3 text-[11.5px] text-ink-3">{src}</p>
        </section>

        {venture.committee && (
          <section className="avoid-break border-b border-rule py-7">
            <div className="flex items-baseline justify-between"><h2 className="report-h">Investment committee</h2><span className="text-[12px] text-ink-3">AI Council, capped by the simulation</span></div>
            <p className="mt-3 text-[19px] tracking-[-.015em]">{venture.committee.verdict}</p>
            <p className="mt-2 text-[14px] leading-relaxed text-ink-2">{venture.committee.memo}</p>
            {venture.committee.conditions?.length > 0 && <ul className="mt-3 space-y-1 text-[13px]">{venture.committee.conditions.map((c) => <li key={c}>— {c}</li>)}</ul>}
          </section>
        )}

        {decision && (
          <section className="avoid-break border-b border-rule py-7">
            <div className="flex items-baseline justify-between"><h2 className="report-h">Decision and prediction</h2><span className="text-[12px] text-ink-3">{venture.committee?.decision ? 'Weighs the council you saved' : 'From the simulation and code checks'}</span></div>
            <p className="mt-3 text-[19px] tracking-[-.015em]">{decision.decision}</p>
            <p className="mt-1 text-[13px] text-ink-2">{decision.bindingRule}</p>
            <p className="mt-3 text-[14px] leading-relaxed">{decision.prediction.statement}</p>
            <p className="mt-2 text-[11.5px] text-ink-3">{decision.prediction.basis}</p>
            <h3 className="mt-5 text-[12px] uppercase tracking-[.08em] text-ink-3">How far to trust it: {decision.confidence.overall.level}</h3>
            <p className="mt-1 text-[13px] text-ink-2">{decision.confidence.overall.because}</p>
            <ul className="mt-2 space-y-1 text-[12.5px]">{decision.confidence.dimensions.map((d) => <li key={d.id}><b className="font-medium">{d.title}:</b> {d.level}. <span className="text-ink-2">{d.because}</span></li>)}</ul>
            <h3 className="mt-5 text-[12px] uppercase tracking-[.08em] text-ink-3">Seven classic mistakes, checked</h3>
            <ul className="mt-2 space-y-1 text-[12.5px]">{decision.mistakeAudit.map((m) => <li key={m.id}><b className="font-medium">{m.status}.</b> {m.finding}</li>)}</ul>
            {decision.whatWouldProveThisWrong.length > 0 && (
              <>
                <h3 className="mt-5 text-[12px] uppercase tracking-[.08em] text-ink-3">What would prove this wrong</h3>
                <ul className="mt-2 space-y-1 text-[12.5px]">{decision.whatWouldProveThisWrong.map((w, i) => <li key={i}>{w.signal}: <span className="text-ink-2">{w.killLine}</span></li>)}</ul>
              </>
            )}
          </section>
        )}

        <section className="avoid-break border-b border-rule py-7">
          <div className="flex items-baseline justify-between"><h2 className="report-h">Cash over 36 months</h2><span className="text-[12px] text-ink-3">median and 80% range</span></div>
          <div className="mt-3"><FanChart months={mc.months} height={200} /></div>
          <table className="mt-4 w-full text-[13px]">
            <thead><tr className="text-left text-[11.5px] text-ink-3"><th className="py-1.5 font-normal">Scenario</th><th className="font-normal">Break-even</th><th className="font-normal">Lowest cash</th><th className="text-right font-normal">Cash at month 36</th></tr></thead>
            <tbody>
              {[...scenarios].reverse().map((s) => (
                <tr key={s.id} className="border-t border-rule">
                  <td className="py-2">{s.label}</td>
                  <td>{s.dead ? `out of cash, month ${s.dead}` : monthLabel(s.breakEven)}</td>
                  <td className="num">{lakh(s.minCash)}</td>
                  <td className="num text-right">{s.dead ? '—' : lakh(s.endCash)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {(() => {
          const loc = normalizeLocation(venture.location)
          if (!loc) return null
          const name = (p) => p.name || PLACE_LABELS[p.type]
          const t = loc.target, out = (id) => mc.places?.find((p) => p.id === id)
          return (
            <section className="avoid-break border-b border-rule py-7">
              <div className="flex items-baseline justify-between"><h2 className="report-h">Location plan</h2><span className="text-[12px] text-ink-3">Full detail: Places and scale</span></div>
              <p className="mt-3 text-[14px]">Launch in {name(loc.launch)} ({PLACE_LABELS[loc.launch.type].toLowerCase()}){loc.expansions.map((e) => `, then ${name(e)} (${PLACE_LABELS[e.type].toLowerCase()}) ${e.start.kind === 'month' ? `in month ${e.start.month}` : `after ${e.start.months} profitable months`}`).join('')}.</p>
              {loc.expansions.length > 0 && <p className="mt-1 text-[13px] text-ink-2">{loc.expansions.map((e) => { const o = out(e.id); return o ? `${name(e)} opens in ${pct(o.openedShare)} of futures${o.medianOpen ? `, typically month ${o.medianOpen}` : ''}` : null }).filter(Boolean).join('; ')}.</p>}
              {t && <p className="mt-1 text-[13px] text-ink-2">Target: {t.kind === 'places' ? `${t.value} places open` : t.kind === 'revenue' ? `${lakh(t.value)} revenue in a month` : `${t.value.toLocaleString('en-IN')} active customers`} by month {t.by}. Reached in <span className="num">{pct(mc.target?.share ?? 0)}</span> of futures{mc.target?.medianMonth ? `, typically month ${mc.target.medianMonth}` : ''}.</p>}
            </section>
          )
        })()}

        <section className="grid grid-cols-3 gap-8 border-b border-rule py-7">
          <List title="Strengths" items={memo.strengths} />
          <List title="Risks" items={memo.risks} />
          <List title="Next steps" items={memo.next_steps} />
        </section>

        <section className="avoid-break py-7">
          <h2 className="report-h">Key assumptions</h2>
          <table className="mt-3 w-full text-[12.5px]">
            <thead><tr className="text-left text-[11.5px] text-ink-3"><th className="py-1.5 font-normal">Assumption</th><th className="font-normal">Range</th><th className="font-normal">Source</th><th className="text-right font-normal">Drives</th></tr></thead>
            <tbody>
              {results.sens.rows.slice(0, 8).map((r) => {
                const a = venture.assumptions.find((x) => x.key === r.key)
                return (
                  <tr key={r.key} className="border-t border-rule">
                    <td className="py-1.5">{a.label}</td>
                    <td className="num">{fmtValue(a, a.low)} – <b className="font-medium">{fmtValue(a, a.likely)}</b> – {fmtValue(a, a.high)}</td>
                    <td>{SOURCES[a.source]?.label}</td>
                    <td className="num text-right">{pct(r.share)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>

        <footer className="mt-2 flex justify-between border-t border-rule pt-4 text-[11px] text-ink-3">
          <span>Venvyora · built by Midnight Syntax</span>
          <span>A simulation of stated assumptions, not a forecast or financial advice.</span>
        </footer>
      </article>
    </div>
  )
}
