import { createElement as h, useEffect, useRef, useState } from 'react'
import { STATUS_CHANNEL, type Dashboard, type Operation, type StatusClient, type ToolRow } from '../status.ts'

interface Props {
  connection?: StatusClient
  t(key: string): string
  disabled: boolean
  dirty: boolean
  enabled: string
}

const css = `
.lt-dashboard{--line:var(--dsw-alias-border-l2, #8884);--muted:var(--dsw-alias-label-secondary,currentColor);--tint:color-mix(in srgb,currentColor 5%,transparent);--accent:var(--dsw-alias-brand-primary,#4276dd);font-size:13px;line-height:1.55;padding:16px;border:1px solid var(--line);border-radius:12px;min-width:0;margin:12px 0;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.lt-dashboard .lt-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.lt-dashboard .lt-fill{flex:1;min-width:0}
.lt-dashboard button,.lt-dashboard input,.lt-dashboard select{cursor:pointer;font:inherit;font-size:12px;line-height:1.5;color:inherit;background:transparent;border:1px solid var(--line);border-radius:7px;padding:6px 10px;min-height:32px}
.lt-dashboard input{flex:1 1 140px;min-width:0;cursor:text}
.lt-dashboard button:disabled{opacity:.45;cursor:default}
.lt-dashboard button:not(:disabled):hover,.lt-dashboard summary:hover{background:var(--tint)}
.lt-dashboard button.lt-primary{color:white;background:#365ebd;border-color:transparent}
.lt-dashboard button.lt-primary:not(:disabled):hover{background:#274ea8}
.lt-dashboard .lt-note{font-size:12px;color:var(--muted);margin:6px 0}
.lt-dashboard .lt-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(75px,1fr));margin:14px 0;gap:6px}
.lt-dashboard .lt-stat{background:var(--tint);padding:8px 10px;border-radius:8px;font-size:12px;color:var(--muted)}
.lt-dashboard strong{display:block;font-size:19px;font-variant-numeric:tabular-nums;line-height:1.4;color:var(--dsw-alias-label-primary)}
.lt-dashboard .lt-track{height:6px;background:var(--tint);border-radius:6px;margin:6px 0 9px;overflow:hidden}
.lt-dashboard .lt-track div{height:100%;background:var(--accent);border-radius:6px}
.lt-dashboard .lt-tools{max-height:370px;overflow:auto;margin-top:10px}
.lt-dashboard summary{cursor:pointer;padding:8px 3px;list-style-position:inside;border-radius:6px}
.lt-dashboard .lt-section{border-top:1px solid var(--line);margin-top:14px;padding-top:4px}
.lt-dashboard .lt-item{padding:8px 2px;border-bottom:1px solid var(--line)}
.lt-dashboard .lt-nest{border-left:1px solid var(--line);margin-left:8px;padding-left:12px}
.lt-dashboard .lt-count{float:right;color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}
.lt-dashboard .lt-tag{border-radius:5px;background:var(--tint);padding:2px 6px;font-size:11px;white-space:nowrap}
.lt-dashboard .lt-ai{color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,transparent)}
.lt-dashboard .lt-warn{color:var(--dsw-alias-label-primary);border-left:3px solid #da9232;padding-left:8px}
.lt-dashboard .lt-confirm{padding:10px;border-radius:8px;background:var(--tint);margin:8px 0}
`

type Translate = Props['t']
function note(text: string, warn = false) {
  return h('div', { className: warn ? 'lt-note lt-warn' : 'lt-note' }, text)
}

