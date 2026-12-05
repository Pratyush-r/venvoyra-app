import { useEffect, useMemo, useState } from 'react'
import { Download, Loader2, Plus, Sparkles, Trash2, Zap } from 'lucide-react'
import { Area, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Badge, Button, Card, CardHead, Empty, Input, Segmented, cx } from '@/components/ui/index.jsx'
import { useVenture, lakh, pct } from '@/lib/venture.jsx'
import { api } from '@/lib/api.js'
import { engineV2On } from '../simulate/engine/flag.js'
import { FACTOR_KEYS, MAX_EXPANSIONS, PLACE_FACTORS, PLACE_LABELS, PLACE_TYPES, factorOf, normalizeLocation } from '../simulate/engine/places.js'
import { compareLocations } from '../simulate/engine/legacy.js'
import { decide, modelContext, modelTemplate } from '../model-api/api.js'
import '../reports/report.css'

/*
 * Places and scale: where the business launches, where it expands and when, and what scale the founder is aiming for.
 * Every place figure is a factor against a metro, shown with whether a published source backs it. The engine does the maths
 * (engine/places.js, run.js); the AI may only suggest a place type and factor edits for a named town (POST /api/model/place).
 */

const TYPE_SHORT = { rural: 'Village', town: 'Town', tier2: 'Tier-2', metro: 'Metro' }
const SHORT_TYPE = Object.fromEntries(Object.entries(TYPE_SHORT).map(([k, v]) => [v, k]))
const TARGETS = { Places: 'places', Revenue: 'revenue', Customers: 'customers' }
const TARGET_LABEL = Object.fromEntries(Object.entries(TARGETS).map(([k, v]) => [v, k]))
const newId = () => `place-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`
const numOr = (s, d) => (s === '' || !Number.isFinite(Number(s)) ? d : Number(s))

function targetText(t) {
  if (!t) return ''
  const v = t.kind === 'places' ? `${t.value} place${t.value === 1 ? '' : 's'} open` : t.kind === 'revenue' ? `${lakh(t.value)} revenue in a month` : `${t.value.toLocaleString('en-IN')} active customers`
  return `${v} by month ${t.by}`
}
const opensText = (e) => (e.start.kind === 'month' ? `month ${e.start.month}` : `after ${e.start.months} profitable months`)

function TypePicker({ value, onChange }) {
  return <Segmented options={PLACE_TYPES.map((t) => TYPE_SHORT[t])} value={TYPE_SHORT[value]} onChange={(s) => onChange(SHORT_TYPE[s])} />
}

/** The six factors for one place: value against a metro, editable, with where the number comes from. */
function Factors({ place, onChange, reasons }) {
  return (
    <ul className="grid gap-1.5">
      {FACTOR_KEYS.map((k) => {
        const f = PLACE_FACTORS[k], v = factorOf(place, k), edited = place.factors?.[k] !== undefined
        return (
          <li key={k} className="grid grid-cols-[minmax(0,1fr)_72px] items-center gap-2 text-[12px]">
            <span className="text-ink-2">{f.label}
              <span className="block text-[11px] text-ink-3">{edited ? (reasons?.[k] ? `Edited: ${reasons[k]}` : 'Edited') : f.sourced ? 'Published source, see report' : 'Our calibration choice'}</span>
            </span>
            <Input type="number" step="0.05" value={v} aria-label={`${f.label}, times a metro`} className="h-8 px-3 text-right"
              onChange={(e) => onChange({ ...(place.factors ?? {}), [k]: numOr(e.target.value, f.values[place.type]) })} />
          </li>
        )
      })}
      <li className="text-[11px] text-ink-3">Times a metro (metro = 1). Edits stay within half to double the type's value.</li>
    </ul>
  )
}

