import { createHash } from 'node:crypto'

export const API_PATH = '/api/label-print'
const idPattern = /^[A-Za-z0-9_.:-]{1,80}$/
const validCode = code => typeof code === 'string' && /^[0-9]{6,14}$/.test(code)

export class LabelApiError extends Error {
  constructor(status, code, message) {
    super(message)
    Object.assign(this, { status, code })
  }
}

function requireInput(condition, message) {
  if (!condition) throw new LabelApiError(400, 'INVALID_REQUEST', message)
}

function readSelection(body) {
  const ids = body?.ids
  requireInput(/^[A-Za-z0-9_-]{1,80}$/.test(typeof body?.requestId === 'string' ? body.requestId : '') &&
    Array.isArray(ids) && ids.length > 0 && ids.length <= 50 && new Set(ids).size === ids.length &&
    ids.every(id => typeof id === 'string' && idPattern.test(id)), '请核对请求编号和单件 ID。')
  return { requestId: body.requestId, ids: [...ids].sort() }
}

function readConfirmation(body) {
  const selection = readSelection(body)
  const codes = body.codes
  requireInput(codes && typeof codes === 'object' && !Array.isArray(codes) &&
    Object.keys(codes).length === selection.ids.length && selection.ids.every(id =>
      Object.hasOwn(codes, id) && validCode(codes[id])), '请核对单件码快照。')
  return { ...selection, codes: Object.fromEntries(selection.ids.map(id => [id, codes[id]])) }
}

function readScope(params) {
  const orderId = params.get('orderId') || undefined
  const unitId = params.get('unitId') || undefined
  const q = (params.get('q') ?? '').trim()
  requireInput(!(orderId && unitId) && [orderId, unitId].every(id => id === undefined || idPattern.test(id)) &&
    q.length <= 100, '请核对查询范围，只能指定一个批次或单件。')
  return { orderId, unitId, q }
}

function publicItem({ id, code, model, part, grade, price, prints, status }) {
  return { id, code, model, part, grade, price, prints, status }
}

function conflict(code, message) {
  throw new LabelApiError(409, code, message)
}

/**
 * The adapter supplies authentication, authorization and principal-scoped data.
 * transact(work) must commit or roll back the entire callback. Lock reads of units,
 * allocations and request receipts until commit. Keep receipts in durable storage.
 * All adapter methods may be synchronous or asynchronous.
 */
export function createLabelService(adapter) {
  async function replayable(principal, operation, request, execute) {
    const { requestId, ...payload } = request
    const fingerprint = createHash('sha256').update(JSON.stringify([operation, payload])).digest('hex')
    return adapter.transact(async tx => {
      const previous = await tx.readRequest(principal.id, requestId)
      if (previous) {
        if (previous.fingerprint !== fingerprint) conflict('REQUEST_ID_CONFLICT', '该请求编号已用于其他内容。')
        return previous.result
      }
      const result = await execute(tx)
      await tx.saveRequest(principal.id, requestId, fingerprint, result)
      return result
    })
  }

  async function confirm(principal, draftId, body) {
    const selection = readConfirmation(body)
    const scope = draftId ? { draftId } : {}
    return replayable(principal, 'confirm', { ...scope, ...selection }, async tx => {
      const units = new Map((await tx.readItems(principal, scope, selection.ids)).map(unit => [unit.id, unit]))
      for (const id of selection.ids) {
        const unit = units.get(id)
        if (!unit?.printable || !validCode(unit.code)) conflict('ITEM_NOT_PRINTABLE', '部分单件当前无法打标。')
        if (unit.code !== selection.codes[id]) conflict('CODE_CHANGED', '单件码已变化，请重新获取标签。')
      }
      await tx.recordPrints(principal, scope, selection)
      const count = selection.ids.length
      // Append on the same transaction and never from the request replay path.
      // A host adapter may use this as a Chatter system event or transactional outbox.
      await tx.appendPrintActivity?.(principal, {
        type: 'label.print_registered', requestId: selection.requestId, count,
      })
      return { count }
    })
  }

  return {
    async list(principal, scope) {
      const items = await adapter.listItems(principal, scope)
      return { items: items.filter(item => item.printable && validCode(item.code)).slice(0, 50).map(publicItem) }
    },
    async listDraft(principal, draftId) {
      const items = await adapter.listItems(principal, { draftId })
      return { items: items.filter(item => item.printable).slice(0, 50).map(publicItem) }
    },
    allocate(principal, draftId, body) {
      const selection = readSelection(body)
      return replayable(principal, 'allocate', { draftId, ...selection }, async tx => {
        const items = await tx.allocateDraft(principal, draftId, selection.ids)
        const byId = new Map(items.map(item => [item.id, item]))
        if (items.length !== selection.ids.length || selection.ids.some(id => {
          const item = byId.get(id)
          return !item?.printable || !validCode(item.code)
        })) {
          conflict('DRAFT_NOT_ALLOCATABLE', '部分草稿项目当前无法分配单件码。')
        }
        return { items: items.map(publicItem) }
      })
    },
    confirm,
  }
}

