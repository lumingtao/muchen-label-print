import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const fields = 'id, code, model, part, grade, price, prints, status, printable'
const sampleParts = [
  ['显示组件', 'A', 88],
  ['电源组件', 'B', 35],
  ['外壳组件', 'A', 42],
  ['接口组件', 'C', 20],
  ['散热组件', 'B', 26],
  ['扬声器组件', 'A', 32],
]
const seed = [
  ['sample-1', 'BATCH-01', null, '000001000001', '示例设备 A', '显示组件', 'A', 88, '可打印', 1],
  ['sample-2', 'BATCH-01', null, '000001000002', '示例设备 A', '电源组件', 'B', 35, '可打印', 1],
  ['sample-3', 'BATCH-02', null, '000001000003', '示例设备 B', '外壳组件', 'A', 42, '可打印', 1],
  ['sample-4', 'BATCH-02', null, '000001000004', '示例设备 B', '接口组件', 'C', 20, '已关闭', 0],
  ['draft-1', null, 'DRAFT-01', null, '示例设备 C', '显示组件', 'A', 63, '草稿', 1],
  ['draft-2', null, 'DRAFT-01', null, '示例设备 C', '电源组件', 'B', 28, '草稿', 1],
  ...Array.from({ length: 22 }, (_, index) => {
    const serial = String(index + 5).padStart(6, '0')
    const [part, grade, price] = sampleParts[index % sampleParts.length]
    const model = ['示例设备 A', '示例设备 B', '示例设备 C', '示例设备 D'][Math.floor(index / sampleParts.length)]
    return [`sample-scroll-${serial}`, 'BATCH-01', null, `000001${serial}`, model, part, grade, price, '可打印', 1]
  }),
]

export function openDemoStore(path, { activity = false } = {}) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY, order_id TEXT, draft_id TEXT, code TEXT UNIQUE, model TEXT NOT NULL,
      part TEXT NOT NULL, grade TEXT NOT NULL, price REAL NOT NULL, status TEXT NOT NULL,
      printable INTEGER NOT NULL, prints INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS draft_codes (sequence INTEGER PRIMARY KEY) STRICT;
    CREATE TABLE IF NOT EXISTS requests (
      principal TEXT NOT NULL, request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY (principal, request_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS print_events (
      principal TEXT NOT NULL, request_id TEXT NOT NULL, item_id TEXT NOT NULL,
      code TEXT NOT NULL, draft_id TEXT, confirmed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (principal, request_id, item_id)
    ) STRICT;
  `)
  if (activity) db.exec(`
    CREATE TABLE IF NOT EXISTS print_activity (
      principal TEXT NOT NULL, request_id TEXT NOT NULL,
      count INTEGER NOT NULL CHECK (count BETWEEN 1 AND 50),
      occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      PRIMARY KEY (principal, request_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS print_activity_by_actor_and_time
      ON print_activity(principal, occurred_at DESC);
  `)
  const appendActivity = activity && db.prepare(
    'INSERT INTO print_activity (principal, request_id, count) VALUES (?, ?, ?)')
  const readActivity = activity && db.prepare(`
    SELECT count, occurred_at AS occurredAt FROM print_activity
    WHERE principal = ? ORDER BY occurred_at DESC, rowid DESC LIMIT 10`)
  const insert = db.prepare(`INSERT OR IGNORE INTO items
    (id, order_id, draft_id, code, model, part, grade, price, status, printable)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const row of seed) insert.run(...row)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }

  const readOne = db.prepare(`SELECT ${fields} FROM items WHERE id = ? AND draft_id IS ?`)
  const nextCode = db.prepare('INSERT INTO draft_codes DEFAULT VALUES')
  const setCode = db.prepare("UPDATE items SET code = ?, status = '已分配' WHERE id = ? AND code IS NULL")
  const updatePrints = db.prepare('UPDATE items SET prints = prints + 1 WHERE id = ?')
  const event = db.prepare('INSERT INTO print_events (principal, request_id, item_id, code, draft_id) VALUES (?, ?, ?, ?, ?)')
  const request = db.prepare('SELECT fingerprint, result FROM requests WHERE principal = ? AND request_id = ?')
  const save = db.prepare('INSERT INTO requests VALUES (?, ?, ?, ?)')
  const tx = {
    readItems(_principal, { draftId }, ids) {
      return ids.map(id => readOne.get(id, draftId ?? null)).filter(Boolean)
    },
    allocateDraft(principal, draftId, ids) {
      const items = tx.readItems(principal, { draftId }, ids)
      for (const item of items) {
        if (item.printable && !item.code) {
          item.code = String(200_000_000_000 + Number(nextCode.run().lastInsertRowid))
          item.status = '已分配'
          setCode.run(item.code, item.id)
        }
      }
      return items
    },
    recordPrints(principal, { draftId }, { requestId, ids, codes }) {
      for (const id of ids) {
        updatePrints.run(id)
        event.run(principal.id, requestId, id, codes[id], draftId ?? null)
      }
    },
    ...(appendActivity && {
      appendPrintActivity(principal, { requestId, count }) {
        appendActivity.run(principal.id, requestId, count)
      },
    }),
    readRequest(principal, requestId) {
      const previous = request.get(principal, requestId)
      return previous && { ...previous, result: JSON.parse(previous.result) }
    },
    saveRequest(principal, requestId, fingerprint, result) {
      save.run(principal, requestId, fingerprint, JSON.stringify(result))
    },
  }
  // DatabaseSync shares a connection. Queue transactions before awaiting the service callback.
  let queue = Promise.resolve()
  function transact(work) {
    const result = queue.then(async () => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const value = await work(tx)
        db.exec('COMMIT')
        return value
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
    queue = result.catch(() => {})
    return result
  }
  const list = db.prepare(`SELECT ${fields} FROM items
    WHERE draft_id IS ? AND (? IS NULL OR order_id = ?) AND (? IS NULL OR id = ?)
      AND printable = 1 AND instr(lower(coalesce(code, '') || ' ' || model || ' ' || part), ?) > 0
    ORDER BY id LIMIT 50`)
  return {
    transact,
    ...(readActivity && {
      async listPrintActivity(principal) {
        await queue
        return readActivity.all(principal.id)
      },
    }),
    async listItems(_principal, { draftId = null, orderId = null, unitId = null, q = '' }) {
      await queue
      return list.all(draftId, orderId, orderId, unitId, unitId, q.toLowerCase())
    },
    close: () => db.close(),
  }
}