/** Median revenue by place, one line each: ink for the launch place, greys for the rest. */
function PlaceRevenueChart({ places, height = 240 }) {
  const data = places[0].revenue.map((_, i) => Object.fromEntries([['m', i + 1], ...places.map((p) => [p.id, p.revenue[i].p50])]))
  const dash = ['', '5 4', '2 3', '8 3']
  return (
    <div style={{ height }}>
      <ResponsiveContainer>
        <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <XAxis dataKey="m" tick={{ fontSize: 11, fill: 'var(--color-ink-3)' }} axisLine={false} tickLine={false} ticks={[1, 6, 12, 18, 24, 30, 36]} />
          <YAxis tick={{ fontSize: 11, fill: 'var(--color-ink-3)' }} axisLine={false} tickLine={false} width={58} tickFormatter={lakh} />
          <Tooltip contentStyle={{ borderRadius: 12, border: 'none', boxShadow: '0 0 0 1px var(--color-rule)', fontSize: 12 }} labelFormatter={(m) => `Month ${m}`}
            formatter={(v, id) => [lakh(v), places.find((p) => p.id === id)?.name || id]} />
          <Area dataKey={places[0].id} stroke="none" fill="var(--color-ink)" fillOpacity={0.05} isAnimationActive={false} />
          {places.map((p, i) => <Line key={p.id} dataKey={p.id} stroke={i ? 'var(--color-ink-3)' : 'var(--color-ink)'} strokeDasharray={dash[i]} strokeWidth={i ? 1.4 : 1.8} dot={false} isAnimationActive={false} />)}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  )
}

