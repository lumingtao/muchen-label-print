import { nativeLabelPdfWorker } from './label-pdf-worker-url'
import { useEffect, useMemo, useState } from 'react'
import { Alert, Button, Spin } from 'antd'
import { createLabelHttpClient, LabelPrintFeature, type LabelScope } from '../src'

type Account = { id?: number; username: string; must_change_password?: boolean }
type Session = { user?: Account }

const embedded = window.parent !== window
const parts = new URL('../', window.location.href)
const endpoint = (path: string) => new URL('api/' + path, parts).href
const pendingPrefix = `muchen-label-pending:${parts.pathname}:`
function hasPendingForAnotherAccount(actor: string) {
  try {
    return Object.keys(sessionStorage).some(key => key.startsWith(pendingPrefix) && key !== pendingPrefix + actor)
  } catch { return false }
}

const accountId = (account: Account) => String(account.id ?? account.username)

async function readSession(response: Response): Promise<Account | undefined> {
  if (response.status === 401) return undefined
  if (!response.ok) throw new Error('暂时无法读取拆件登录状态。')
  return ((await response.json()) as Session).user
}

async function partsSession() {
  async function readOrRefresh() {
    const current = await readSession(await fetch(endpoint('session'), { cache: 'no-store' }))
    if (current) return current
    const refreshed = await fetch(endpoint('refresh'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    return readSession(refreshed)
  }
  return navigator.locks ? navigator.locks.request('muchen-parts-session', readOrRefresh) : readOrRefresh()
}

export function PartsWorkbench({ scope }: { scope: LabelScope }) {
  const [account, setAccount] = useState<Account>()
  const [loading, setLoading] = useState(true)
  const [sessionError, setSessionError] = useState('')
  const [loginRequired, setLoginRequired] = useState(false)
  const [accountChanged, setAccountChanged] = useState(false)
  const [query, setQuery] = useState(scope.q)
  const [sessionVersion, setSessionVersion] = useState(0)
  const actor = account && accountId(account)

  useEffect(() => {
    if (embedded && scope.intakeId) window.parent.postMessage({
      type: 'muchen-label-print:intake-ready', intakeId: scope.intakeId, labelVersion: 3,
    }, window.location.origin)
  }, [scope.intakeId])

  useEffect(() => {
    let current = true
    setLoading(true)
    setSessionError('')
    void partsSession().then(user => {
      if (!current) return
      setAccount(user)
      setLoginRequired(!user || !!user.must_change_password)
    }).catch(error => {
      if (current) setSessionError(error instanceof Error ? error.message : '暂时无法读取拆件登录状态。')
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [sessionVersion])

  const api = useMemo(() => createLabelHttpClient({
    base: endpoint('label-print'),
    headers: () => actor ? { 'X-Parts-Print-Actor': actor } : new Headers(),
    fetcher: async (input, init) => {
      let response = await fetch(input, init)
      if (response.status === 401) {
        const renewed = await partsSession()
        if (!renewed || renewed.must_change_password) {
          setLoginRequired(true)
          return response
        }
        if (accountId(renewed) !== actor) {
          setAccountChanged(true)
          return response
        }
        response = await fetch(input, init)
      }

      if (response.ok) {
        setLoginRequired(false)
        setAccountChanged(false)
      } else if (response.status === 401) setLoginRequired(true)
      else if (response.status === 403 || response.status === 409) {
        const failure = await response.clone().json().catch(() => null)
        if (failure?.error?.code === 'PASSWORD_CHANGE_REQUIRED') setLoginRequired(true)
        if (failure?.error?.code === 'PRINT_ACTOR_CHANGED') setAccountChanged(true)
      }
      return response
    },
  }), [actor])

  function updateSearch(value: string) {
    setQuery(value)
    if (embedded) window.parent.postMessage({ type: 'muchen-label-print:search', query: value }, window.location.origin)
  }

  const login = new URL(parts)
  login.searchParams.set('label-print-login', '1')
  for (const [key, value] of Object.entries({ ...scope, q: query })) if (value) login.searchParams.set(key, value)
  const previousAccountPending = !!actor && hasPendingForAnotherAccount(actor)

  return <main>
    {(accountChanged || previousAccountPending) && <div className="demo-section"><Alert type="warning" showIcon
      title="员工账号已切换" description="请在拆件系统退出当前账号并重新登录原员工账号，然后回到此窗口。"
      action={<div>
        <Button href={parts.href} target="_blank" rel="noopener noreferrer">打开拆件系统</Button>
        {previousAccountPending && <Button onClick={() => setSessionVersion(value => value + 1)}>重新连接</Button>}
      </div>} /></div>}
    {loginRequired && !accountChanged && !previousAccountPending && <div className="demo-section"><Alert type="warning" showIcon title="请登录拆机配件管理"
      description="请使用原员工账号继续，登录后会返回当前标签范围。"
      action={<div>
        <Button href={login.href} target={embedded ? '_blank' : undefined} rel={embedded ? 'noopener noreferrer' : undefined}>前往拆件登录</Button>
        {embedded && <Button onClick={() => setSessionVersion(value => value + 1)}>重新连接</Button>}
      </div>} /></div>}
    {sessionError && <div className="demo-section"><Alert type="error" showIcon title={sessionError}
      action={<Button onClick={() => setSessionVersion(value => value + 1)}>重试连接</Button>} /></div>}
    {loading && <Spin aria-label="正在确认员工会话" />}
    {actor && !account?.must_change_password && !previousAccountPending && <LabelPrintFeature nativePdfWorker={nativeLabelPdfWorker} key={actor} api={api} scope={scope}
      title={scope.intakeId ? '整机标签打印' : undefined}
      onSearchChange={updateSearch} pendingStorageKey={pendingPrefix + actor} />}
  </main>
}
