// Only the workbench's assets/ scope is registered. Actual label data never goes to the server.
const scope = new URL(self.registration.scope)
const workbench = new URL('../', scope).pathname
const prefix = scope.pathname + '_local-label-pdf/'
const ttl = 5 * 60 * 1000
const maxBytes = 32 * 1024 * 1024
const maxFiles = 12
const files = new Map()
const pathFor = (id, name) => prefix + id + '/' + encodeURIComponent(name)

function purge() {
  const now = Date.now()
  for (const [path, entry] of files) if (entry.expires <= now) files.delete(path)
}

self.addEventListener('message', event => {
  const port = event.ports[0]
  const source = event.source
  if (!port || !source || !('url' in source)) return
  const url = new URL(source.url)
  if (url.origin !== scope.origin || ![workbench, workbench + 'index.html'].includes(url.pathname)) return
  const { type, id, file } = event.data ?? {}
  if (type !== 'muchen:native-label-pdf' || typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) ||
    !(file instanceof File) || !file.name.endsWith('.pdf') || file.name.length > 140 || /[\\/\r\n\u0000]/.test(file.name) ||
    file.type !== 'application/pdf' || file.size < 8 || file.size > maxBytes) return
  event.waitUntil((async () => {
    if (await file.slice(0, 5).text() !== '%PDF-') return
    purge()
    const path = pathFor(id, file.name)
    if (files.has(path)) return
    let bytes = [...files.values()].reduce((sum, entry) => sum + entry.file.size, file.size)
    while (files.size >= maxFiles || bytes > maxBytes) {
      const oldest = files.keys().next().value
      bytes -= files.get(oldest).file.size
      files.delete(oldest)
    }
    const expires = Date.now() + ttl
    files.set(path, {file, expires})
    setTimeout(() => { if (files.get(path)?.expires === expires) files.delete(path) }, ttl)
    port.postMessage({ ok:true })
  })())
})

const noStore = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (url.origin !== scope.origin || !url.pathname.startsWith(prefix)) return
  event.respondWith((async () => {
    purge()
    // Top-level opens, plus a native PDF viewer's same-origin read/Range retry. No CORS.
    if (url.search || !['GET','HEAD'].includes(event.request.method))
      return new Response(null, {status:404, headers:noStore})
    const entry = files.get(url.pathname)
    if (!entry) return new Response('此临时标签 PDF 已失效，请返回工作台重新打开。', {
      status: 404, headers: {...noStore, 'Content-Type':'text/plain; charset=utf-8'},
    })
    const {file} = entry
    const encodedName = encodeURIComponent(file.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    const fallbackName = file.name.replace(/[^A-Za-z0-9_. -]/g, '_')
    const headers = new Headers({...noStore, 'Content-Type':'application/pdf',
      'Content-Disposition': 'inline; filename="' + fallbackName + '"; filename*=UTF-8\'\'' + encodedName,
      'Accept-Ranges':'bytes',
    })
    let status = 200
    let body = file
    const range = event.request.headers.get('range')
    if (range && event.request.method === 'GET') {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range)
      const start = match?.[1] ? Number(match[1]) : Math.max(0,file.size - Number(match?.[2]))
      const end = match?.[1] && match[2] ? Math.min(file.size - 1, Number(match[2])) : file.size - 1
      if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
        headers.set('Content-Range','bytes */' + file.size)
        return new Response(null, {status:416, headers})
      }
      body = file.slice(start,end+1,'application/pdf')
      headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + file.size)
      status = 206
    }
    headers.set('Content-Length', String(body.size))
    return new Response(event.request.method === 'HEAD' ? null : body, {status, headers})
  })())
})