export default function Places() {
  const { venture, results, update, stale } = useVenture()
  const [compare, setCompare] = useState(null)
  const [comparing, setComparing] = useState(false)
  const [suggesting, setSuggesting] = useState(null) // place id being suggested
  const [notes, setNotes] = useState({}) // place id -> { text, reasons }
  const [checks, setChecks] = useState(null)

  const loc = venture?.location
  const norm = useMemo(() => normalizeLocation(loc), [loc])
  const mc = results?.mc
  const key = JSON.stringify([venture?.assumptions, venture?.levers, venture?.shocks, venture?.customShocks, loc])
  useEffect(() => { setCompare(null) }, [key])
  // the decision engine's location checks (pure code on the server); hidden if the server is down
  useEffect(() => {
    if (!venture || !results || !norm) { setChecks(null); return undefined }
    let alive = true
    decide(modelContext(venture, results)).then((r) => alive && setChecks(r.locationChecks ?? [])).catch(() => alive && setChecks(null))
    return () => { alive = false }
  }, [key, results]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!venture || !results) return null

  if (!engineV2On()) {
    return (
      <Card className="max-w-[560px]">
        <CardHead title="Places and scale" meta="Needs the new engine" />
        <p className="text-[13.5px] text-ink-2">Launch places, expansion and scale targets run on the new simulation engine, which is switched off in this browser.</p>
        <Button size="sm" className="mt-4" onClick={() => { localStorage.setItem('vy.engine', 'v2'); window.location.reload() }}>Switch on the new engine</Button>
      </Card>
    )
  }

  const setLoc = (fn) => update((x) => ({ location: fn(x.location) }))
  const setLaunch = (patch) => setLoc((l) => ({ ...l, launch: { ...l.launch, ...patch } }))
  const setExp = (id, patch) => setLoc((l) => ({ ...l, expansions: l.expansions.map((e) => (e.id === id ? { ...e, ...patch } : e)) }))

  if (!norm) {
    return (
      <Card className="max-w-[620px]">
        <CardHead title="Where are you launching?" meta="Many businesses prove themselves in a small place first" />
        <p className="text-[13.5px] text-ink-2">Set your launch town and its type. Your assumption sheet stays as it is: it describes that place. Then add where you want to expand, when, and the scale you are aiming for.</p>
        <div className="mt-4 flex flex-wrap gap-2">
          {PLACE_TYPES.map((t) => (
            <Button key={t} size="sm" variant={t === 'town' ? 'ink' : 'white'}
              onClick={() => update({ location: { launch: { name: venture.city || '', type: t }, expansions: [], target: { kind: 'places', value: 2, by: 36 } } })}>
              Launch in a {PLACE_LABELS[t].toLowerCase()}
            </Button>
          ))}
        </div>
      </Card>
    )
  }

  async function suggest(placeId, town) {
    if (!town || town.trim().length < 2) { setNotes((n) => ({ ...n, [placeId]: { text: 'Type the town name first.' } })); return }
    setSuggesting(placeId)
    try {
      const r = await api('/model/place', { method: 'POST', body: { town, template: modelTemplate(venture) } })
      const d = r.data
      if (d.mode === 'ai') {
        const patch = { type: d.type, factors: d.factors }
        placeId === 'launch' ? setLaunch(patch) : setExp(placeId, patch)
        setNotes((n) => ({ ...n, [placeId]: { text: `Suggested by ${d.provider} · ${d.model}: ${d.reasons?.type ?? ''} Check every factor.`, reasons: d.reasons } }))
      } else setNotes((n) => ({ ...n, [placeId]: { text: d.note } }))
    } catch {
      setNotes((n) => ({ ...n, [placeId]: { text: 'The server is not answering. Pick the place type yourself.' } }))
    }
    setSuggesting(null)
  }

  function runCompare() {
    setComparing(true)
    setTimeout(() => { setCompare(compareLocations(venture, { runs: 1000 })); setComparing(false) }, 20)
  }

  const exps = loc.expansions ?? []
  const target = norm.target
  const placesOut = mc.places ?? []
  const nameOf = (p) => p.name || PLACE_LABELS[p.type]

  return (
    <div className="grid gap-4 xl:grid-cols-[360px_minmax(0,1fr)]">
      <div className="no-print grid content-start gap-4">
        <Card>
          <CardHead title="Launch place" meta="Your assumption sheet describes this place">
            <button onClick={() => update({ location: null })} className="text-[12px] text-ink-3 hover:text-down">Clear places</button>
          </CardHead>
          <div className="grid gap-3">
            <Input value={loc.launch.name ?? ''} onChange={(e) => setLaunch({ name: e.target.value })} placeholder="Town or city, e.g. Karaikudi" aria-label="Launch town" />
            <TypePicker value={norm.launch.type} onChange={(type) => setLaunch({ type, factors: {} })} />
            <Button size="sm" variant="white" onClick={() => suggest('launch', loc.launch.name)} disabled={suggesting === 'launch'}>
              {suggesting === 'launch' ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} Suggest for this town
            </Button>
            {notes.launch && <p className="text-[11.5px] text-ink-3">{notes.launch.text}</p>}
            <details>
              <summary className="cursor-pointer text-[12.5px] text-ink-2">Factors against a metro</summary>
              <div className="mt-2"><Factors place={norm.launch} reasons={notes.launch?.reasons} onChange={(factors) => setLaunch({ factors })} /></div>
            </details>
          </div>
        </Card>

        <Card>
          <CardHead title="Expansion places" meta={`Up to ${MAX_EXPANSIONS}`} />
          <ul className="grid gap-4">
            {exps.map((e, i) => {
              const n = norm.expansions.find((x) => x.id === e.id)
              if (!n) return null
              return (
                <li key={e.id} className="grid gap-2.5 rounded-[14px] bg-wash p-3">
                  <div className="flex items-center gap-2">
                    <span className="num grid size-6 shrink-0 place-items-center rounded-full bg-ink text-[11px] text-white">{i + 2}</span>
                    <Input value={e.name ?? ''} onChange={(ev) => setExp(e.id, { name: ev.target.value })} placeholder="e.g. Madurai" aria-label={`Place ${i + 2} name`} className="h-9 flex-1" />
                    <button onClick={() => setLoc((l) => ({ ...l, expansions: l.expansions.filter((x) => x.id !== e.id) }))} className="p-1 text-ink-3 hover:text-down" aria-label={`Remove ${nameOf(n)}`}><Trash2 size={14} /></button>
                  </div>
                  <TypePicker value={n.type} onChange={(type) => setExp(e.id, { type, factors: {} })} />
                  <div className="grid grid-cols-[auto_1fr] items-center gap-2 text-[12.5px]">
                    <Segmented options={['Month', 'After profit']} value={n.start.kind === 'month' ? 'Month' : 'After profit'}
                      onChange={(s) => setExp(e.id, { start: s === 'Month' ? { kind: 'month', month: 12 } : { kind: 'afterProfit', months: 3 } })} />
                    <Input type="number" min={1} max={n.start.kind === 'month' ? 36 : 12} className="h-9"
                      aria-label={n.start.kind === 'month' ? 'Opening month' : 'Profitable months in a row before opening'}
                      value={n.start.kind === 'month' ? e.start?.month ?? '' : e.start?.months ?? ''}
                      onChange={(ev) => setExp(e.id, { start: n.start.kind === 'month' ? { kind: 'month', month: ev.target.value } : { kind: 'afterProfit', months: ev.target.value } })} />
                  </div>
                  <p className="text-[11px] text-ink-3">{n.start.kind === 'month' ? 'Opens in this month whatever happens.' : 'Opens once the company has been profitable this many months in a row and can pay the setup cost.'}</p>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="grid gap-1 text-[11.5px] text-ink-3">Setup cost (₹, once)
                      <Input type="number" min={0} className="h-9" value={e.setupCost ?? ''} onChange={(ev) => setExp(e.id, { setupCost: ev.target.value })} />
                    </label>
                    <label className="grid gap-1 text-[11.5px] text-ink-3">Marketing (₹ a month)
                      <Input type="number" min={0} className="h-9" value={e.marketing ?? ''} onChange={(ev) => setExp(e.id, { marketing: ev.target.value })} />
                    </label>
                  </div>
                  <Button size="sm" variant="white" onClick={() => suggest(e.id, e.name)} disabled={suggesting === e.id}>
                    {suggesting === e.id ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} Suggest for this town
                  </Button>
                  {notes[e.id] && <p className="text-[11.5px] text-ink-3">{notes[e.id].text}</p>}
                  <details>
                    <summary className="cursor-pointer text-[12.5px] text-ink-2">Factors against a metro</summary>
                    <div className="mt-2"><Factors place={n} reasons={notes[e.id]?.reasons} onChange={(factors) => setExp(e.id, { factors })} /></div>
                  </details>
                </li>
              )
            })}
          </ul>
          {exps.length < MAX_EXPANSIONS && (
            <Button size="sm" variant="white" className="mt-3"
              onClick={() => setLoc((l) => ({ ...l, expansions: [...(l.expansions ?? []), { id: newId(), name: '', type: 'tier2', start: { kind: 'afterProfit', months: 3 }, setupCost: Math.round((venture.assumptions.find((a) => a.key === 'startupCost')?.likely ?? 0) * 0.7), marketing: venture.levers.marketing }] }))}>
              <Plus size={14} /> Add a place
            </Button>
          )}
          {!exps.length && <p className="mt-2 text-[12px] text-ink-3">The setup cost starts at 70% of your startup cost and marketing at your current spend; change both.</p>}
        </Card>

        <Card>
          <CardHead title="Scale target" meta="What you are aiming for" />
          <div className="grid gap-2.5">
            <Segmented options={Object.keys(TARGETS)} value={TARGET_LABEL[loc.target?.kind] ?? 'Places'}
              onChange={(s) => setLoc((l) => ({ ...l, target: { ...(l.target ?? { by: 36 }), kind: TARGETS[s], value: TARGETS[s] === 'places' ? 2 : TARGETS[s] === 'revenue' ? 1000000 : 1000 } }))} />
            <div className="grid grid-cols-2 gap-2">
              <label className="grid gap-1 text-[11.5px] text-ink-3">{loc.target?.kind === 'revenue' ? 'Monthly revenue (₹)' : loc.target?.kind === 'customers' ? 'Active customers' : 'Places open (incl. launch)'}
                <Input type="number" min={1} className="h-9" value={loc.target?.value ?? ''} onChange={(e) => setLoc((l) => ({ ...l, target: { kind: 'places', by: 36, ...l.target, value: e.target.value } }))} />
              </label>
              <label className="grid gap-1 text-[11.5px] text-ink-3">By month
                <Input type="number" min={1} max={36} className="h-9" value={loc.target?.by ?? ''} onChange={(e) => setLoc((l) => ({ ...l, target: { kind: 'places', value: 2, ...l.target, by: e.target.value } }))} />
              </label>
            </div>
          </div>
        </Card>
      </div>

      <div className={cx('grid content-start gap-4 transition-opacity', stale && 'opacity-70')}>
        <div className="no-print grid gap-4 md:grid-cols-3">
          <div className="card-ink p-5">
            <span className="text-[13px] text-white/60">{target ? `Reaches ${targetText(target)}` : 'Survives 3 years'}</span>
            <div className="num mt-3 text-[44px] leading-none tracking-[-.05em]">{pct(target ? mc.target?.share ?? 0 : mc.survival)}</div>
            <span className="mt-2 block text-[12px] text-white/50">{target ? (mc.target?.medianMonth ? `typically in month ${mc.target.medianMonth}` : 'in none of the futures') : 'set a scale target to see your chance of reaching it'}</span>
          </div>
          <Card><span className="text-[13px] text-ink-2">Survives 3 years</span><div className="num mt-3 text-[30px] leading-none tracking-[-.04em]">{pct(mc.survival)}</div><span className="mt-2 block text-[12px] text-ink-3">with every place in the plan</span></Card>
          <Card>
            <span className="text-[13px] text-ink-2">Expansions open</span>
            {placesOut.length > 1
              ? <ul className="mt-2 space-y-1 text-[12.5px]">{placesOut.slice(1).map((p) => <li key={p.id}><span className="font-medium">{nameOf(p)}</span>: <span className="num">{pct(p.openedShare)}</span> of futures{p.medianOpen ? `, typically month ${p.medianOpen}` : ''}</li>)}</ul>
              : <p className="mt-3 text-[12.5px] text-ink-3">No expansion places yet.</p>}
          </Card>
        </div>

        <Card className="no-print">
          <CardHead title="Revenue by place" meta={`median of ${mc.runs.toLocaleString('en-IN')} futures; a place that has not opened earns nothing`} />
          {placesOut.length ? <PlaceRevenueChart places={placesOut} /> : <Empty title="No places yet" />}
          <ul className="mt-2 flex flex-wrap gap-3 text-[12px] text-ink-3">{placesOut.map((p, i) => <li key={p.id}>{i === 0 ? 'Solid' : 'Dashed'}: {nameOf(p)} ({TYPE_SHORT[p.type]})</li>)}</ul>
        </Card>

        <Card className="no-print">
          <CardHead title="Where to launch, and when to expand" meta="The same futures for every option, so differences are the choice, not luck">
            {compare && <Badge tone="soft">1,000 futures each</Badge>}
          </CardHead>
          {!compare ? (
            <div className="grid place-items-center rounded-[16px] border border-dashed border-rule-2 px-6 py-8 text-center">
              <p className="max-w-[46ch] text-[13.5px] text-ink-2">Runs your plan launched in each type of place, and with expansion never, at months 6, 12 or 18, or after 3 profitable months.</p>
              <Button className="mt-4" onClick={runCompare} disabled={comparing}>{comparing ? <Loader2 size={15} className="animate-spin" /> : <Zap size={15} />} Compare</Button>
            </div>
          ) : <CompareTables compare={compare} target={target} />}
        </Card>

        <LocationReport venture={venture} norm={norm} mc={mc} compare={compare} checks={checks} nameOf={nameOf} />
      </div>
    </div>
  )
}

