import { useDeferredValue, useMemo, useState } from 'react'
import { Loader2, Pencil, Sparkles, Trash2 } from 'lucide-react'
import { Badge, Button, Input, cx } from '@/components/ui/index.jsx'
import { pct } from '@/lib/venture.jsx'
import { api } from '@/lib/api.js'
import { monteCarlo } from '@/lib/sim/engine.js'
import { engineV2On } from './engine/flag.js'
import { CUSTOM_FIELDS, describeCustom, normalizeCustom, parseDisaster } from './engine/custom.js'

/*
 * The founder's own disasters in the stress lab. Words -> fields (AI on the server, or the keyword reader when there is no
 * key) -> the founder checks and edits every field -> saved on the venture as `customShocks`, switched on through `shocks`
 * like any built-in shock. The AI never sees or produces a survival figure: the preview below is the engine's own run.
 */

const PREVIEW_RUNS = 2000 // and seed 7: the same futures as the headline, so "without it" matches the number at the top
const UNIT = { mult: '%', points: 'points', inr: '₹', months: 'months' }
const HINT = { mult: 'change, e.g. −40 or +25', points: 'added, e.g. 3', inr: 'paid once', months: 'late' }

/** engine value -> what the founder types (percent change, points, rupees, months) */
const show = (f, v) => (f.kind === 'mult' ? Math.round((v - 1) * 100) : f.kind === 'points' ? Math.round(v * 1000) / 10 : v)
/** what the founder typed -> engine value */
const read = (f, s) => {
  const x = Number(s)
  if (s === '' || !Number.isFinite(x)) return f.neutral
  return f.kind === 'mult' ? 1 + x / 100 : f.kind === 'points' ? x / 100 : x
}
const toForm = (s) => ({ label: s.label, text: s.text ?? '', from: String(s.from), to: s.to === null ? '' : String(s.to), open: s.to === null, ...Object.fromEntries(CUSTOM_FIELDS.map((f) => [f.key, String(show(f, s[f.key]))])) })
const fromForm = (form, id) => normalizeCustom({
  id, label: form.label, text: form.text, from: form.from, to: form.open ? null : form.to,
  ...Object.fromEntries(CUSTOM_FIELDS.map((f) => [f.key, read(f, form[f.key])])),
})

const fixedCostsOf = (venture) => venture.assumptions.find((a) => a.key === 'fixedCosts')?.likely ?? 0
const newId = () => `custom-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`

