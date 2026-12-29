import { createElement as h, useEffect, useRef, useState } from 'react'
import {
  Button, CommandText, DisclosureRow, IconChevronDownOutlineRegular, IconSearchOutlineRegular,
  Input, Menu, Modal, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { STATUS_CHANNEL, type Dashboard, type Operation, type StatusClient, type ToolRow } from '../status.ts'

interface Props {
  catalog?: boolean
  openSettings?: () => void
  connection?: StatusClient
  t(key: string): string
  disabled: boolean
  dirty: boolean
  enabled: string
}

type Translate = Props['t']
function note(text: string, warn = false) {
  return h('div', { className: warn ? 'lazyTools-warning' : 'lazyTools-hint' }, text)
}

function Branch({ title, count, expanded, children }: {
  title: string; count: number; expanded?: boolean; children: unknown
}) {
  const [open, setOpen] = useState(!!expanded)
  return h(DisclosureRow, {
    title, open, rowClassName: 'lazyTools-disclosure', expandable: true, expandOnRowClick: true, onToggle: () => setOpen(!open),
    icon: h(IconChevronDownOutlineRegular, { size: 14 }), previewChevron: false,
    headerAccessory: h(Tag, { tone: 'quiet' }, count),
  }, children)
}

function SourceMenu({ source, onChange, t }: { source: string; onChange(value: string): void; t: Translate }) {
  const [open, setOpen] = useState(false)
  return h(Menu, {
    open, portal: true, minWidthFromAnchor: true, autoFocus: true, align: 'end',
    selectedId: source,
    items: ['allSources', 'ai', 'manual', 'builtin', 'local'].map(id => ({ id, label: t(id) })),
    onClose: () => setOpen(false),
    onSelect: (id: string) => { setOpen(false); onChange(id) },
    anchor: h(Button, {
      className: 'lazyTools-source', variant: 'outline', size: 'md', 'aria-haspopup': 'menu', 'aria-expanded': open,
      onClick: () => setOpen(!open),
    }, t(source), h(IconChevronDownOutlineRegular, { size: 14 })),
  })
}

function ToolTree({ tools, t, expanded }: { tools: ToolRow[]; t: Translate; expanded?: boolean }) {
  const [filter, setFilter] = useState('')
  const [source, setSource] = useState('allSources')
  const needle = filter.trim().toLowerCase()
  const groups = new Map<string, Map<string, ToolRow[]>>()
  let matches = 0
  for (const row of tools) {
    const [group, topic] = row.route.split('/')
    if (source !== 'allSources' && row.source !== source) continue
    if (needle && ![row.name, row.description, row.route, t(group)].some(value => value.toLowerCase().includes(needle))) continue
    matches++
    const topics = groups.get(group) ?? new Map<string, ToolRow[]>()
    const entries = topics.get(topic) ?? []
    entries.push(row)
    topics.set(topic, entries)
    groups.set(group, topics)
  }
  const branch = (key: string, title: string, count: number, content: unknown[]) =>
    h(Branch, { key: key + (needle ? '-filtered' : ''), title, count, expanded: !!needle },
      h('div', { className: 'lazyTools-nest' }, ...content))
  function item(row: ToolRow, index: number) {
    return h('div', { className: 'lazyTools-item', key: row.name + index },
      h('div', { className: 'lazyTools-row' },
        h('div', { className: 'lazyTools-command' }, h(CommandText, { text: row.name, label: row.name })),
        h(Tag, { tone: row.source === 'ai' ? 'info' : 'neutral' }, t(row.source)),
        h(Tag, { tone: 'quiet' }, t(row.load))),
      note(row.description),
      row.phase && row.phase !== 'done' && note(t(row.phase), row.phase === 'failed'))
  }
  return h(Branch, { title: t('toolTree') + ' · ' + t('entries'), count: matches, expanded },
    h('div', { className: 'lazyTools-row lazyTools-filters' },
      h(Input, { type: 'search', icon: h(IconSearchOutlineRegular, { size: 16 }),
        className: 'lazyTools-search', placeholder: t('filter'), 'aria-label': t('filter'), value: filter,
        onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter') e.preventDefault() },
        onChange: (e: { target: HTMLInputElement }) => setFilter(e.target.value) }),
      h(SourceMenu, { source, t, onChange: setSource })),
    h('div', { className: 'lazyTools-tools' }, !groups.size && note(t('none')),
      ...[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([group, topics]) =>
        branch(group, t(group) + ' · ' + group, [...topics.values()].flat().length,
          [...topics].sort(([a], [b]) => a.localeCompare(b)).map(([topic, rows]) =>
            branch(topic, topic, rows.length, rows.sort((a, b) => a.name.localeCompare(b.name)).map(item)))))))
}

function history({ batches }: Dashboard, t: Translate) {
  function outcome(task: Dashboard['batches'][number]) {
    if (task.duration === undefined) return h(Tag, { tone: 'info' }, t('running'))
    const label = task.succeeded === 0 ? 'failed' : task.succeeded < task.size ? 'partial' : 'done'
    const tone = label === 'failed' ? 'danger' : (task.error || label === 'partial') ? 'warning' : 'success'
    return h(Tag, { tone }, t(label) + ' ' + task.succeeded + '/' + task.size)
  }
  return h(Branch, { title: t('batches'), count: batches.length },
    note(t(batches.length ? 'recent' : 'emptyLog')),
    h('div', { className: 'lazyTools-tools' }, ...batches.map((task, i) =>
      h('div', { key: i, className: 'lazyTools-item' },
        h('div', { className: 'lazyTools-row' },
          h('b', null, t(task.reason)), h('span', { className: 'lazyTools-fill' }, task.model),
          outcome(task)),
        note(new Date(task.started).toLocaleString() + (task.duration === undefined ? '' : ' · ' + task.duration + ' ms')),
        task.error && note(t(task.error), true)))))
}

export function ClassificationPanel({ t, connection, disabled, dirty, enabled, catalog, openSettings }: Props) {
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
  const button = (label: string, onClick: () => void, locked = false, variant: 'ghost' | 'outline' | 'primary' = 'outline') =>
    h(Button, { variant, size: 'sm', disabled: locked || sending, onClick }, t(label))
  const refresh = button('refresh', () => { setConfirm(null); dispatch.current?.('refresh') }, disabled, 'ghost')
  const head = h('div', { className: 'lazyTools-row' }, h('span', { className: 'lazyTools-label' }, t('overview')), refresh,
    openSettings && h(Button, { size: 'sm', variant: 'outline', onClick: openSettings }, t('settings')))
  const frame = (...children: unknown[]) =>
    h('section', { className: 'lazyTools-panel', 'aria-label': t('overview') }, head, ...children)
  if (!data) return frame(note(error || !connection ? t('noData') : '…'))
  const { progress: p, busy, revision } = data
  const count = p.done + p.failed + p.pending + p.running
  const locked = disabled || busy || !data.enabled || !!error
  const stat = (key: string, value: number) => h('div', { className: 'lazyTools-stat' }, h('strong', null, value), t(key))
  const ask = (op: Operation) => setConfirm({ op, revision })
  const ratio = count ? Math.round(100 * p.done / count) : 0
  const cancel = () => setConfirm(null)
  const stale = confirm && confirm.revision !== revision
  return frame(error && note(t(error), true), dirty && note(t('draft')),
    h('div', { className: 'lazyTools-stats' }, stat('tools', new Set(data.tools.map(row => row.name)).size), stat('done', p.done),
      stat('pending', p.pending), stat('running', p.running), stat('failed', p.failed)),
    count > 0 && h('div', { role: 'status' },
      h('div', { className: 'lazyTools-row' }, h('span', { className: 'lazyTools-fill' }, t('progress')), p.done + ' / ' + count + ' · ' + ratio + '%'),
      h('div', { className: 'lazyTools-track', role: 'progressbar', 'aria-label': t('progress'), 'aria-valuemin': 0,
        'aria-valuemax': count, 'aria-valuenow': p.done }, h('div', { style: { width: ratio + '%' } }))),
    note(t(!data.enabled ? 'off' : !data.live ? 'inactive' : !data.models.length ? 'noScope' : 'liveNote')),
    data.unsaved > 0 && note(t('unsaved') + ' · ' + data.unsaved, true),
    p.capacity > 0 && note(t('capacity') + ' · ' + p.capacity),
    h('div', { className: 'lazyTools-row' },
      button('reclassify', () => ask('reclassify'), locked || !count, p.failed ? 'outline' : 'primary'),
      button('retry', () => ask('retry'), locked || !p.failed, p.failed ? 'primary' : 'outline')),
    confirm && !disabled && h(Modal, {
      open: true, onClose: cancel, title: t(confirm.op), closeLabel: t('close'),
      description: t(stale ? 'stale' : 'cost'),
      footer: h('div', { className: 'lazyTools-row' },
        button('cancel', cancel),
        !stale && button('confirm', () => { dispatch.current?.(confirm.op, confirm.revision); cancel() }, locked, 'primary')),
    }, !stale && h('div', { className: 'lazyTools-targets' },
      h(Tag, { tone: 'info' }, t('definitions') + ' · ' + (confirm.op === 'retry' ? p.failed : count)),
      ...(confirm.op === 'retry' ? data.retryModels : data.models).map(model => h('div', { key: model }, model)))),
    h(ToolTree, { tools: data.tools, t, expanded: catalog }), history(data, t))
}
