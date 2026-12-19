import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { API_PATH, createLabelApi } from '../server/api.mjs'
import { openDemoStore } from '../demo/sqlite.mjs'

async function start(store, options) {
  const api = createLabelApi({
    ...store,
    authenticate(req) { return req.headers.authorization && { id: req.headers.authorization } },
    authorize(principal, permission) {
      return principal.id === 'operator' ||
        (principal.id === 'print-only' && permission === 'labels:print')
    },
  }, options)
  const server = createServer((req, res) => { void api(req, res) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port + API_PATH
  return {
    async request(path, body, identity = 'operator') {
      const response = await fetch(base + path, {
        method: body ? 'POST' : 'GET',
        headers: { ...(identity && { Authorization: identity }), 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      })
      return [response.status, await response.json()]
    },
    async close() {
      await new Promise(resolve => server.close(resolve))
      store.close()
    },
  }
}

const sample = { requestId: 'confirm-one', ids: ['sample-1'], codes: { 'sample-1': '000001000001' } }

test('scope, field allowlist and authorization apply to read and confirmation', async t => {
  const { request, close } = await start(openDemoStore(':memory:'))
  t.after(close)
  assert.equal((await request('/jobs', undefined, null))[0], 401)
  assert.equal((await request('/jobs', undefined, 'viewer'))[0], 403)
  assert.equal((await request('/confirm', sample, 'viewer'))[0], 403)
  assert.equal((await request('/jobs?unitId=sample-1&orderId=BATCH-01'))[0], 400)
  const [status, { items }] = await request('/jobs?orderId=BATCH-01&q=000001000001')
  assert.equal(status, 200)
  assert.deepEqual(items, [{ id: 'sample-1', code: '000001000001', model: '示例设备 A', part: '显示组件',
    grade: 'A', price: 88, prints: 0, status: '可打印' }])
  assert.deepEqual((await request('/jobs?unitId=sample-4'))[1], { items: [] })
})

test('all-or-nothing validation rejects invalid, inactive and stale selections', async t => {
  const { request, close } = await start(openDemoStore(':memory:'))
  t.after(close)
  assert.equal((await request('/confirm', { ...sample, ids: ['sample-1', 'sample-1'] }))[0], 400)
  assert.equal((await request('/confirm', { ...sample, codes: { 'sample-1': 1000001 } }))[0], 400)
  const [status, { error }] = await request('/confirm', { ...sample, codes: { 'sample-1': '000009999999' } })
  assert.equal(status, 409)
  assert.equal(error.code, 'CODE_CHANGED')
  const inactive = await request('/confirm', { ...sample, ids: ['sample-1', 'sample-4'],
    codes: { ...sample.codes, 'sample-4': '000001000004' } })
  assert.equal(inactive[1].error.code, 'ITEM_NOT_PRINTABLE')
  assert.equal((await request('/jobs?unitId=sample-1'))[1].items[0].prints, 0)
})

test('concurrent retries and reopen preserve one receipt and one event, new request reprints', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'label-print-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'labels.sqlite')
  const first = await start(openDemoStore(file))
  try {
    const responses = await Promise.all(Array.from({ length: 8 }, () => first.request('/confirm', sample)))
    assert.deepEqual(responses, Array.from({ length: 8 }, () => [200, { result: { count: 1 } }]))
    const conflict = await first.request('/confirm', { ...sample, ids: ['sample-2'], codes: { 'sample-2': '000001000002' } })
    assert.equal(conflict[1].error.code, 'REQUEST_ID_CONFLICT')
  } finally { await first.close() }

  const second = await start(openDemoStore(file))
  try {
    assert.equal((await second.request('/confirm', sample))[0], 200)
    assert.equal((await second.request('/jobs?unitId=sample-1'))[1].items[0].prints, 1)
    assert.equal((await second.request('/confirm', { ...sample, requestId: 'reprint-one' }))[0], 200)
    assert.equal((await second.request('/jobs?unitId=sample-1'))[1].items[0].prints, 2)
    const db = new DatabaseSync(file)
    try { assert.equal(db.prepare('SELECT count(*) AS count FROM print_events').get().count, 2) }
    finally { db.close() }
  } finally { await second.close() }
})

test('draft allocation is authorized, atomic and stable, draft confirmation is separately scoped', async t => {
  const { request, close } = await start(openDemoStore(':memory:'))
  t.after(close)
  const draft = '/drafts/DRAFT-01'
  const body = { requestId: 'allocate', ids: ['draft-1', 'draft-2'] }
  assert.equal((await request(draft + '/allocate', body, 'print-only'))[0], 403)
  assert.equal((await request(draft + '/allocate', { ...body, ids: ['draft-1', 'not-present'] }))[0], 409)
  assert.equal((await request(draft + '/items'))[1].items[0].code, null)
  const [status, { items }] = await request(draft + '/allocate', body)
  assert.equal(status, 200)
  assert.notEqual(items[0].code, items[1].code)
  const replay = await request(draft + '/allocate', { ...body, ids: [...body.ids].reverse() })
  assert.deepEqual(replay, [200, { items }])
  assert.deepEqual(await request(draft + '/allocate', { ...body, requestId: 'allocate-again' }), [200, { items }])
  const confirmation = { requestId: 'draft-print', ids: ['draft-2'], codes: { 'draft-2': items[1].code } }
  assert.equal((await request('/confirm', confirmation))[0], 409)
  assert.equal((await request('/drafts/OTHER/confirm', confirmation))[0], 409)
  assert.deepEqual(await request(draft + '/confirm', confirmation), [200, { result: { count: 1 } }])
  assert.deepEqual(await request(draft + '/confirm', confirmation), [200, { result: { count: 1 } }])
  assert.deepEqual((await request(draft + '/items'))[1].items.map(item => item.prints), [0, 1])
})

test('optional print activity is persistent, principal-scoped and added once on confirmed registration', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'label-activity-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'labels.sqlite')
  const first = await start(openDemoStore(file, { activity: true }))
  try {
    assert.equal((await first.request('/activity', undefined, null))[0], 401)
    assert.equal((await first.request('/activity', undefined, 'viewer'))[0], 403)
    assert.deepEqual(await first.request('/activity'), [200, { items: [] }])
    assert.equal((await first.request('/confirm', { ...sample, codes: { 'sample-1': '999999' } }))[0], 409)
    assert.deepEqual(await first.request('/activity'), [200, { items: [] }])
    const accepted = [200, { result: { count: 1 } }]
    assert.deepEqual(await Promise.all(Array.from({ length: 4 }, () => first.request('/confirm', sample))),
      Array.from({ length: 4 }, () => accepted))
    assert.deepEqual(await first.request('/activity', undefined, 'print-only'), [200, { items: [] }])
    assert.deepEqual(await first.request('/confirm', sample, 'print-only'), accepted)
    assert.equal((await first.request('/activity', undefined, 'print-only'))[1].items.length, 1)
  } finally { await first.close() }

  const reopened = await start(openDemoStore(file, { activity: true }))
  try {
    assert.equal((await reopened.request('/confirm', sample))[0], 200)
    const [status, { items }] = await reopened.request('/activity')
    assert.equal(status, 200)
    assert.equal(items.length, 1)
    assert.deepEqual(Object.keys(items[0]).sort(), ['count', 'occurredAt'])
    assert.equal(items[0].count, 1)
    assert.match(items[0].occurredAt, /Z$/)
  } finally { await reopened.close() }

  const disabled = await start(openDemoStore(file))
  try { assert.equal((await disabled.request('/activity'))[0], 404) }
  finally { await disabled.close() }
})

test('failure to append a host activity rolls back print registration and its receipt', async () => {
  const store = openDemoStore(':memory:', { activity: true })
  let fail = true
  const fixture = await start({
    ...store,
    transact: work => store.transact(tx => work({
      ...tx,
      appendPrintActivity(...args) {
        tx.appendPrintActivity(...args)
        if (fail) throw new Error('synthetic storage failure')
      },
    })),
  }, { onError() {} })
  try {
    assert.equal((await fixture.request('/confirm', sample))[0], 500)
    assert.deepEqual(await fixture.request('/activity'), [200, { items: [] }])
    assert.equal((await fixture.request('/jobs?unitId=sample-1'))[1].items[0].prints, 0)
    fail = false
    assert.equal((await fixture.request('/confirm', sample))[0], 200)
    assert.equal((await fixture.request('/activity'))[1].items.length, 1)
  } finally { await fixture.close() }
})