/** The saved custom shocks, in the same toggle style as the built-in ones. */
export function CustomShockList({ venture, update, onEdit }) {
  const customs = venture.customShocks ?? []
  if (!customs.length) return null
  const toggle = (id) => update((x) => ({ shocks: x.shocks.includes(id) ? x.shocks.filter((s) => s !== id) : [...x.shocks, id] }))
  const remove = (id) => update((x) => ({ shocks: x.shocks.filter((s) => s !== id), customShocks: (x.customShocks ?? []).filter((c) => c.id !== id) }))
  return (
    <ul className="space-y-2">
      {customs.map((raw) => {
        const s = normalizeCustom(raw)
        const on = venture.shocks.includes(s.id)
        return (
          <li key={s.id} className={cx('flex items-start gap-3 rounded-[14px] p-3 transition', on ? 'bg-ink text-white' : 'bg-wash')}>
            <button onClick={() => toggle(s.id)} className="flex flex-1 items-start gap-3 text-left" aria-pressed={on}>
              <span className={cx('mt-0.5 grid size-4 shrink-0 place-items-center rounded-full', on ? 'bg-white' : 'shadow-[inset_0_0_0_1.5px_var(--color-rule-2)]')}>{on && <i className="size-2 rounded-full bg-ink" />}</span>
              <span>
                <span className="flex items-center gap-2 text-[13px] font-medium">{s.label} <Badge tone="soft" className="h-5 text-[11px]">yours</Badge></span>
                <span className={cx('text-[12px]', on ? 'text-white/60' : 'text-ink-3')}>{describeCustom(s)}</span>
              </span>
            </button>
            <span className="flex shrink-0 gap-1">
              <button onClick={() => onEdit(s)} className={cx('p-1', on ? 'text-white/60 hover:text-white' : 'text-ink-3 hover:text-ink')} aria-label={`Edit ${s.label}`}><Pencil size={14} /></button>
              <button onClick={() => remove(s.id)} className={cx('p-1', on ? 'text-white/60 hover:text-white' : 'text-ink-3 hover:text-down')} aria-label={`Delete ${s.label}`}><Trash2 size={14} /></button>
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** Text box -> draft -> editable fields -> engine preview -> saved and switched on. */
export function CustomShockEditor({ venture, results, update, editing, onDone }) {
  const [text, setText] = useState('')
  const [reading, setReading] = useState(false)
  const [form, setForm] = useState(() => (editing ? toForm(editing) : null))
  const [id, setId] = useState(() => editing?.id ?? null)
  const [reasons, setReasons] = useState({})
  const [source, setSource] = useState(editing ? 'Editing your saved shock' : '')
  const [showAll, setShowAll] = useState(false)

  const spec = useMemo(() => (form ? fromForm(form, id) : null), [form, id])
  const later = useDeferredValue(spec) // typing stays quick; the preview follows
  // the engine's own answer, on the headline's seeds: with and without this shock, everything else as it is now
  const preview = useMemo(() => {
    if (!later) return null
    const others = venture.shocks.filter((s) => s !== later.id)
    const ctx = { ...venture, customShocks: [...(venture.customShocks ?? []).filter((c) => c.id !== later.id), later] }
    const without = !venture.shocks.includes(later.id) && results ? results.mc.survival : monteCarlo(ctx, { runs: PREVIEW_RUNS, shocks: others }).survival
    const withIt = monteCarlo(ctx, { runs: PREVIEW_RUNS, shocks: [...others, later.id] }).survival
    return { without, withIt }
  }, [later, venture, results])

  if (!engineV2On()) {
    return (
      <div className="rounded-[14px] border border-dashed border-rule-2 p-4 text-[12.5px] text-ink-2">
        <p>Your own disasters run on the new engine, which is switched off in this browser.</p>
        <Button size="sm" variant="white" className="mt-3" onClick={() => { localStorage.setItem('vy.engine', 'v2'); window.location.reload() }}>Switch on the new engine</Button>
      </div>
    )
  }

  async function readIt() {
    if (text.trim().length < 3) return
    setReading(true)
    const fixedCosts = fixedCostsOf(venture)
    let draft = null, why = {}, src = ''
    try {
      const price = venture.assumptions.find((a) => a.key === 'price')?.likely
      const r = await api('/model/disaster', { method: 'POST', body: { text, context: { kind: venture.kind, city: venture.city, fixedCosts, price } } })
      if (r.data?.mode === 'ai') { draft = r.data.draft; why = r.data.reasons ?? {}; src = `Drafted by ${r.data.provider} · ${r.data.model}. Check every number.` }
    } catch { /* server down: the keyword reader below */ }
    if (!draft) {
      const p = parseDisaster(text, { fixedCosts })
      draft = p.draft; why = p.reasons
      src = p.matched.length
        ? `Read by keywords (no AI key): matched ${p.matched.map((m) => m.id).join(', ')}. These are starting points; check every number.`
        : 'No words I recognise. Set the numbers yourself.'
    }
    const nid = newId()
    setId(nid)
    setForm(toForm(normalizeCustom({ ...draft, id: nid, text })))
    setReasons(why); setSource(src); setReading(false)
  }

  function save() {
    update((x) => {
      const list = (x.customShocks ?? []).filter((c) => c.id !== spec.id)
      return { customShocks: [...list, spec], shocks: x.shocks.includes(spec.id) ? x.shocks : [...x.shocks, spec.id] }
    })
    setForm(null); setText(''); setReasons({}); setSource(''); setId(null); onDone?.()
  }
  const cancel = () => { setForm(null); setReasons({}); setSource(''); setId(null); onDone?.() }
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))

  if (!form) {
    return (
      <div className="grid gap-2">
        <label htmlFor="disaster" className="text-[13px] font-medium">Describe your own disaster</label>
        <textarea id="disaster" value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={500}
          placeholder="e.g. A truckers' strike stops deliveries for 2 months from month 4"
          className="w-full resize-none rounded-[14px] bg-sheet p-3 text-[13px] shadow-[inset_0_0_0_1px_var(--color-rule-2)] outline-none placeholder:text-ink-3 focus:shadow-[inset_0_0_0_1.5px_var(--color-ink)]" />
        <Button size="sm" onClick={readIt} disabled={reading || text.trim().length < 3}>
          {reading ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} {reading ? 'Reading' : 'Turn it into numbers'}
        </Button>
        <p className="text-[11.5px] text-ink-3">You see and can change every number before it runs. The AI only fills in the fields; the engine does the maths.</p>
      </div>
    )
  }

  const delta = preview ? preview.withIt - preview.without : 0
  return (
    <div className="grid gap-3">
      <p className="text-[11.5px] text-ink-3">{source}</p>
      <label className="grid gap-1 text-[12px] text-ink-2">Name
        <Input value={form.label} onChange={set('label')} maxLength={80} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-[12px] text-ink-2">From month
          <Input type="number" min={1} max={36} value={form.from} onChange={set('from')} />
        </label>
        <label className="grid gap-1 text-[12px] text-ink-2">To month
          <Input type="number" min={1} max={36} value={form.open ? '' : form.to} onChange={set('to')} disabled={form.open} placeholder="end" />
        </label>
      </div>
      <label className="flex items-center gap-2 text-[12px] text-ink-2"><input type="checkbox" checked={form.open} onChange={set('open')} className="accent-[var(--color-ink)]" /> Lasts to the end (month 36)</label>

      <ul className="grid gap-2.5">
        {CUSTOM_FIELDS.map((f) => {
          const changed = spec[f.key] !== f.neutral
          if (!changed && !showAll && spec.tone !== 'none') return null // nothing set yet: show every field
          return (
            <li key={f.key}>
              <label className="grid grid-cols-[minmax(0,1fr)_96px] items-center gap-2 text-[12.5px]">
                <span className={changed ? 'font-medium' : 'text-ink-2'}>{f.label}<span className="block text-[11px] font-normal text-ink-3">{UNIT[f.kind]} {HINT[f.kind]}</span></span>
                <Input type="number" step="any" value={form[f.key]} onChange={set(f.key)} className="h-8 px-3 text-right" aria-label={`${f.label} (${UNIT[f.kind]})`} />
              </label>
              {reasons[f.key] && <p className="mt-0.5 text-[11px] text-ink-3">Why: {reasons[f.key]}</p>}
            </li>
          )
        })}
      </ul>
      {spec.tone !== 'none' && (
        <button onClick={() => setShowAll((x) => !x)} className="justify-self-start text-[12px] text-ink-3 underline underline-offset-4 hover:text-ink">
          {showAll ? 'Show only the fields in use' : `Show all ${CUSTOM_FIELDS.length} fields`}
        </button>
      )}

      <div className="rounded-[14px] bg-wash p-3 text-[12.5px]">
        <p className="text-ink-2">{describeCustom(spec)}</p>
        {preview && (
          <p className="mt-2">
            Survives 3 years: <span className="num">{pct(preview.without)}</span> without it, <span className="num font-medium">{pct(preview.withIt)}</span> with it
            {' '}<span className={cx('num', delta < -0.005 ? 'text-down' : delta > 0.005 ? 'text-up' : 'text-ink-3')}>({delta >= 0 ? '+' : '−'}{Math.round(Math.abs(delta) * 100)} points)</span>
          </p>
        )}
        <p className="mt-1 text-[11px] text-ink-3">{PREVIEW_RUNS.toLocaleString('en-IN')} simulated futures, the same ones both ways and as the headline, with your other shocks as they are.</p>
      </div>

      <div className="flex gap-2">
        <Button size="sm" onClick={save}>{editing ? 'Save changes' : 'Add to stress lab'}</Button>
        <Button size="sm" variant="white" onClick={cancel}>Cancel</Button>
      </div>
    </div>
  )
}