async function readJson(req) {
  requireInput(req.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json', '需要 JSON 请求体。')
  const chunks = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > 65_536) {
      req.resume()
      throw new LabelApiError(413, 'BODY_TOO_LARGE', '请求体过大。')
    }
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new LabelApiError(400, 'INVALID_JSON', 'JSON 请求体无效。') }
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

/** Node handler. Returns false for URLs outside this API. */
export function createLabelApi(adapter, { onError = console.error } = {}) {
  const service = createLabelService(adapter)
  return async function handle(req, res, url = new URL(req.url, 'http://localhost')) {
    if (!url.pathname.startsWith(API_PATH + '/') && url.pathname !== API_PATH) return false
    try {
      const path = url.pathname.slice(API_PATH.length)
      const draft = /^\/drafts\/([^/]+)\/(items|allocate|confirm)$/.exec(path)
      if (draft) {
        try { draft[1] = decodeURIComponent(draft[1]) }
        catch { throw new LabelApiError(400, 'INVALID_REQUEST', '草稿 ID 无效。') }
        requireInput(idPattern.test(draft[1]), '草稿 ID 无效。')
      }
      const action = draft?.[2] ?? (path === '/jobs' ? 'jobs' : path === '/confirm' ? 'confirm'
        : path === '/activity' && adapter.listPrintActivity ? 'activity' : undefined)
      if (!action) throw new LabelApiError(404, 'NOT_FOUND', '接口不存在。')
      const read = action === 'jobs' || action === 'items' || action === 'activity'
      if (req.method !== (read ? 'GET' : 'POST')) {
        res.setHeader('Allow', read ? 'GET' : 'POST')
        throw new LabelApiError(405, 'METHOD_NOT_ALLOWED', '请求方法不支持。')
      }
      const principal = await adapter.authenticate(req)
      if (typeof principal?.id !== 'string' || !principal.id) throw new LabelApiError(401, 'UNAUTHENTICATED', '请先登录。')
      const scope = draft ? { draftId: draft[1] } : action === 'jobs' ? readScope(url.searchParams) : {}
      const permission = action === 'allocate' ? 'labels:allocate' : 'labels:print'
      if (!await adapter.authorize(principal, permission, scope)) throw new LabelApiError(403, 'FORBIDDEN', '当前账号没有操作权限。')
      let result
      if (action === 'jobs') result = await service.list(principal, scope)
      if (action === 'items') result = await service.listDraft(principal, draft[1])
      if (action === 'activity') {
        const activity = await adapter.listPrintActivity(principal)
        result = { items: activity.slice(0, 10).map(({ count, occurredAt }) => ({ count, occurredAt })) }
      }
      if (action === 'allocate') result = await service.allocate(principal, draft[1], await readJson(req))
      if (action === 'confirm') result = { result: await service.confirm(principal, draft?.[1], await readJson(req)) }
      json(res, 200, result)
    } catch (error) {
      if (error instanceof LabelApiError) json(res, error.status, { error: { code: error.code, message: error.message } })
      else {
        onError(error)
        json(res, 500, { error: { code: 'INTERNAL_ERROR', message: '服务暂时无法完成请求，请重试。' } })
      }
    }
    return true
  }
}
