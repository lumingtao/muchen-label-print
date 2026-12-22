import { nativeLabelPdfWorker } from './label-pdf-worker-url'
import { useEffect, useMemo, useState } from 'react'
import { Alert, Button, Spin } from 'antd'
import { createLabelHttpClient, LabelHttpError, LabelPrintFeature, type LabelScope } from '../src'
import { refreshStoredSession, storedAccountId } from './platform-session-refresh'

type Account = { id: number; must_change_password?: boolean }
type Session = { user: Account; access_token: string; refresh_token: string }

const pendingPrefix = 'muchen-label-pending:platform:'
const priceFormat = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2, maximumFractionDigits: 4, useGrouping: false,
})

async function renew(token: string, accountId: number) {
  return refreshStoredSession(token, accountId, async refreshToken => {
    const response = await fetch('/api/v1/auth/refresh', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }), cache: 'no-store',
    })
    if (response.status === 401) {
      if (localStorage.getItem('ump_access_token') === token &&
        localStorage.getItem('ump_refresh_token') === refreshToken) {
        for (const key of ['ump_access_token', 'ump_refresh_token', 'ump_user']) localStorage.removeItem(key)
      }
      throw new LoginRequired()
    }
    if (!response.ok) throw new Error('暂时无法刷新统一平台会话。')
    return (await response.json() as { data: Session }).data
  })
}

class LoginRequired extends LabelHttpError {
  constructor() {
    super(401, 'UNAUTHENTICATED', '请登录统一平台后继续。')
  }
}

function hasPendingForAnotherAccount(key: string) {
  try {
    return Object.keys(sessionStorage).some(item => item.startsWith(pendingPrefix) && item !== key)
  } catch {
    return false
  }
}

async function authenticatedFetch(input: RequestInfo | URL, accountId: number, init?: RequestInit) {
  const token = localStorage.getItem('ump_access_token')
  if (!token || storedAccountId() !== accountId) throw new LoginRequired()
  function send(access: string) {
    const headers = new Headers(init?.headers)
    headers.set('Authorization', 'Bearer ' + access)
    return fetch(input, { ...init, headers, cache: 'no-store' })
  }
  const response = await send(token)
  if (response.status !== 401) return response
  const access = await renew(token, accountId)
  if (!access || storedAccountId() !== accountId) throw new LoginRequired()
  const retried = await send(access)
  if (retried.status === 401) throw new LoginRequired()
  return retried
}

export function PlatformWorkbench({ scope }: { scope: LabelScope }) {
  const [account, setAccount] = useState<Account>()
  const [loading, setLoading] = useState(true)
  const [loginRequired, setLoginRequired] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [query, setQuery] = useState(scope.q)
  const accountId = account?.id

  useEffect(() => {
    let active = true
    const id = storedAccountId()
    setLoading(true)
    setError('')
    setLoginRequired(false)
    async function session() {
      if (id === undefined) throw new LoginRequired()
      const response = await authenticatedFetch('/api/v1/auth/me', id)
      if (!response.ok) throw new Error('暂时无法读取统一平台登录状态。')
      const { data } = await response.json() as { data: Account }
      if (data.id !== id) throw new LoginRequired()
      return data
    }
    void session().then(user => {
      if (!active) return
      setAccount(user)
      setLoginRequired(!!user.must_change_password)
    }).catch(failure => {
      if (!active) return
      setAccount(undefined)
      if (failure instanceof LoginRequired) setLoginRequired(true)
      else setError(failure instanceof Error ? failure.message : '暂时无法读取统一平台登录状态。')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [attempt])

  useEffect(() => {
    if (accountId === undefined) return
    function checkAccount(event: StorageEvent) {
      if (event.storageArea === localStorage && storedAccountId() !== accountId) {
        setLoginRequired(true)
        setAttempt(value => value + 1)
      }
    }
    window.addEventListener('storage', checkAccount)
    return () => window.removeEventListener('storage', checkAccount)
  }, [accountId])

  const api = useMemo(() => createLabelHttpClient({
    headers: () => accountId === undefined ? new Headers() : { 'X-UMP-Print-Actor': String(accountId) },
    fetcher: async (input, init) => {
      try {
        if (accountId === undefined) throw new LoginRequired()
        const response = await authenticatedFetch(input, accountId, init)
        if (response.status === 403 || response.status === 409) {
          const failure = await response.clone().json().catch(() => null)
          if (['PASSWORD_CHANGE_REQUIRED', 'PRINT_ACTOR_CHANGED'].includes(failure?.error?.code)) setLoginRequired(true)
        }
        return response
      } catch (failure) {
        if (failure instanceof LoginRequired) setLoginRequired(true)
        throw failure
      }
    },
  }), [accountId])

  function updateSearch(value: string) {
    setQuery(value)
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'muchen-label-print:search', query: value }, window.location.origin)
    }
  }

  const login = new URL('/label-print-login', location.origin)
  for (const [key, value] of Object.entries({ ...scope, q: query })) if (value) login.searchParams.set(key, value)
  const pendingKey = pendingPrefix + accountId
  const anotherAccountPending = accountId !== undefined && hasPendingForAnotherAccount(pendingKey)

  return <main>
    {anotherAccountPending && <div className="demo-section"><Alert type="warning" showIcon title="有待登记的打印任务"
      description="请在统一平台切回提交打印的账号，再重新连接。"
      action={<><Button href="/" target="_blank" rel="noopener noreferrer">打开统一平台</Button>
        <Button onClick={() => setAttempt(value => value + 1)}>重新连接</Button></>} /></div>}
    {loginRequired && !anotherAccountPending && <div className="demo-section"><Alert type="warning" showIcon title="请登录统一平台"
      action={<Button href={login.href}>前往统一平台登录</Button>} /></div>}
    {error && <div className="demo-section"><Alert type="error" showIcon title={error}
      action={<Button onClick={() => setAttempt(value => value + 1)}>重试连接</Button>} /></div>}
    {loading && <Spin aria-label="正在确认统一平台会话" />}
    {!loading && !loginRequired && accountId !== undefined && !anotherAccountPending &&
      <LabelPrintFeature nativePdfWorker={nativeLabelPdfWorker} key={accountId} api={api} scope={scope} paginated
        formatPrice={price => price == null ? '' : '¥' + priceFormat.format(price)}
        onSearchChange={updateSearch} pendingStorageKey={pendingKey} />}
  </main>
}
