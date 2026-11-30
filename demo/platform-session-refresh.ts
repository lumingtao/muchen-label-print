type StoredAccount = { id: number }
type SessionTokens = { access_token: string; refresh_token: string; user: StoredAccount }

export function storedAccountId(): number | undefined {
  try {
    return JSON.parse(localStorage.getItem('ump_user') ?? 'null')?.id
  } catch {
    return undefined
  }
}

let localRefresh = Promise.resolve()

// Coordinate the platform and the same-origin print window when refresh rotates the session.
export function refreshStoredSession(
  token: string,
  accountId: number,
  refresh: (refreshToken: string) => Promise<SessionTokens>,
): Promise<string | null> {
  async function renew() {
    if (storedAccountId() !== accountId) return null
    const current = localStorage.getItem('ump_access_token')
    if (current !== token) return current
    const refreshToken = localStorage.getItem('ump_refresh_token')
    if (!refreshToken) return null
    const next = await refresh(refreshToken)
    if (storedAccountId() !== accountId || next.user.id !== accountId ||
      localStorage.getItem('ump_access_token') !== token || localStorage.getItem('ump_refresh_token') !== refreshToken) {
      return null
    }
    localStorage.setItem('ump_access_token', next.access_token)
    localStorage.setItem('ump_refresh_token', next.refresh_token)
    localStorage.setItem('ump_user', JSON.stringify(next.user))
    return next.access_token
  }

  if (navigator.locks) return navigator.locks.request('ump-session-refresh', renew)
  const result = localRefresh.then(renew)
  localRefresh = result.then(() => undefined, () => undefined)
  return result
}