function ToolTree({ tools, t }: { tools: ToolRow[]; t: Translate }) {
  const [filter, setFilter] = useState('')
  const [source, setSource] = useState('')
  const needle = filter.trim().toLowerCase()
  const groups = new Map<string, Map<string, ToolRow[]>>()
  for (const row of tools) {
    const [group, topic] = row.route.split('/')
    if (source && row.source !== source) continue
    if (needle && ![row.name, row.description, row.route, t(group)].some(value => value.toLowerCase().includes(needle))) continue
    const topics = groups.get(group) ?? new Map<string, ToolRow[]>()
    const entries = topics.get(topic) ?? []
    entries.push(row)
    topics.set(topic, entries)
    groups.set(group, topics)
  }
  const branch = (key: string, title: string, count: number, content: unknown[]) =>
    h('details', { key: key + (needle ? '-filtered' : ''), open: needle ? true : undefined },
      h('summary', null, h('span', { className: 'lt-count' }, count), title),
      h('div', { className: 'lt-nest' }, ...content))
  function item(row: ToolRow, index: number) {
    return h('div', { className: 'lt-item', key: row.name + index },
      h('div', { className: 'lt-row' },
        h('code', { className: 'lt-fill' }, row.name),
        h('span', { className: 'lt-tag' + (row.source === 'ai' ? ' lt-ai' : '') }, t(row.source)),
        h('span', { className: 'lt-tag' }, t(row.load))),
      note(row.description),
      row.phase && row.phase !== 'done' && note(t(row.phase), row.phase === 'failed'))
  }
  const options = ['', 'ai', 'manual', 'builtin', 'local']
  return h('details', { className: 'lt-section' },
    h('summary', null, h('b', null, t('toolTree')), h('span', { className: 'lt-count' }, tools.length)),
    h('div', { className: 'lt-row' },
      h('input', { type: 'search', placeholder: t('filter'), 'aria-label': t('filter'), value: filter,
        onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter') e.preventDefault() },
        onChange: (e: { target: HTMLInputElement }) => setFilter(e.target.value) }),
      h('select', { 'aria-label': t('allSources'), value: source, onChange: (e: { target: HTMLSelectElement }) => setSource(e.target.value) },
        ...options.map(value => h('option', { key: value, value }, t(value || 'allSources'))))),
    h('div', { className: 'lt-tools' }, !groups.size && note(t('none')),
      ...[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([group, topics]) =>
        branch(group, t(group) + ' · ' + group, [...topics.values()].flat().length,
          [...topics].sort(([a], [b]) => a.localeCompare(b)).map(([topic, rows]) =>
            branch(topic, topic, rows.length, rows.sort((a, b) => a.name.localeCompare(b.name)).map(item)))))))
}

function history({ batches }: Dashboard, t: Translate) {
  function outcome(task: Dashboard['batches'][number]) {
    if (task.duration === undefined) return t('running')
    const label = task.succeeded === 0 ? 'failed' : task.succeeded < task.size ? 'partial' : 'done'
    return t(label) + ' ' + task.succeeded + '/' + task.size
  }
  return h('details', { className: 'lt-section' },
    h('summary', null, h('b', null, t('batches')), h('span', { className: 'lt-count' }, batches.length)),
    note(t(batches.length ? 'recent' : 'emptyLog')),
    h('div', { className: 'lt-tools' }, ...batches.map((task, i) =>
      h('div', { key: i, className: 'lt-item' },
        h('div', { className: 'lt-row' },
          h('b', null, t(task.reason)), h('span', { className: 'lt-fill' }, task.model),
          h('span', { className: 'lt-tag' }, outcome(task))),
        note(new Date(task.started).toLocaleString() + (task.duration === undefined ? '' : ' · ' + task.duration + ' ms')),
        task.error && note(t(task.error), true)))))
}