function CompareTables({ compare, target }) {
  const head = <tr className="text-left text-[11.5px] text-ink-3"><th className="py-1.5 font-normal" /><th className="font-normal">Survives 3 years</th>{target && <th className="font-normal">Reaches target</th>}<th className="text-right font-normal">Median cash, month 36</th></tr>
  const row = (label, r, mine) => (
    <tr key={label} className={cx('border-t border-rule', mine && 'font-medium')}>
      <td className="py-2">{label}{mine && <span className="ml-2 text-[11px] font-normal text-ink-3">your plan</span>}</td>
      <td className="num">{pct(r.survival)}</td>{target && <td className="num">{r.target === null ? '—' : pct(r.target)}</td>}<td className="num text-right">{lakh(r.cash36)}</td>
    </tr>
  )
  return (
    <div className="grid gap-5 text-[13px]">
      <table className="w-full"><thead>{head}</thead><tbody>{compare.launch.map((r) => row(`Launch in a ${PLACE_LABELS[r.type].toLowerCase()}`, r, r.current))}</tbody></table>
      {compare.timing.length > 0 && <table className="w-full"><thead>{head}</thead><tbody>{compare.timing.map((r) => row(r.label, r, r.id === 'plan'))}</tbody></table>}
      <p className="text-[11.5px] text-ink-3">Launching elsewhere rescales your sheet by the place factors; your expansion places keep their own figures. With a fixed month, later places open 6 months apart.</p>
    </div>
  )
}

