import { nativeLabelPdfWorker } from './label-pdf-worker-url'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { Alert, App, Button, Checkbox, ConfigProvider, Input, Space, Tag } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { createLabelHttpClient, LabelHttpError, LabelPrintFeature, newRequestId, type DraftItem, type LabelPrintActivity, type LabelSelection } from '../src'
import '../src/print/label-print.css'
import './app.css'
import { PlatformWorkbench } from './platform-workbench'
import { PartsWorkbench } from './parts-workbench'

type Client = ReturnType<typeof createLabelHttpClient>
const draftId = 'DRAFT-01'
const params = new URLSearchParams(location.search)
const scope = { orderId: params.get('orderId') || undefined, unitId: params.get('unitId') || undefined,
  q: params.get('q') || undefined }

function DraftWorkbench({ client }: { client: Client }) {
  const [items, setItems] = useState<DraftItem[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<LabelSelection>(null)
  const inFlight = useRef(false)
  const api = useMemo(() => ({
    list: async ({ q = '' }: { q?: string }) => {
      const { items } = await client.listDraft(draftId)
      const keyword = q.toLowerCase()
      return { items: items.flatMap(item => item.code && [item.code, item.model, item.part].some(value =>
        value.toLowerCase().includes(keyword)) ? [{ ...item, code: item.code }] : []) }
    },
    confirm: (body: Parameters<Client['confirm']>[0]) => body.kind === 'device'
      ? Promise.reject(new Error('草稿区不支持登记整机标签。')) : client.confirmDraft(draftId, body),
  }), [client])

  useEffect(() => {
    let current = true
    void client.listDraft(draftId).then(({ items }) => { if (current) setItems(items) })
      .catch(failure => { if (current) setError(failure.message) })
    return () => { current = false }
  }, [client, revision])

  async function allocate() {
    if (!selected.length || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const body = request.current ??= { requestId: newRequestId(), ids: selected }
      await client.allocateDraft(draftId, body)
      setSelected([])
      request.current = null
      setRevision(value => value + 1)
    } catch (failure) {
      if (failure instanceof LabelHttpError && failure.status === 409) request.current = null
      setError(failure instanceof Error ? failure.message : '无法分配单件码。')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const candidates = items.filter(item => !item.code)
  return <>
    <section className="demo-section" aria-label="草稿码分配">
      <h1>草稿码分配</h1>
      {candidates.length ? <Space orientation="vertical">
        {candidates.map(item => <Checkbox key={item.id} checked={selected.includes(item.id)} disabled={!!request.current || busy}
          onChange={event => setSelected(current => event.target.checked
            ? [...current, item.id] : current.filter(id => id !== item.id))}>{item.part}</Checkbox>)}
        <Button type="primary" loading={busy} disabled={!selected.length}
          onClick={() => void allocate()}>{request.current ? '重试分配' : '分配单件码'}</Button>
      </Space> : <p>没有待分配的草稿项目。</p>}
      {error && <Alert type="error" showIcon title={error} />}
    </section>
    <LabelPrintFeature nativePdfWorker={nativeLabelPdfWorker} api={api} title="草稿标签打印" refreshKey={revision} />
  </>
}

function PrintTimeline({ client, revision }: { client: Client; revision: number }) {
  const [entries, setEntries] = useState<LabelPrintActivity[]>()
  const [failed, setFailed] = useState(false)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let current = true
    void client.listPrintActivity().then(({ items }) => {
      if (current) { setEntries(items); setFailed(false) }
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [client, revision, refresh])
  return <section className="demo-section" aria-label="打印活动">
    <h2>打印活动 <Tag color="blue">实验</Tag></h2>
    <p>只表示标签已提交并登记，不代表实际出纸。</p>
    {failed ? <Alert type="warning" showIcon title="暂时无法读取打印活动。"
      action={<Button onClick={() => setRefresh(value => value + 1)}>重试</Button>} /> :
      !entries ? <p>正在读取打印活动…</p> : !entries.length ? <p>暂无打印登记。</p> :
        <ol>{entries.map(({ occurredAt, count }, index) =>
          <li key={occurredAt + ':' + index}>
            标签已提交并登记 · {count} 件 · <time dateTime={occurredAt}>{new Date(occurredAt).toLocaleString('zh-CN')}</time>
          </li>)}</ol>}
  </section>
}

function Demo() {
  const [tokenRequired, setTokenRequired] = useState<boolean>()
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [activityExperiment, setActivityExperiment] = useState(false)
  const [activityRevision, setActivityRevision] = useState(0)
  const client = useMemo(() => {
    const api = createLabelHttpClient({
      headers: () => token ? { Authorization: 'Bearer ' + token } : new Headers(),
    })
    if (!activityExperiment) return api
    async function refreshAfter<T>(operation: Promise<T>) {
      const result = await operation
      setActivityRevision(value => value + 1)
      return result
    }
    return {
      ...api,
      confirm: (body: Parameters<Client['confirm']>[0]) => refreshAfter(api.confirm(body)),
      confirmDraft: (id: string, body: Parameters<Client['confirmDraft']>[1]) => refreshAfter(api.confirmDraft(id, body)),
    }
  }, [token, activityExperiment])
  const draft = params.get('draftId') === draftId

  useEffect(() => {
    void fetch('./app-config.json').then(response => {
      if (!response.ok) throw new Error('无法读取工作台配置。')
      return response.json()
    }).then(config => {
      setTokenRequired(config.tokenRequired)
      setActivityExperiment(config.activityExperiment === true && config.tokenRequired === false)
    }).catch(() => setError('无法读取工作台配置。'))
  }, [])

  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setToken(String(new FormData(event.currentTarget).get('token')).trim())
  }

  return <main>
    <nav className="demo-nav" aria-label="演示入口">
      <a aria-current={!draft ? 'page' : undefined} href="/">已分配单件</a>
      <a aria-current={draft ? 'page' : undefined} href="/?draftId=DRAFT-01">草稿打印</a>
    </nav>
    {error && <div className="demo-section"><Alert type="error" showIcon title={error} /></div>}
    {tokenRequired && !token && <form className="demo-section" onSubmit={login}>
      <h1>连接标签服务</h1>
      <label htmlFor="access-token">访问令牌</label>
      <Input.Password id="access-token" name="token" required autoComplete="off" />
      <Button type="primary" htmlType="submit">进入工作台</Button>
    </form>}
    {activityExperiment && <PrintTimeline client={client} revision={activityRevision} />}
    {tokenRequired !== undefined && (!tokenRequired || token) && (draft ? <DraftWorkbench client={client} />
      : <LabelPrintFeature nativePdfWorker={nativeLabelPdfWorker} api={client}
        scope={scope} />)}
  </main>
}
function Workbench() {
  const source = params.get('source')
  if (source === 'parts' || (!source && new URL('../', location.href).pathname === '/parts/')) {
    const intakeId = params.get('intakeId') || undefined
    const partsScope = { ...scope, intakeId, unitId: intakeId && scope.unitId === '__parts_whole_device__' ? undefined : scope.unitId }
    if (params.has('intakeId') && (!intakeId || !/^RX-\d+$/.test(intakeId) || partsScope.unitId || scope.orderId || scope.q ||
      ['intakeId', 'unitId'].some(key => params.getAll(key).length > 1))) {
      return <main className="demo-section"><Alert type="error" showIcon title="整机打印需要一个有效来件号，不能和其他打印范围合用。" /></main>
    }
    return <PartsWorkbench scope={partsScope} />
  }
  if (source === 'platform') return <PlatformWorkbench scope={scope} />
  if (source) return <main className="demo-section"><Alert type="error" showIcon title="此工作台未配置该来源系统。" /></main>
  return <Demo />
}

createRoot(document.getElementById('root')!).render(<ConfigProvider locale={zhCN}><App><Workbench /></App></ConfigProvider>)
