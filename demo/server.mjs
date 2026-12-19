import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLabelApi, LabelApiError } from '../server/api.mjs'
import { openDemoStore } from './sqlite.mjs'

const host = process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT ?? 4173)
const operator = process.env.LABEL_OPERATOR_TOKEN
const viewer = process.env.LABEL_VIEWER_TOKEN
const publicOrigin = process.env.LABEL_PUBLIC_ORIGIN ? new URL(process.env.LABEL_PUBLIC_ORIGIN).origin : undefined
const demoMode = !operator && !viewer
if (demoMode && (host !== '127.0.0.1' || publicOrigin)) throw new Error('对外部署需要配置访问令牌。')
if ((operator && operator.length < 24) || (viewer && viewer.length < 24) || (operator && operator === viewer)) {
  throw new Error('请为不同角色配置不同的访问令牌，每个至少 24 个字符。')
}

const localHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i
const hash = value => createHash('sha256').update(value).digest()
const matches = (value, token) => !!token && timingSafeEqual(hash(value), hash(token))
const path = process.env.LABEL_DB || resolve('local', 'labels.sqlite')
// Only the loopback, synthetic-data sample enables the experiment via this flag.
const activityExperiment = demoMode && process.env.LABEL_ACTIVITY_EXPERIMENT === '1'
const store = openDemoStore(path, { activity: activityExperiment })

const api = createLabelApi({
  ...store,
  authenticate(req) {
    if (req.method === 'POST' && req.headers.origin) {
      const allowed = publicOrigin ?? 'http://' + req.headers.host
      if (req.headers.origin !== allowed) throw new LabelApiError(403, 'ORIGIN_DENIED', '请求来源不受信任。')
    }
    if (demoMode) return { id: 'demo-operator', canPrint: true }
    const header = req.headers.authorization
    if (matches(header ?? '', operator && 'Bearer ' + operator)) return { id: 'operator', canPrint: true }
    if (matches(header ?? '', viewer && 'Bearer ' + viewer)) return { id: 'viewer', canPrint: false }
  },
  authorize(principal, permission) {
    return principal.canPrint && (permission === 'labels:print' || permission === 'labels:allocate')
  },
})

const assets = fileURLToPath(new URL('../dist/', import.meta.url))
const contentTypes = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' }
const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Permissions-Policy', 'bluetooth=(self), web-share=(self)')
  if (demoMode && !localHost.test(req.headers.host ?? '')) {
    res.writeHead(403).end()
    return
  }
  const url = new URL(req.url, 'http://localhost')
  if (await api(req, res, url)) return
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end()
    return
  }
  if (url.pathname === '/app-config.json') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ tokenRequired: !demoMode, activityExperiment }))
    return
  }
  const asset = /^\/assets\/([\w.-]+\.(js|css))$/.exec(url.pathname)
  const isIndex = url.pathname === '/'
  const isNotices = url.pathname === '/third-party-notices.txt'
  if (!isIndex && !asset && !isNotices) {
    res.writeHead(404).end()
    return
  }
  try {
    const file = isIndex ? 'index.html' : isNotices ? '.vite/license.md' : 'assets/' + asset[1]
    const data = await readFile(resolve(assets, file))
    res.writeHead(200, {
      'Content-Type': isIndex ? 'text/html; charset=utf-8' : isNotices ? 'text/plain; charset=utf-8' : contentTypes[asset[2]],
      'Cache-Control': asset ? 'public, max-age=31536000, immutable' : 'no-cache',
    })
    res.end(req.method === 'HEAD' ? undefined : data)
  } catch {
    res.writeHead(404).end()
  }
})
server.once('close', () => store.close())
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close())
server.listen(port, host, () => console.log('标签打印工作台 http://' + host + ':' + server.address().port))
