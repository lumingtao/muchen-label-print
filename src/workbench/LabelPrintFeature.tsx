import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Alert, Button, Checkbox, Empty, Input, Spin, Tag, theme } from 'antd'
import { LabelPrintPanel, labelPrintAction, useLabelPrint, type LabelFields } from '../print/label-print'
import { LabelHttpError, newRequestId, type LabelConfirmation, type LabelItem, type LabelPrintApi, type LabelScope } from './client'

type Props = {
  api: LabelPrintApi
  scope?: LabelScope
  onClose?: () => void
  bluefyUrl?: string
  title?: string
  refreshKey?: number
  formatPrice?: (price: number) => string
}

const formatDemoPrice = (price: number) => `¥${price.toFixed(2)}`

export function LabelPrintFeature({ api, scope = {}, onClose, bluefyUrl, title = '标签打印', refreshKey,
  formatPrice = formatDemoPrice }: Props) {
  const { token } = theme.useToken()
  const job = useLabelPrint()
  const [loaded, setLoaded] = useState<{ items: LabelItem[]; api: LabelPrintApi }>()
  const items = loaded?.items ?? []
  const [batchSelection, setSelected] = useState<string[] | null>(null)
  const [previewId, setPreviewId] = useState<string>()
  const previewRef = useRef<HTMLElement>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState<string>()
  const [revision, setRevision] = useState(0)
  const [saving, setSaving] = useState(false)
  const [listError, setListError] = useState('')
  const [saveError, setSaveError] = useState('')
  const submitting = useRef(false)
  const { orderId, unitId } = scope
  const q = query ?? scope.q
  const working = saving || job.printing

  const list = useCallback(() => api.list({ orderId, unitId, q }), [api, orderId, unitId, q])
  useEffect(() => {
    if (working) return
    let current = true
    setLoading(true)
    setListError('')
    void list().then(({ items: next }) => {
      if (!current) return
      setLoaded({ items: next, api })
      setSelected(previous => !next.length ? null : previous ? previous.filter(id => next.some(item => item.id === id)) :
        next.filter(item => item.prints === 0).map(item => item.id))
    }).catch(error => {
      if (current) {
        setLoaded(undefined)
        setSelected(null)
        setListError(error instanceof Error ? error.message : '无法读取标签。')
      }
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [api, list, revision, working, refreshKey])

  const checked = batchSelection ?? []
  const chosen = items.filter(item => checked.includes(item.id))
  const fields = (item: LabelItem): LabelFields => ({
    code: item.code, model: item.model, part: item.part, grade: item.grade, price: formatPrice(item.price),
  })
  const labels = chosen.map(fields)
  const preview = items.find(item => item.id === previewId) ?? chosen[0] ?? items[0]
  const locked = loading || working

  function showPreview(item: LabelItem, scroll: boolean) {
    setPreviewId(item.id)
    if (scroll) previewRef.current?.scrollIntoView({ block: 'nearest' })
  }

  async function startPrint(item?: LabelItem) {
    if (!loaded || locked || submitting.current) return
    const targets = item ? [item] : chosen
    if (!job.canPrint(targets.length)) return

    submitting.current = true
    setSaving(true)
    setSaveError('')
    if (item) showPreview(item, false)
    try {
      const sent = new Set(await job.open(targets.map(fields)))
      const recorded = targets.filter(target => sent.has(target.code))
      if (!recorded.length) return

      const body: LabelConfirmation = {
        requestId: newRequestId(),
        ids: recorded.map(target => target.id),
        codes: Object.fromEntries(recorded.map(target => [target.id, target.code])),
      }
      try {
        await loaded.api.confirm(body)
      } catch (failure) {
        if (failure instanceof LabelHttpError && failure.status >= 400 && failure.status < 500) throw failure
        await loaded.api.confirm(body)
      }
      if (!item) setSelected(current => current?.filter(id => !body.ids.includes(id)) ?? null)
    } catch (failure) {
      const detail = failure instanceof Error ? failure.message : '无法获取服务响应。'
      setSaveError('无法更新打印状态。' + detail)
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  return <section className="label-feature" style={{ maxWidth: 960, margin: '0 auto', padding: 16,
    '--batch-border': token.colorBorderSecondary, '--batch-muted': token.colorTextSecondary,
    '--row-preview-border': token.colorPrimaryBorder, '--row-preview-background': token.colorPrimaryBg,
  } as CSSProperties}>
    <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <h1 style={{ margin: '0 0 12px' }}>{title}</h1>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <Button disabled={locked} onClick={() => setRevision(value => value + 1)}>刷新标签</Button>
        {onClose && <Button disabled={locked} onClick={onClose}>返回系统</Button>}
      </div>
    </header>
    <Input.Search key={scope.q} aria-label="搜索物料码、机型或配件" placeholder="搜索物料码、机型或配件" allowClear
      defaultValue={scope.q} disabled={locked} onSearch={value => setQuery(value.trim())}
      style={{ maxWidth: 420, marginBottom: 12 }} />
    {listError && <Alert type="error" showIcon title={listError} style={{ marginBottom: 12 }} />}
    {loading ? <Spin tip="正在读取标签"><div style={{ minHeight: 120 }} /></Spin> : <>
      <LabelPrintPanel job={job} labels={labels} disabled={saving} bluefyUrl={bluefyUrl}
        mobileHeaders={['物料码', '机型及配件', '成色', '售价']}
        previewLabel={preview && fields(preview)} previewRef={previewRef} />
      <section className="batch-label-range" aria-label="打印范围">
        <h2 style={{ fontSize: 18 }}>打印范围 · 已选 {checked.length} 件</h2>
        {items.length ? <>
          <Checkbox disabled={locked} checked={checked.length === items.length}
            indeterminate={checked.length > 0 && checked.length < items.length}
            onChange={event => setSelected(event.target.checked ? items.map(item => item.id) : [])}>
            全选
          </Checkbox>
          <ul className="batch-label-rows">
            {items.map(item => <li className="batch-label-row" key={item.id}>
                <Checkbox aria-label={`选择 ${item.part} ${item.code}`} checked={checked.includes(item.id)}
                  disabled={locked}
                  onChange={event => setSelected(event.target.checked ? [...checked, item.id] : checked.filter(id => id !== item.id))} />
                <button type="button" className="batch-label-row-text label-row-preview"
                  aria-label={`预览 ${item.part} ${item.code}`} aria-pressed={preview?.id === item.id}
                  disabled={locked} onClick={() => showPreview(item, true)}>
                  <strong>{item.part} · {item.model}</strong><code>{item.code}</code>
                </button>
                <div className="label-row-actions">
                  <Tag>{item.prints > 0 ? '已打印' : '未打印'}</Tag>
                  <Button aria-label={`${item.prints ? '补打' : '打印'} ${item.part} ${item.code}`}
                    disabled={locked || !job.canPrint(1)} onClick={() => void startPrint(item)}>
                    {item.prints ? '补打' : '打印'}
                  </Button>
                </div>
              </li>)}
          </ul>
        </> : <Empty description="当前范围没有可打印的标签" />}
      </section>
      {saveError && <Alert type="error" showIcon title={saveError} />}
      <div className="batch-label-footer" style={{ marginTop: 16 }}>
        <Button type="primary" loading={working} disabled={locked || !job.canPrint(labels.length)}
          onClick={() => void startPrint()}>
          {labelPrintAction(job.method, { batch: chosen.length > 1, reprint: chosen.every(item => item.prints > 0) })}
        </Button>
      </div>
    </>}
  </section>
}
