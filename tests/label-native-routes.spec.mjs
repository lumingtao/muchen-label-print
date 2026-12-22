import { expect,test } from '@playwright/test'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const roots = ['/parts/label-workbench/','/label-workbench/']
const dist = new URL('../dist/',import.meta.url)
const pdfPath = '/assets/_local-label-pdf/'
const part = {id:'p1',code:'100001000001',model:'隔离测试机型 15',part:'屏幕',grade:'A',price:100,prints:1,status:'在库'}
const device = {kind:'device',id:'RX-509',code:'RX-509',model:'隔离测试机型 15',spec:'128GB',conditionMark:'A',
  capacity:'128GB',color:'银',country:'国行',serial:'DEMOSERIAL',imei:null,idLocked:false,prints:1,status:'待拆解'}

test('both published asset aliases open native PDF with real inline headers from embedded workbench',async({page,context,browser})=>{
  const network = [], actors = []
  const server = createServer(async (req,res)=>{
    try {
      const url = new URL(req.url,'http://localhost')
      network.push([req.method,url.pathname])
      const send = (data,mime='application/json',status=200)=>res.writeHead(status,{'Content-Type':mime}).end(data)
      const json = (body,status)=>send(JSON.stringify(body),'application/json',status)
      if (url.pathname === '/shell') {
        return send('<!doctype html><meta charset="utf-8"><iframe title="账务宿主标签工作台" style="width:100%;height:760px;border:0" src="' +
          roots[Number(url.searchParams.get('host'))]+(url.searchParams.has('deny') ? '?source=parts&orderId=DENY' :
            url.searchParams.get('host')==='0' ? '?source=parts&intakeId=RX-509&unitId=__parts_whole_device__' : '?source=platform&orderId=ORDER-DEMO')+
          '"></iframe>','text/html; charset=utf-8')
      }
      if (url.pathname==='/parts/api/session') return json({user:{id:17,username:'fixture'}})
      if (url.pathname==='/api/v1/auth/me') return json({data:{id:18}})
      if (url.pathname.endsWith('/api/label-print/jobs')) {
        const parts = url.pathname.startsWith('/parts/')
        actors.push([req.headers['x-parts-print-actor'],req.headers['x-ump-print-actor'],req.headers.authorization])
        if (url.searchParams.get('orderId') === 'DENY') return json({error:{code:'FORBIDDEN',message:'没有打印权限'}},403)
        return json({items:parts ? [device] : [part],page:1,pageSize:20,total:1})
      }
      const root = roots.find(path=>url.pathname.startsWith(path))
      if (root) {
        const relative = url.pathname.slice(root.length)
        if (!relative) return send(await readFile(new URL('index.html',dist)), 'text/html; charset=utf-8')
        if (/^assets\/[\w.-]+\.(js|css)$/.test(relative)) return send(await readFile(new URL(relative,dist)),
          relative.endsWith('.js') ? 'text/javascript' : 'text/css')
      }
      res.writeHead(404).end()
    } catch { res.writeHead(500).end() }
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const origin = 'http://127.0.0.1:'+server.address().port
  const init = () => {
    Object.defineProperty(navigator,'userAgent',{value:'iPhone'})
    Object.defineProperty(navigator,'bluetooth',{value:undefined})
    Object.defineProperty(navigator,'share',{value:()=>{window.shareCallCount++}})
    window.shareCallCount = 0
    const realOpen = window.open
    window.openCount = []
    window.open = function(url,...rest){window.openCount.push([url,navigator.userActivation.isActive]);return realOpen.call(window,url,...rest)}
    if (!localStorage.getItem('muchen-label-print.method')) localStorage.setItem('muchen-label-print.method','system')
    localStorage.setItem('ump_user','{"id":18}')
    localStorage.setItem('ump_access_token','isolated-test-token')
  }
  await page.addInitScript(init)
  try {
    for (const [host, width, height, code] of [[0,390,844,device.code],[1,1366,880,part.code]]) {
      await page.setViewportSize({width,height})
      await page.goto(origin+'/shell?host='+host)
      const frame = page.frameLocator('iframe')
      const row = frame.locator('.xRow')
      await expect(row.getByRole('checkbox')).toBeChecked()
      if(host===0){await expect(frame.locator('.label-preview .label-country')).toHaveText('国行');await expect(frame.locator('.label-preview')).not.toContainText('银')}
      if (host === 0) {
        await frame.getByRole('button',{name:'打印设置',exact:true}).click()
        const settings = frame.getByRole('dialog',{name:'打印设置'})
        await expect(settings.getByRole('radio',{name:'系统打印'})).toBeChecked()
        await settings.getByRole('radio',{name:'iOS 微打 PDF'}).check()
        await settings.getByRole('button',{name:/close|关闭/i}).click()
        await expect(settings).not.toBeVisible()
        await row.getByRole('checkbox').uncheck()
        await page.reload()
        await expect(row.getByRole('checkbox')).not.toBeChecked()
        await expect(frame.locator('.xMain')).toBeDisabled()
      }
      const receive = context.waitForEvent('response',{predicate:r=>r.url().includes(pdfPath) && r.request().isNavigationRequest()})
      await row.getByRole('button',{name:new RegExp('^补打 .*'+code+'$')}).click()
      const pdf = await receive
      expect(pdf.fromServiceWorker()).toBe(true)
      expect(pdf.status()).toBe(200)
      expect(pdf.url()).toContain(origin+roots[host]+'assets/_local-label-pdf/')
      expect(decodeURIComponent(new URL(pdf.url()).pathname.split('/').at(-1))).toMatch(/^隔离测试机型 15-\d{4}-\d{6}\.pdf$/)
      expect(pdf.url()).not.toContain(code)
      const headers = pdf.headers()
      expect(headers['content-type']).toBe('application/pdf')
      expect(headers['content-disposition']).toMatch(/^inline;.*filename\*=UTF-8''/)
      expect(headers['cache-control']).toBe('private, no-store')
      const source = page.frames().find(f=>f.url().includes(roots[host]))
      expect(await source.evaluate(()=>window.openCount)).toEqual([['about:blank',true]])
      expect(await source.evaluate(()=>window.shareCallCount)).toBe(0)
      await expect(frame.getByRole('dialog')).toHaveCount(0)
      const external = await browser.newContext()
      try {
        // Proof that the exact viewing URL in another browser profile is not a public server object.
        expect((await external.request.get(pdf.url())).status()).toBe(404)
      } finally { await external.close() }
      for(const popup of context.pages().filter(p=>p!==page)) await popup.close()
    }
    expect(actors).toContainEqual(['17',undefined,undefined])
    expect(actors).toContainEqual([undefined,'18','Bearer isolated-test-token'])
    expect(network.filter(([,path])=>path.includes(pdfPath))).toHaveLength(2) // Only the two other-profile 404 probes.
    expect(network.filter(([method,path])=>method==='POST' || path.endsWith('/confirm'))).toEqual([])
    await page.goto(origin+'/shell?host=0&deny')
    const denied = page.frameLocator('iframe')
    await expect(denied.getByText('没有打印权限',{exact:true})).toBeVisible()
    await expect(denied.getByRole('checkbox')).toHaveCount(0)
    await expect(denied.locator('.xMain')).toBeDisabled()
    expect(await page.frames().find(f=>f.url().includes('orderId=DENY')).evaluate(()=>window.openCount)).toEqual([])
  } finally {
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
  }
})
