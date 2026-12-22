export type LabelItem = {
  id: string
  code: string
  model: string
  part: string
  grade: string
  price: number
  prints: number
  status: string
}

export type DeviceLabelItem = {
  kind: 'device'
  id: string
  code: string
  model: string
  spec: string
  capacity?: string | null
  color?: string | null
  country?: string | null
  conditionMark?: string | null
  imei?: string | null
  serial?: string | null
  idLocked?: boolean | null
  prints: number
  status: string
}
export type LabelJobItem = (LabelItem & { kind?: 'unit' }) | DeviceLabelItem

export type DraftItem = Omit<LabelItem, 'code'> & { code: string | null }
export type LabelScope = { orderId?: string; unitId?: string; intakeId?: string; q?: string }
export type LabelSelection = { requestId: string; ids: string[] }
export type UnitLabelConfirmation = LabelSelection & { kind?: never; codes: Record<string, string> }
export type DeviceLabelConfirmation = { kind: 'device'; requestId: string; intakeId: string; code: string }
export type LabelConfirmation = UnitLabelConfirmation | DeviceLabelConfirmation
export type LabelPrintActivity = { count: number; occurredAt: string }
export type LabelPage = { page: number; pageSize: number; total: number }
type LabelJobs = { items: LabelJobItem[] } & Partial<LabelPage>
export type LabelPrintApi = {
  list(scope: LabelScope, page?: number): Promise<LabelJobs>
  confirm(request: LabelConfirmation): Promise<{ result: { count: number } }>
}

export class LabelHttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

export function newRequestId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('')
}

export function createLabelHttpClient({ base = '/api/label-print', headers, fetcher = globalThis.fetch }: {
  base?: string
  headers?: () => HeadersInit | Promise<HeadersInit>
  fetcher?: typeof fetch
} = {}) {
  async function request<T>(path: string, body?: LabelSelection | DeviceLabelConfirmation): Promise<T> {
    const requestHeaders = new Headers(await headers?.())
    if (body) requestHeaders.set('Content-Type', 'application/json')
    const response = await fetcher(base + path, {
      credentials: 'same-origin', headers: requestHeaders, method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
    })
    const result = await response.json().catch(() => null)
    if (!response.ok || !result) {
      throw new LabelHttpError(response.status, result?.error?.code ?? 'HTTP_ERROR',
        result?.error?.message ?? '无法读取标签服务响应。')
    }
    return result as T
  }

  const draftPath = (draftId: string) => '/drafts/' + encodeURIComponent(draftId)

  return {
    list(scope: LabelScope, page?: number) {
      const params = new URLSearchParams()
      if (scope.orderId) params.set('orderId', scope.orderId)
      if (scope.unitId) params.set('unitId', scope.unitId)
      if (scope.intakeId) params.set('intakeId', scope.intakeId)
      if (scope.q) params.set('q', scope.q)
      if (page !== undefined) params.set('page', String(page))
      return request<LabelJobs>('/jobs?' + params)
    },
    listPrintActivity: () => request<{ items: LabelPrintActivity[] }>('/activity'),
    confirm: (body: LabelConfirmation) => request<{ result: { count: number } }>('/confirm', body),
    listDraft: (draftId: string) => request<{ items: DraftItem[] }>(draftPath(draftId) + '/items'),
    allocateDraft: (draftId: string, body: LabelSelection) => request<{ items: LabelItem[] }>(draftPath(draftId) + '/allocate', body),
    confirmDraft: (draftId: string, body: UnitLabelConfirmation) =>
      request<{ result: { count: number } }>(draftPath(draftId) + '/confirm', body),
  }
}