export function ClassificationPanel({ t, connection, disabled, dirty, enabled }: Props) {
  const [data, setData] = useState<Dashboard | null>(null)
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [confirm, setConfirm] = useState<{ op: Operation; revision: string } | null>(null)
  const dispatch = useRef<((action: string, revision?: string) => void) | undefined>(undefined)
  useEffect(() => {
    setConfirm(null)
    setSending(false)
    if (!connection) {
      setData(null)
      return
    }
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let reading = false
    let next: { action: string; revision?: string } | undefined
    async function request(action = 'snapshot', revision?: string) {
      if (disposed) return
      if (reading) {
        // A background poll must not swallow a confirmed operation.
        if (!next || next.action === 'snapshot') next = { action, revision }
        if (action !== 'snapshot') setSending(true)
        return
      }
      clearTimeout(timer)
      reading = true
      if (action !== 'snapshot') setSending(true)
      let wait = 15000
      try {
        const response = await connection!.rpc.call(STATUS_CHANNEL, action, revision ? { revision } : {})
        if (disposed) return
        if (response.ok) {
          setData(response.value)
          setError('')
          if (response.value.busy) wait = 1200
        } else {
          setError(response.error === 'stale' ? 'stale' : 'noData')
        }
      } catch {
        if (!disposed) setError('noData')
      } finally {
        reading = false
        if (!disposed) {
          const queued = next
          next = undefined
          if (queued && (queued.action !== 'snapshot' || !document.hidden)) {
            void request(queued.action, queued.revision)
          } else {
            setSending(false)
            if (!document.hidden) timer = setTimeout(() => { void request() }, wait)
          }
        }
      }
    }
    const visible = () => {
      clearTimeout(timer)
      if (!document.hidden) void request()
    }
    dispatch.current = request
    visible()
    document.addEventListener('visibilitychange', visible)
    return () => {
      disposed = true
      dispatch.current = undefined
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [connection, enabled, dirty])
  const button = (label: string, onClick: () => void, locked = false, primary = false) =>
    h('button', { type: 'button', className: primary ? 'lt-primary' : '', disabled: locked || sending, onClick }, t(label))
  const refresh = button('refresh', () => { setConfirm(null); dispatch.current?.('refresh') }, disabled)
  const head = h('div', { className: 'lt-row' }, h('b', { className: 'lt-fill' }, t('overview')), refresh)
  const frame = (...children: unknown[]) => h('section', { className: 'lt-dashboard', 'aria-label': t('overview') }, h('style', null, css), head, ...children)
  if (!data) return frame(note(error || !connection ? t('noData') : '…'))
  const { progress: p, busy, revision } = data
  const count = p.done + p.failed + p.pending + p.running
  const locked = disabled || busy || !data.enabled || !!error
  const stat = (key: string, value: number) => h('div', { className: 'lt-stat' }, h('strong', null, value), t(key))
  const ask = (op: Operation) => setConfirm({ op, revision })
  const ratio = count ? Math.round(100 * p.done / count) : 0
  return frame(error && note(t(error), true), dirty && note(t('draft')),
    h('div', { className: 'lt-stats' }, stat('tools', new Set(data.tools.map(row => row.name)).size), stat('done', p.done),
      stat('pending', p.pending), stat('running', p.running), stat('failed', p.failed)),
    count > 0 && h('div', { role: 'status' },
      h('div', { className: 'lt-row' }, h('span', { className: 'lt-fill' }, t('progress')), p.done + ' / ' + count + ' · ' + ratio + '%'),
      h('div', { className: 'lt-track', role: 'progressbar', 'aria-label': t('progress'), 'aria-valuemin': 0,
        'aria-valuemax': count, 'aria-valuenow': p.done }, h('div', { style: { width: ratio + '%' } }))),
    note(t(!data.enabled ? 'off' : !data.live ? 'inactive' : !data.models.length ? 'noScope' : 'liveNote')),
    data.unsaved > 0 && note(t('unsaved') + ' · ' + data.unsaved, true),
    p.capacity > 0 && note(t('capacity') + ' · ' + p.capacity),
    h('div', { className: 'lt-row' },
      button('reclassify', () => ask('reclassify'), locked || !count),
      button('retry', () => ask('retry'), locked || !p.failed)),
    confirm && !disabled && (confirm.revision !== revision ?
      h('div', { className: 'lt-row' }, note(t('stale'), true), button('cancel', () => setConfirm(null))) :
      h('div', { className: 'lt-confirm' },
        h('b', null, t(confirm.op) + ' · ' + (confirm.op === 'retry' ? p.failed : count)),
        note(t('cost')), note((confirm.op === 'retry' ? data.retryModels : data.models).join(' · ')),
        h('div', { className: 'lt-row' }, button('cancel', () => setConfirm(null)),
          button('confirm', () => { dispatch.current?.(confirm.op, confirm.revision); setConfirm(null) }, locked, true)))),
    h(ToolTree, { tools: data.tools, t }), history(data, t))
}
