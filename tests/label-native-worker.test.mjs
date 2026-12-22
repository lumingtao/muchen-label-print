import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

const script = await readFile(new URL('../demo/label-pdf-native-worker.js', import.meta.url),'utf8')
function worker(scope) {
  const events = new Map()
  const timers = []
  let now = 0
  runInNewContext(script, {URL,File,Response,Headers,Date:{now:()=>now},
    setTimeout:(fn,time)=>timers.push([fn,time+now]),
    self:{registration:{scope},addEventListener:(name,fn)=>events.set(name,fn)},
  })
  return {
    advance(ms) {
      now += ms
      for (const [fn, at] of timers.splice(0).filter(([,time]) => time <= now)) fn()
    },
    async post(source, data) {
      let result, wait
      events.get('message')({source:{url:source},data,ports:[{postMessage:x=>{result=x}}],waitUntil:p=>{wait=p}})
      await wait
      return result?.ok || false
    },
    async fetch(url, {method='GET',range}={}) {
      let result
      events.get('fetch')({request:{url,method,headers:new Headers(range ? {range} : undefined)},respondWith:p=>{result=p}})
      return await result
    },
  }
}

const origin = 'https://label-test.invalid'
const root = origin + '/parts/label-workbench/'
const scope = root + 'assets/'
const id = '123456789abcdef00123456789abcdef'
const file = new File(['%PDF-1.4\nFixture PDF bytes'],'测试机型-20261222-001122-123abcde.pdf',{type:'application/pdf'})
const record = {type:'muchen:native-label-pdf',id,file}
const pdf = scope + '_local-label-pdf/' + id + '/' + encodeURIComponent(file.name)

test('native label worker serves genuine inline PDFs from this workbench only, with Range/HEAD and no storage',async()=>{
  const route = worker(scope)
  assert.equal(await route.post(root,record),true)
  assert.equal(await route.post(root,record),false)
  const opened = await route.fetch(pdf)
  assert.equal(opened.status,200)
  assert.equal(opened.headers.get('Content-Type'),'application/pdf')
  assert.match(opened.headers.get('Content-Disposition'), /^inline;.*filename\*=UTF-8''%E6%B5%8B%E8%AF%95/)
  assert.equal(opened.headers.get('cache-control'),'private, no-store')
  assert.equal(opened.headers.get('referrer-policy'),'no-referrer')
  assert.equal(opened.headers.get('cross-origin-resource-policy'),'same-origin')
  assert.equal(await opened.text(),await file.text())
  const partial = await route.fetch(pdf,{range:'bytes=0-7'})
  assert.equal(partial.status,206)
  assert.equal(partial.headers.get('content-range'),'bytes 0-7/' + file.size)
  assert.equal(await partial.text(),'%PDF-1.4')
  const tail = await route.fetch(pdf,{range:'bytes=-5'})
  assert.equal(tail.status,206)
  assert.equal(await tail.text(),'bytes')
  assert.equal((await route.fetch(pdf,{range:'bytes=0-0,3-5'})).status,416)
  const head = await route.fetch(pdf,{method:'HEAD'})
  assert.equal(head.headers.get('content-length'),String(file.size))
  assert.equal(await head.text(),'')
  route.advance(300000)
  assert.equal((await route.fetch(pdf)).status,404)
})

test('native label worker ignores other routes, rejects other pages/aliases and unknown or malformed documents',async()=>{
  const route = worker(scope)
  assert.equal(await route.post(origin+'/label-workbench/',record),false)
  assert.equal(await route.post(origin+'/parts/',record),false)
  assert.equal(await route.post('https://other.invalid/parts/label-workbench/',record),false)
  assert.equal(await route.post(root,{...record,id:'guess'}),false)
  assert.equal(await route.post(root,{...record,file:new File(['<script>abc</script>'],'x.pdf',{type:'application/pdf'})}),false)
  assert.equal(await route.post(root,{...record,file:new File(['%PDF-1.4 fixture'],'x.pdf')}),false)
  assert.equal((await route.fetch(pdf)).status,404)
  for (const other of [scope+'main.js',scope+'main.css',origin+'/api/label-print/jobs',
    origin+'/label-workbench/assets/_local-label-pdf/'+id+'/x.pdf']) {
    assert.equal(await route.fetch(other),undefined)
  }
  assert.equal(await route.post(root,record),true)
  assert.equal((await route.fetch(pdf+'?other=1')).status,404)
  assert.equal((await route.fetch(pdf,{method:'POST'})).status,404)
  assert.equal((await route.fetch(pdf.replace(id,'00000000000000000000000000000000'))).status,404)
})