/** The printable location report. */
function LocationReport({ venture, norm, mc, compare, checks, nameOf }) {
  const all = [norm.launch, ...norm.expansions]
  return (
    <article className="report card p-8">
      <header className="flex items-start justify-between border-b border-ink pb-5">
        <div>
          <p className="report-h">Location report</p>
          <h2 className="mt-3 text-[26px] leading-none tracking-[-.03em]">{venture.name}</h2>
          <p className="mt-2 text-[13px] text-ink-2">{all.map((p) => `${nameOf(p)} (${PLACE_LABELS[p.type]})`).join(' → ')}</p>
        </div>
        <div className="flex flex-col items-end gap-2 text-right text-[12px] text-ink-3">
          <Button size="sm" className="no-print" onClick={() => window.print()}><Download size={14} /> Download PDF</Button>
          <p>{new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
          <p className="num">{mc.runs.toLocaleString('en-IN')} simulations · 36 months</p>
          {venture.sample && <Badge tone="warn">sample data</Badge>}
        </div>
      </header>

      <section className="avoid-break grid grid-cols-3 border-b border-rule">
        {[
          ['Survives 3 years', pct(mc.survival)],
          [norm.target ? `Reaches ${targetText(norm.target)}` : 'Scale target', norm.target ? pct(mc.target?.share ?? 0) : 'not set'],
          ['Typical month reached', norm.target && mc.target?.medianMonth ? `Month ${mc.target.medianMonth}` : '—'],
        ].map(([l, v], i) => (
          <div key={l} className={cx('py-4', i && 'border-l border-rule pl-4')}><p className="text-[12px] text-ink-3">{l}</p><p className="num mt-1 text-[20px] tracking-[-.03em]">{v}</p></div>
        ))}
      </section>

      <section className="avoid-break border-b border-rule py-5">
        <h3 className="report-h">The plan</h3>
        <table className="mt-3 w-full text-[12.5px]">
          <thead><tr className="text-left text-[11.5px] text-ink-3"><th className="py-1 font-normal">Place</th><th className="font-normal">Type</th><th className="font-normal">Opens</th><th className="font-normal">Setup</th><th className="font-normal">Marketing a month</th><th className="text-right font-normal">Opened in</th></tr></thead>
          <tbody>
            {all.map((p, i) => {
              const out = mc.places?.find((x) => x.id === p.id)
              return (
                <tr key={p.id} className="border-t border-rule">
                  <td className="py-1.5">{nameOf(p)}</td><td>{PLACE_LABELS[p.type]}</td>
                  <td>{i === 0 ? 'launch' : opensText(p)}</td>
                  <td className="num">{i === 0 ? '—' : lakh(p.setupCost)}</td>
                  <td className="num">{i === 0 ? lakh(venture.levers.marketing) : lakh(p.marketing)}</td>
                  <td className="num text-right">{out ? `${pct(out.openedShare)}${out.medianOpen && i ? `, month ${out.medianOpen}` : ''}` : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </section>

      <section className="avoid-break border-b border-rule py-5">
        <h3 className="report-h">Place factors against a metro</h3>
        <table className="mt-3 w-full text-[12.5px]">
          <thead><tr className="text-left text-[11.5px] text-ink-3"><th className="py-1 font-normal">Factor</th>{all.map((p) => <th key={p.id} className="font-normal">{nameOf(p)}</th>)}<th className="font-normal">Source</th></tr></thead>
          <tbody>
            {FACTOR_KEYS.map((k) => (
              <tr key={k} className="border-t border-rule">
                <td className="py-1.5">{PLACE_FACTORS[k].label}</td>
                {all.map((p) => <td key={p.id} className="num">{factorOf(p, k).toFixed(2)}{p.factors?.[k] !== undefined ? ' (edited)' : ''}</td>)}
                <td className="text-ink-3">{PLACE_FACTORS[k].sourced ? 'Published survey, partly' : 'Our calibration choice'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-[11px] text-ink-3">Price: MoSPI Household Consumption Expenditure Survey 2022-23 (rural spending 58% of urban). Rent and wages: PLFS salaried earnings (rural about 30% below urban) and Cushman &amp; Wakefield (tier-2 employment costs up to 25% lower). Full sources: server/src/features/model/benchmarks/places.json.</p>
      </section>

      {checks?.length > 0 && (
        <section className="avoid-break border-b border-rule py-5">
          <h3 className="report-h">Location checks</h3>
          <ul className="mt-3 space-y-1.5 text-[13px]">{checks.map((c) => <li key={c.id}><b className="font-medium">{c.status}.</b> {c.finding}</li>)}</ul>
        </section>
      )}

      {compare && (
        <section className="avoid-break border-b border-rule py-5">
          <h3 className="report-h">Where to launch, and when to expand</h3>
          <div className="mt-3"><CompareTables compare={compare} target={norm.target} /></div>
        </section>
      )}

      <footer className="mt-2 flex justify-between pt-3 text-[11px] text-ink-3">
        <span>Venvyora · built by Midnight Syntax</span>
        <span>A simulation of stated assumptions and place factors, not a forecast or financial advice.</span>
      </footer>
    </article>
  )
}
