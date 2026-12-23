import { test as base, expect } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { BinaryBitmap, Code128Reader, Code93Reader, HybridBinarizer, QRCodeReader, RGBLuminanceSource } from '@zxing/library'
import { strFromU8, unzipSync, unzlibSync } from 'fflate'

const test = base.extend({
  activityExperiment: [false, { option: true }],
  demo: async ({ activityExperiment }, use) => {
    const child = spawn(process.execPath, ['demo/server.mjs'], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0', LABEL_DB: ':memory:',
        LABEL_OPERATOR_TOKEN: '', LABEL_VIEWER_TOKEN: '', LABEL_PUBLIC_ORIGIN: '',
        LABEL_ACTIVITY_EXPERIMENT: activityExperiment ? '1' : '0' },
    })
    try {
      const url = await new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', code => reject(new Error('Demo server exited with code ' + code)))
        child.stdout.on('data', data => {
          const address = String(data).match(/http:\/\/127\.0\.0\.1:\d+/)
          if (address) resolve(address[0])
        })
      })
      await use(url)
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit')
        child.kill()
        await exited
      }
    }
  },
})

function decode(graphic, kind = 'CODE128') {
  const { pixels, width, height } = graphic
  const source = new RGBLuminanceSource(Uint8ClampedArray.from(pixels), width, height)
  const reader = kind === true ? new QRCodeReader() : kind === 'CODE93' ? new Code93Reader() : new Code128Reader()
  return reader.decode(new BinaryBitmap(new HybridBinarizer(source))).getText()
}

function expectThermalMinimum({pixels,width,height}) {
  const mid = pixels.slice(Math.floor(height / 2) * width, (Math.floor(height / 2) + 1) * width)
  const ink = mid.map(value => value === 0 ? '1' : '0').join('')
  expect(ink).toMatch(/^0{20,}1.*10{20,}$/)
  const spans = ink.trim().replace(/^0+|0+$/g, '').match(/1+|0+/g)
  expect(Math.min(...spans.map(span => span.length))).toBeGreaterThanOrEqual(2)
}

const row = (page, code) => page.locator('.xRow').filter({ hasText: code })
const mark = (page, code) => row(page, code).getByRole('checkbox')
const first = '000001000001'
const second = '000001000002'
const third = '000001000003'
const batchButton = surface => surface.locator('.xMain')
const settingsDialog = surface => surface.getByRole('dialog', { name:'打印设置' })
async function openSettings(surface) {
  await surface.getByRole('button', { name:'打印设置', exact:true }).click()
  await expect(settingsDialog(surface)).toBeVisible()
}
async function closeSettings(surface) {
  await settingsDialog(surface).getByRole('button', { name:/close|关闭/i }).click()
  await expect(settingsDialog(surface)).not.toBeVisible()
}
async function emptySelection(surface) {
  await surface.getByRole('button', {name:'取消全选',exact:true}).click()
}


async function captureSystemPrint(page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'bluetooth', { value: undefined })
    const open = window.open.bind(window)
    window.open = (...args) => {
      const popup = open(...args)
      popup.print = () => {
        window.printOutput = {
          css: popup.document.querySelector('style')?.textContent,
          codes: [...popup.document.querySelectorAll('.label-code')].map(label => label.textContent),
        }
      }
      return popup
    }
  })
}

test('system print renders batch pages and automatically records once despite a lost response', async ({ page, demo, request }) => {
  await captureSystemPrint(page)
  const attempts = []
  await page.route('**/api/label-print/confirm', async route => {
    attempts.push(route.request().postDataJSON())
    if (attempts.length === 1) {
      expect((await route.fetch()).ok()).toBeTruthy()
      await route.abort()
    } else await route.continue()
  })
  await page.goto(demo + '/?orderId=BATCH-01')
  await expect(page.locator('.label-barcode rect').nth(8)).toBeVisible()
  const list = page.getByRole('list', { name: '可打印单件' })
  await expect(list.getByRole('listitem')).toHaveCount(24)
  expect(await list.evaluate(element => {
    element.scrollTop = element.scrollHeight
    return element.scrollTop
  })).toBeGreaterThan(0)
  await emptySelection(page)
  await expect(batchButton(page)).toContainText('已选 0 件')
  await mark(page, first).check()
  await mark(page, second).check()
  await expect(batchButton(page)).toContainText('已选 2 件')
  await openSettings(page)
  await page.getByLabel('纸宽（mm）').fill('42')
  await page.getByLabel('每件份数').fill('2')
  await closeSettings(page)
  await expect(batchButton(page)).toContainText('打印 4 张')
  await batchButton(page).click()
  await expect(page.getByRole('dialog',{name:'确认打印',exact:true})).toHaveCount(0)
  expect(await page.evaluate(() => window.printOutput)).toEqual({
    css: expect.stringContaining('size: 42mm 30mm'),
    codes: [first, first, second, second],
  })
  await expect(row(page, first)).toContainText('已提交打印')
  await expect(row(page, second)).toContainText('已提交打印')
  await expect(page.getByRole('button', { name: /确认已出标|重试登记/ })).toHaveCount(0)
  expect(attempts).toHaveLength(2)
  expect(attempts[0]).toEqual(attempts[1])

  await row(page, first).getByRole('button', { name: '补打 显示组件 ' + first }).click()
  await expect.poll(async () => {
    const response = await request.get(demo + '/api/label-print/jobs?unitId=sample-1')
    return (await response.json()).items[0]
  }).toMatchObject({ code: first, prints: 2 })
})

test('a sustained confirmation failure can be retried without resending to the printer', async ({ page, demo }) => {
  await captureSystemPrint(page)
  const attempts = []
  let paperWindows = 0
  page.on('popup', () => { paperWindows++ })
  await page.route('**/api/label-print/confirm', async route => {
    attempts.push(route.request().postDataJSON())
    if (attempts.length <= 2) await route.fulfill({ status: 503, json: { error: { message: '登记服务暂不可用' } } })
    else await route.continue()
  })
  await page.goto(demo + '/?unitId=sample-1')
  const print = page.getByRole('button', { name: '打印 显示组件 ' + first })
  await print.click()
  await expect(page.getByText('登记服务暂不可用')).toBeVisible()
  await expect(row(page, first)).toContainText('待登记')
  await expect(print).toBeDisabled()
  await page.getByRole('button', { name: '重试登记' }).click()
  await expect(row(page, first)).toContainText('已提交打印')
  expect(attempts).toHaveLength(3)
  expect(attempts[1]).toEqual(attempts[0])
  expect(attempts[2]).toEqual(attempts[0])
  expect(paperWindows).toBe(1)
})

test('preview fits the lightweight frame at narrow and desktop sizes', async ({ page, demo }) => {
  await page.setViewportSize({ width: 1200, height: 800 })
  await page.goto(demo)
  const preview = page.locator('.label-preview-fit .label-preview')
  async function expectFit(width, height) {
    await expect.poll(() => preview.evaluate((label, ratio) => {
      const frame = label.parentElement.getBoundingClientRect()
      const bounds = label.getBoundingClientRect()
      return Math.abs(bounds.width / bounds.height - ratio) < 0.01 &&
        bounds.width <= frame.width + 1 && bounds.height <= frame.height + 1 &&
        Math.min(Math.abs(bounds.width - frame.width), Math.abs(bounds.height - frame.height)) < 1
    }, width / height)).toBe(true)
  }
  await expectFit(40, 30)
  expect(await page.locator('.xRight').boundingBox().then(box=>box.x))
    .toBeGreaterThan(await page.locator('.xLeft').boundingBox().then(box=>box.x))
  await page.getByRole('button',{name:'设置纸张尺寸'}).click()
  await expect(settingsDialog(page)).toBeVisible()
  await page.getByLabel('纸宽（mm）').fill('54')
  await page.getByLabel('纸高（mm）').fill('20')
  await closeSettings(page)
  await expectFit(54, 20)
  await page.setViewportSize({ width: 360, height: 760 })
  await expectFit(54, 20)
  expect(await page.locator('.xRight').boundingBox().then(box=>box.y))
    .toBeGreaterThan(await page.locator('.xLeft').boundingBox().then(box=>box.y))
  await openSettings(page)
  await page.getByLabel('纸宽（mm）').fill('30')
  await page.getByLabel('纸高（mm）').fill('100')
  await closeSettings(page)
  await expectFit(30, 100)
  await page.getByRole('button',{name:'放大预览'}).click()
  await expect(page.getByRole('dialog',{name:'标签放大预览'}).locator('.label-barcode')).toBeVisible()
})

test('row preview and direct print keep the batch selection independent', async ({ page, demo }) => {
  await captureSystemPrint(page)
  await page.setViewportSize({ width: 360, height: 760 })
  await page.goto(demo)
  await mark(page, first).check()
  await mark(page, third).check()
  const preview = row(page, second).getByRole('button', { name: '预览 电源组件 ' + second })
  await preview.focus()
  await preview.press('Enter')
  await expect(preview).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('img', { name: '物料码 ' + second + ' 条形码' })).toBeAttached()
  await expect(mark(page, second)).not.toBeChecked()
  await expect(mark(page, first)).toBeChecked()
  await expect(mark(page, third)).toBeChecked()
  await openSettings(page)
  await page.getByLabel('每件份数').fill('2')
  await closeSettings(page)
  await row(page, second).getByRole('button', { name: '打印 电源组件 ' + second }).click()
  expect(await page.evaluate(() => window.printOutput.codes)).toEqual([second, second])
  await expect(row(page, second)).toContainText('已提交打印')
  await expect(mark(page, second)).not.toBeChecked()
  await expect(mark(page, first)).toBeChecked()
  await expect(mark(page, third)).toBeChecked()
  await expect(row(page, second).getByRole('button', { name: '补打 电源组件 ' + second })).toBeEnabled()
  await expect(batchButton(page)).toBeEnabled()
})

test('mobile viewport exports textual codes and automatically records draft printing', async ({ page, demo, request }) => {
  await captureSystemPrint(page)
  await page.setViewportSize({ width: 360, height: 760 })
  await page.goto(demo + '/?draftId=DRAFT-01')
  await page.getByRole('checkbox', { name: '显示组件', exact: true }).check()
  await page.getByRole('button', { name: '分配单件码' }).click()
  await expect(page.locator('.xRow')).toHaveCount(1)
  const code = await page.locator('.xRow code').textContent()
  await mark(page, code).check()
  await openSettings(page)
  const downloadReady = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出微打 Excel' }).click()
  const download = await downloadReady
  const files = unzipSync(new Uint8Array(await readFile(await download.path())))
  expect(strFromU8(files['xl/sharedStrings.xml'])).toContain(code)
  expect(strFromU8(files['xl/worksheets/sheet1.xml'])).toContain('<c r="A2" t="s">')
  await closeSettings(page)
  await expect(row(page, code).getByText('已提交打印',{exact:true})).toHaveCount(0)
  await batchButton(page).click()
  await expect(row(page, code)).toContainText('已提交打印')
  const draft = await request.get(demo + '/api/label-print/drafts/DRAFT-01/items')
  expect((await draft.json()).items.find(item => item.code === code).prints).toBe(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
  const response = await request.get(demo + '/api/label-print/jobs')
  expect((await response.json()).items.map(item => item.code)).not.toContain(code)
})

test('Bluetooth interruption records accepted items and leaves the remaining items available to reprint', async ({ page, demo }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'bluetooth', { value: {
      getDevices: async () => localStorage.getItem('muchen-label-print.dp26.deviceId')
        ? [{ id: 'fixture', name: 'DP26 test', gatt: { disconnect() {} } }] : [],
    } })
  })
  await page.route('**/assets/index.esm-*.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: `
      let connected = false
      let commits = 0
      const cache = new Map()
      export const LPA_Result = { OK: 0 }
      export class LPAPI {
        static getInstance() { return new LPAPI() }
        Printer = { getBLEManager: () => ({ adapter: { mDeviceMap: cache } }) }
        async requestDevice() {
          return { statusCode: 0, resultInfo: [{ name: 'DP26 test', deviceId: 'fixture' }] }
        }
        async openPrinter({ deviceId, tryTimes }) {
          if (tryTimes === 1 && !cache.has(deviceId)) return { statusCode: 1, errMsg: 'not authorized' }
          connected = true
          return { statusCode: 0 }
        }
        async closePrinter() { connected = false; return { statusCode: 0 } }
        isPrinterOpened() { return connected }
        getPrinterWidthMM() { return 48 }
        startJob() { return true }
        drawText() { return true }
        drawImage() { return true }
        async commitJob() { return ++commits === 2 ? { statusCode: 1, errMsg: '测试断纸' } : { statusCode: 0 } }
        stopPrint() {}
        abortJob() {}
      }
    `,
  }))
  await page.goto(demo)
  await mark(page, first).check()
  await mark(page, second).check()
  await mark(page, third).check()
  await openSettings(page)
  await page.getByRole('button', { name: '连接 DP26' }).click()
  await expect(settingsDialog(page).getByRole('status')).toContainText('已连接 DP26 test')
  await closeSettings(page)
  await batchButton(page).click()
  await expect(page.getByText(/蓝牙打印中断，已发送 1 件/)).toBeVisible()
  await expect(row(page, first)).toContainText('已提交打印')
  await expect(row(page, second).getByText('已提交打印',{exact:true})).toHaveCount(0)
  await expect(row(page, third).getByText('已提交打印',{exact:true})).toHaveCount(0)
  await expect(mark(page, second)).toBeChecked()
  await expect(mark(page, third)).toBeChecked()
  await batchButton(page).click()
  await expect(page.getByText('已提交打印')).toHaveCount(3)
  await page.reload()
  await openSettings(page)
  await expect(settingsDialog(page).getByRole('status')).toContainText('已连接 DP26 test')
  await closeSettings(page)
})

const mediaBox = (w,h) => '/MediaBox [0 0 ' + (w*72/25.4).toFixed(9) + ' ' + (h*72/25.4).toFixed(9) + ']'
function pdfImage(bytes) {
  const buffer = Buffer.from(bytes)
  const header = buffer.toString('latin1').match(/\/Subtype \/Image \/Width (\d+) \/Height (\d+) \/ColorSpace \/DeviceGray \/BitsPerComponent 8 \/Interpolate false \/Filter \/FlateDecode \/Length (\d+) >>\nstream\n/)
  expect(header).not.toBeNull()
  const [, w, h, length] = header.map(Number)
  const start = header.index + header[0].length
  const pixels = unzlibSync(buffer.subarray(start,start+length))
  expect(pixels).toHaveLength(w*h)
  return {width:w,height:h, crop(x,y,width,height) {
    return {width,height,pixels:Array.from({length:width*height},(_,i)=>pixels[(y+Math.floor(i/width))*w+x+i%width])}
  }}
}

async function mockIOS(page, canvas = false) {
  await page.addInitScript(canvas => {
    Object.defineProperty(navigator, 'userAgent', {value:'iPhone'})
    Object.defineProperty(navigator, 'bluetooth', {value:undefined})
    window.sharedCalls = 0
    Object.defineProperty(navigator, 'canShare', {value:()=>false})
    Object.defineProperty(navigator, 'share', {value:()=>{window.sharedCalls++}})
    window.labelOpens = []
    window.labelPdfFiles = []
    const post = ServiceWorker.prototype.postMessage
    ServiceWorker.prototype.postMessage = function (value,...args) {
      if (value?.type === 'muchen:native-label-pdf') {
        window.labelPdfFiles.push({id:value.id, file:value.file})
      }
      return post.call(this,value,...args)
    }
    const open=window.open.bind(window)
    window.open=(url,...args)=>{ window.labelOpens.push({ url:String(url), active:navigator.userActivation.isActive }); return open(url,...args) }
    if (canvas) {
      window.drawnText=[]
      const fill=CanvasRenderingContext2D.prototype.fillText
      CanvasRenderingContext2D.prototype.fillText=function(text,...args){
        window.drawnText.push(text); return fill.call(this,text,...args)
      }
    }
  }, canvas)
}
const localLabelPdf = /\/assets\/_local-label-pdf\/[^/]+\/[^/]+\.pdf$/
async function openNativePDF(page, click) {
  const opens=await page.evaluate(()=>window.labelOpens.length)
  const response=page.context().waitForEvent('response',{predicate:r=>localLabelPdf.test(new URL(r.url()).pathname)})
  await click()
  const result=await response
  expect(await page.evaluate(()=>window.labelOpens.slice(-1))).toEqual([{url:'about:blank',active:true}])
  expect(await page.evaluate(()=>window.labelOpens.length)).toBe(opens+1)
  expect(result.request().isNavigationRequest()).toBe(true)
  expect(result.status()).toBe(200)
  const basename=decodeURIComponent(new URL(result.url()).pathname.split('/').at(-1))
  expect(basename).toMatch(/^.+-\d{4}-\d{6}(?:-[2-9]\d*|-[1-9]\d+)?\.pdf$/i)
  expect(result.headers()['content-type']).toContain('application/pdf')
  expect(result.headers()['cache-control']).toContain('no-store')
  expect(result.headers()['content-disposition']).toMatch(/^inline\b/i)
  const bytes=await result.body().catch(async()=>{
    // Chromium PDF viewer can discard the response buffer after committing navigation.
    // This is the same File consumed by the real intercepted navigation, linked by URL ID.
    const id=new URL(result.url()).pathname.split('/').at(-2)
    return Buffer.from(await page.evaluate(async id=>{
      const file=window.labelPdfFiles.find(entry=>entry.id===id)?.file
      if(!file) throw new Error('Could not match real PDF navigation to its registered File')
      return Array.from(new Uint8Array(await file.arrayBuffer()))
    },id))
  })
  expect(bytes.subarray(0,8).toString()).toBe('%PDF-1.4')
  await expect(page.getByRole('dialog',{name:/微打 PDF|确认打印/})).toHaveCount(0)
  expect(await page.evaluate(()=>window.sharedCalls)).toBe(0)
  return { bytes, url:result.url() }
}

test('iOS current order opens real PDF on one batch tap and does not register', async ({page,demo})=>{
  await mockIOS(page)
  let registrations=0
  await page.route('**/api/label-print/confirm',route=>{registrations++;return route.abort()})
  await page.setViewportSize({width:390,height:844})
  await page.goto(demo+'/?orderId=BATCH-01')
  await expect(mark(page,first)).toBeChecked()
  await emptySelection(page)
  await expect(mark(page,first)).not.toBeChecked()
  await openSettings(page)
  await expect(page.getByRole('link',{name:'用 Bluefy 打印'})).toHaveAttribute('href',/^bluefy:\/\/open/)
  await settingsDialog(page).getByRole('button',{name:'刷新标签',exact:true}).click()
  await expect(mark(page,first)).not.toBeChecked()
  await mark(page,first).check()
  await mark(page,second).check()
  await page.getByRole('button',{name:'增加份数'}).click()
  const output=await openNativePDF(page,()=>batchButton(page).click())
  const bytes=output.bytes
  expect(bytes.toString('latin1')).toContain(mediaBox(40,30))
  expect(bytes.toString('latin1')).toContain('/Count 4 ')
  expect((bytes.toString('latin1').match(/\/Subtype \/Image/g)??[])).toHaveLength(2)
  expect(decode(pdfImage(bytes).crop(0,128,320,92))).toBe(first)
  if(process.env.LABEL_PDF_EVIDENCE) await writeFile(process.env.LABEL_PDF_EVIDENCE+'/parts.pdf',bytes)
  const reprint=await openNativePDF(page,()=>row(page,first).locator('.xPrintOne').click())
  expect(reprint.url).not.toBe(output.url)
  expect(reprint.bytes.toString('latin1')).toContain('/Count 2 ')
  expect(registrations).toBe(0)
})

test('iOS exact previously printed item is checked; global list starts unchecked',async({page,demo})=>{
  await mockIOS(page)
  let registrations=0
  await page.route('**/api/label-print/confirm',route=>{registrations++;return route.abort()})
  await page.route('**/api/label-print/jobs?**',route=>route.fulfill({json:{items:[
    {id:'sample-1',code:first,model:'iPhone 15',part:'显示组件',grade:'A级',price:20,prints:3,status:'在库'}
  ]}}))
  await page.goto(demo+'/?unitId=sample-1')
  await expect(mark(page,first)).toBeChecked()
  await openNativePDF(page,()=>batchButton(page).click())
  await page.goto(demo+'/')
  await expect(mark(page,first)).not.toBeChecked()
  expect(registrations).toBe(0)
})

test('Parts iframe prints the exact whole device and retries a typed receipt without a second print', async ({ page, demo }) => {
  const id = 'RX-1002'
  const jobs = []
  const attempts = []
  let popupCount = 0
  let printed = false
  await captureSystemPrint(page)
  await page.addInitScript(() => {
    const open = window.open.bind(window)
    window.open = (...args) => {
      const popup = open(...args); const print = popup.print
      popup.print = () => {
        print()
        const label = popup.document.querySelector('.label-preview')
        window.printLabelSize = [label.style.getPropertyValue('--label-width'), label.style.getPropertyValue('--label-height')]
        window.printCondition = label.querySelector('.label-grade').textContent
        window.printCodes = [label.querySelector('.label-barcode').getAttribute('aria-label'), label.querySelector('.label-qr').getAttribute('aria-label')]
      }
      return popup
    }
  })
  page.on('popup', () => { popupCount++ })
  await page.route('**/host-whole-label', route => route.fulfill({ contentType: 'text/html', body: `
    <script>
      window.ready = []
      window.addEventListener('message', e => {
        if (e.origin === location.origin && e.source === document.querySelector('iframe').contentWindow) ready.push(e.data)
      })
    </script>
    <iframe title="整机标签工作台" src="/?source=parts&intakeId=${id}&unitId=__parts_whole_device__"></iframe>
  ` }))
  await page.route('**/api/session', route => route.fulfill({ json: { user: { id: 17, username: 'label-test' } } }))
  await page.route('**/api/label-print/jobs?**', route => {
    jobs.push(Object.fromEntries(new URL(route.request().url()).searchParams))
    return route.fulfill({ json: { items: [{ kind: 'device', id, code: id, model: 'iPhone 15 Pro',
      spec: '256 GB · 原色', capacity: '256 GB', color: '原色', country: '国行', conditionMark: '靓机', imei: '123456789012345', idLocked: false, prints: printed ? 1 : 0, status: '待拆解' }] } })
  })
  await page.route('**/api/label-print/confirm', route => {
    attempts.push(route.request().postDataJSON())
    if (attempts.length < 3) return route.fulfill({ status: 503, json: { error: { message: '演示：登记暂不可用' } } })
    printed = true
    return route.fulfill({ json: { result: { count: 1 } } })
  })
  await page.goto(demo + '/host-whole-label')
  const frame = page.frameLocator('iframe')
  await expect(frame.getByRole('heading', { name: '整机标签打印' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.ready)).toContainEqual({ type: 'muchen-label-print:intake-ready', intakeId: id, labelVersion: 3 })
  await expect(frame.getByRole('list', { name: '可打印整机' }).getByRole('listitem')).toHaveCount(1)
  await expect(frame.locator('.label-preview .label-qr')).toHaveAttribute('aria-label','来件号 '+id+' 二维码')
  await openSettings(frame)
  await expect(frame.getByLabel('纸宽（mm）')).toHaveValue('40')
  await expect(frame.getByLabel('纸高（mm）')).toHaveValue('40')
  await expect(frame.locator('.label-preview .label-model')).toHaveText('iPhone 15 Pro')
  await expect(frame.locator('.label-preview .label-capacity')).toHaveText('256 GB')
  await expect(frame.locator('.label-preview .label-country')).toHaveText('国行')
  await expect(frame.locator('.label-preview')).not.toContainText('原色')
  await expect(frame.locator('.label-preview .label-grade')).toHaveText('靓机')
  await expect(frame.locator('.label-preview .label-imei')).toHaveText('123456789012345')
  await expect(frame.locator('.label-preview .label-id-lock')).toHaveText('ID:关闭')
  await expect(frame.locator('.label-preview')).not.toContainText(/[¥￥]/)
  const offsets = () => frame.locator('.label-preview').evaluate(el => {
    const number = el.querySelector('.label-imei').getBoundingClientRect()
    const barcode = el.querySelector('.label-barcode').getBoundingClientRect()
    const qr = el.querySelector('.label-qr').getBoundingClientRect()
    const model = el.querySelector('.label-model').getBoundingClientRect()
    const details = el.querySelector('.label-grade').getBoundingClientRect()
    const label = el.getBoundingClientRect()
    return { numberBelowBarcode: number.top >= barcode.bottom, modelAboveBarcode: model.bottom <= barcode.top,
      numberClearOfQr: qr.top - number.bottom > label.height * .0075,
      qrRightOfDetails: qr.left > details.right, qrInside: qr.right <= label.right && qr.bottom <= label.bottom }
  })
  for (const width of ['40', '54']) {
    await frame.getByLabel('纸宽（mm）').fill(width)
    await expect.poll(offsets).toEqual({numberBelowBarcode:true,modelAboveBarcode:true,numberClearOfQr:true,qrRightOfDetails:true,qrInside:true})
  }
  const printedInside = await frame.locator('.label-imei').evaluate(el => {
    const range = document.createRange(); range.selectNodeContents(el)
    const text = range.getBoundingClientRect(); const box = el.getBoundingClientRect()
    return text.left >= box.left && text.right <= box.right && text.height <= box.height
  })
  expect(printedInside).toBeTruthy()
  await frame.getByLabel('纸宽（mm）').fill('39')
  await frame.getByLabel('纸高（mm）').fill('30')
  await expect(frame.getByText(/整机标签纸至少为 40 × 40 mm/)).toBeVisible()
  await expect(frame.locator('.xPrintOne')).toBeDisabled()
  await expect(frame.getByRole('button', { name: '导出微打 Excel' })).toHaveCount(0)
  await frame.getByLabel('纸宽（mm）').fill('40')
  await frame.getByLabel('纸高（mm）').fill('40')
  await closeSettings(frame)
  await expect(frame.locator('.label-barcode rect').nth(8)).toBeVisible()
  await frame.getByRole('button', { name: '打印 整机 ' + id }).click()
  await expect(frame.getByText('演示：登记暂不可用')).toBeVisible()
  await frame.getByRole('button', { name: '重试登记' }).click()
  await expect(frame.getByText('已提交打印', { exact: true })).toBeVisible()
  expect(popupCount).toBe(1)
  expect(await page.frame({url:/source=parts/}).evaluate(() => window.printLabelSize)).toEqual(['40mm','40mm'])
  expect(await page.frame({url:/source=parts/}).evaluate(() => window.printCondition)).toBe('靓机')
  expect(await page.frame({url:/source=parts/}).evaluate(() => window.printCodes)).toEqual(['设备编号 123456789012345 条形码','来件号 RX-1002 二维码'])
  expect(attempts).toHaveLength(3)
  expect(attempts[0]).toEqual({ kind: 'device', requestId: expect.any(String), intakeId: id, code: id })
  expect(attempts[1]).toEqual(attempts[0])
  expect(attempts[2]).toEqual(attempts[0])
  expect(jobs.length).toBeGreaterThan(0)
  expect(jobs.every(q => Object.keys(q).length === 1 && q.intakeId === id)).toBeTruthy()
})

test('Parts whole-device scope refuses mixed targets and an unexpected stock-unit response', async ({ page, demo }) => {
  let jobs = 0
  await page.route('**/api/session', route => route.fulfill({ json: { user: { id: 17, username: 'label-test' } } }))
  await page.route('**/api/label-print/jobs?**', route => {
    jobs++
    return route.fulfill({ json: { items: [{ id: 'unit-1', code: '000001000001', model: '同名型号',
      part: '显示组件', grade: 'A级', price: 20, prints: 0, status: '在库' }] } })
  })
  await page.goto(demo + '/?source=parts&intakeId=RX-1002&unitId=unit-1')
  await expect(page.getByText(/不能和其他打印范围合用/)).toBeVisible()
  expect(jobs).toBe(0)
  await page.goto(demo + '/?source=parts&intakeId=RX-1002')
  await expect(page.getByText(/来件号不匹配，已停止打印/)).toBeVisible()
  await expect(page.locator('.label-barcode')).toHaveCount(0)
  expect(jobs).toBe(1)
})

for (const [identifierName, wholeIdentifier, expectedIdentifier] of [
  ['IMEI', {imei:'123456789012345',serial:null}, '123456789012345'],
  ['serial', {imei:null,serial:'QATESTRA10'}, 'QATESTRA10'],
  ['numeric serial', {imei:null,serial:'8462751930'}, '8462751930'],
]) test('whole-device native PDF retains the registered ' + identifierName + ' and lock state', async ({ page, demo }) => {
  const id = 'RX-1002'
  await mockIOS(page,true)
  await page.route('**/api/session', route => route.fulfill({ json: { user: { id: 17, username: 'label-test' } } }))
  await page.route('**/api/label-print/jobs?**', route => route.fulfill({ json: { items: [
    { kind: 'device', id, code: id, model: 'iPhone 15 Pro', spec: '128 GB · 黑色', capacity: '128 GB', color: '黑色', country: '美版', conditionMark: '小花',
      ...wholeIdentifier, idLocked: true, prints: 0, status: '待拆解' },
  ] } }))
  let registrations = 0
  await page.route('**/api/label-print/confirm', route => { registrations++; return route.abort() })
  await page.goto(demo + '/?source=parts&intakeId=' + id)
  await expect(page.locator('.label-preview .label-imei')).toHaveText(expectedIdentifier)
  const {bytes}=await openNativePDF(page,()=>batchButton(page).click())
  expect(await page.evaluate(()=>window.drawnText)).toEqual(expect.arrayContaining(['128 GB','美版','小花',expectedIdentifier,'ID:开启']))
  expect(await page.evaluate(()=>window.drawnText)).not.toContain('黑色')
  expect(bytes.toString('latin1')).toContain(mediaBox(40,40))
  const raster = pdfImage(bytes)
  expect([raster.width,raster.height]).toEqual([320,320])
  const barcode = raster.crop(0,68,320,43)
  expect(decode(barcode, identifierName === 'serial' ? 'CODE93' : 'CODE128')).toBe(expectedIdentifier)
  expectThermalMinimum(barcode)
  expect(decode(raster.crop(142,144,176,176),true)).toBe(id)
  if (process.env.LABEL_PDF_EVIDENCE) {
    await writeFile(process.env.LABEL_PDF_EVIDENCE + '/device-' + identifierName.replace(' ', '-') + '.pdf', bytes)
  }
  expect(registrations).toBe(0)
})

for (const [mode,serial,printable] of [
  ['missing identifier',null,false],
  ['registered serial','QAB2C6LZ5G',true],
  ['borderline 12-character serial','QAB2C6LZ5GY8',false],
  ['too long','QAABCDEFGHJKLMNOPQRSTUVWXYZ12345678TEST',false],
  ['unsupported Unicode','测试序列号QA',false],
]) test('whole-device DP26 emits expected graphics: ' + mode, async ({ page, demo }) => {
  const id = 'RX-1002'
  const hold=mode==='registered serial'
  await page.addInitScript(hold => {
    Object.defineProperty(navigator, 'bluetooth', { value: { getDevices: async () => [] } })
    window.dp26Rows = []; window.dp26Graphics = []; window.dp26Jobs=0; window.holdDp26=hold
  },hold)
  await page.route('**/assets/index.esm-*.js', route => route.fulfill({ contentType: 'text/javascript', body: `
    let connected=false;
    export const LPA_Result={OK:0};
    export class LPAPI {
      static getInstance(){return new LPAPI()}
      async requestDevice(){return {statusCode:0,resultInfo:[{name:'DP26 fixture',deviceId:'fixture'}]}}
      async openPrinter(){connected=true;return {statusCode:0}}
      isPrinterOpened(){return connected}
      getPrinterWidthMM(){return 48}
      startJob(paper){window.dp26Jobs++;window.dp26Paper=paper;return true}
      drawText(row){window.dp26Rows.push(row);return true}
      drawImage({image,x,y,height:heightMm}){
        const {width,height}=image
        const pixels=image.getContext('2d').getImageData(0,0,width,height).data.filter((_,i)=>i%4===0)
        window.dp26Graphics.push({width,height,x,y,heightMm,pixels:Array.from(pixels)})
        return true
      }
      async commitJob(){if(window.holdDp26)await new Promise(done=>{window.finishDp26Job=done});return {statusCode:0}}
      stopPrint(){}
      abortJob(){}
    }
  ` }))
  await page.route('**/api/session', route => route.fulfill({ json: { user: { id: 17, username: 'label-test' } } }))
  let sent = 0
  await page.route('**/api/label-print/jobs?**', route => route.fulfill({ json: { items: [
    { kind: 'device', id, code: id, model: 'iPhone 15 Pro', spec: '', conditionMark: null, imei: null,
      serial, idLocked: null, prints: sent, status: '待拆解' },
  ] } }))
  await page.route('**/api/label-print/confirm', route => {
    expect(route.request().postDataJSON()).toMatchObject({ kind: 'device', intakeId: id, code: id })
    sent++
    return route.fulfill({ json: { result: { count: 1 } } })
  })
  await page.goto(demo + '/?source=parts&intakeId=' + id)
  await openSettings(page)
  await page.getByRole('button', { name: '连接 DP26' }).click()
  await expect(settingsDialog(page).getByRole('status')).toContainText('已连接 DP26 fixture')
  await closeSettings(page)
  const output=hold?batchButton(page):page.getByRole('button', { name: '打印 整机 ' + id })
  await expect(output).toBeEnabled()
  await output.click()
  await expect(page.getByRole('dialog',{name:'确认打印',exact:true})).toHaveCount(0)
  if(hold){
    await page.waitForFunction(()=>typeof window.finishDp26Job==='function')
    await expect(output).toBeDisabled()
    await output.dispatchEvent('click')
    expect(await page.evaluate(()=>window.dp26Jobs)).toBe(1)
    expect(sent).toBe(0)
    await page.evaluate(()=>window.finishDp26Job())
  }
  await expect(page.getByText('已提交打印', { exact: true })).toBeVisible()
  const result = await page.evaluate(() => ({rows:window.dp26Rows,graphics:window.dp26Graphics,paper:window.dp26Paper}))
  expect(result.paper).toMatchObject({width:40,height:40})
  expect(result.rows.map(row => row.text)).toEqual(expect.arrayContaining(['容量未登记', '国别未登记', '成色未登记', 'ID:未登记', serial || '串号／序列号未登记']))
  expect(result.rows.map(row => row.text)).not.toContain(id)
  expect(result.rows.every(row => row.y + row.height <= 40)).toBeTruthy()
  expect(result.graphics).toHaveLength(printable ? 2 : 1)
  expect(decode(result.graphics.at(-1),true)).toBe(id)
  const idRow = result.rows.find(row => row.text === (serial || '串号／序列号未登记'))
  const qr = result.graphics.at(-1)
  expect(qr.y - (idRow.y + idRow.height)).toBeGreaterThanOrEqual(.3)
  expect(qr.y + qr.heightMm).toBeLessThanOrEqual(40)
  if (printable) {
    expect(decode(result.graphics[0], 'CODE93')).toBe(serial)
    expectThermalMinimum(result.graphics[0])
  }
  else {
    await expect(page.locator('.label-preview .label-barcode')).toHaveCount(0)
    await expect(page.locator('.label-preview .label-barcode-note')).toHaveText(serial ? '设备编号无法生成条形码' : '未生成条形码')
  }
  expect(sent).toBe(1)
})

test.describe('opt-in label activity', () => {
  test.use({ activityExperiment: true })
  test('a lost registration response and retry leave one timeline note after reload', async ({ page, demo }) => {
    await captureSystemPrint(page)
    let attempts = 0
    await page.route('**/api/label-print/confirm', async route => {
      if (++attempts === 1) {
        expect((await route.fetch()).ok()).toBeTruthy()
        await route.abort()
      } else await route.continue()
    })
    await page.goto(demo + '/?unitId=sample-1')
    const timeline = page.getByRole('region', { name: '打印活动' })
    await expect(timeline.getByText('暂无打印登记。')).toBeVisible()
    await row(page, first).getByRole('button', { name: /^打印 / }).click()
    await expect(timeline.getByRole('listitem')).toHaveCount(1)
    await expect(timeline.getByRole('listitem')).toContainText('标签已提交并登记 · 1 件')
    await expect(timeline).not.toContainText(first)
    expect(attempts).toBe(2)
    await page.reload()
    await expect(timeline.getByRole('listitem')).toHaveCount(1)
    await expect(timeline).toContainText('不代表实际出纸')
  })
})

test('unified host keeps authenticated pagination, search and output selection within actual scope', async ({ page, demo }) => {
  await mockIOS(page)
  const jobs = [], receipts = []
  const front = [
    {id:'u1',code:first,model:'测试机型',part:'屏幕',grade:'A',price:0,prints:0,status:'在库'},
    {id:'u2',code:second,model:'测试机型',part:'后置摄像头',grade:'B',price:20,prints:0,status:'在库'},
  ]
  const next = [{id:'u3',code:third,model:'测试机型',part:'中框',grade:'A',price:15,prints:0,status:'在库'}]
  await page.addInitScript(()=>{
    localStorage.setItem('ump_user', JSON.stringify({id:73}))
    localStorage.setItem('ump_access_token','mock-local-test-access')
  })
  await page.route('**/api/v1/auth/me',route=>{
    expect(route.request().headers().authorization).toBe('Bearer mock-local-test-access')
    return route.fulfill({json:{data:{id:73}}})
  })
  await page.route('**/api/label-print/jobs?**',route=>{
    const q = new URL(route.request().url()).searchParams
    jobs.push(Object.fromEntries(q))
    expect(route.request().headers().authorization).toBe('Bearer mock-local-test-access')
    expect(route.request().headers()['x-ump-print-actor']).toBe('73')
    const pageNo = Number(q.get('page') ?? 1)
    const items = q.has('q') ? [...front,...next].filter(i=>i.code===q.get('q')) : pageNo===2 ? next : front
    return route.fulfill({json:{items,page:pageNo,pageSize:2,total:q.has('q') ? items.length : 3}})
  })
  await page.route('**/api/label-print/confirm',route=>{
    receipts.push(route.request().postDataJSON()); return route.abort()
  })
  await page.goto(demo+'/?source=platform')
  await expect(row(page,first)).toContainText('¥0.00')
  await expect(page.locator('.xTabs [aria-current=true]')).toHaveText('全部配件')
  await expect(page.locator('.xTabs button')).toHaveCount(0)
  await expect(mark(page,first)).not.toBeChecked()
  await mark(page,first).check()
  await mark(page,first).uncheck()
  await page.getByRole('button',{name:'下一页',exact:true}).click()
  await expect(row(page,third)).toBeVisible()
  await expect(row(page,first)).toHaveCount(0)
  await page.getByRole('searchbox').fill(first)
  await expect(row(page,first)).toBeVisible() // debounced search does not need Enter
  await expect(row(page,third)).toHaveCount(0)
  expect(jobs.some(q=>q.page==='2')).toBeTruthy()
  expect(jobs.at(-1)).toEqual({q:first,page:'1'})
  await expect(mark(page,first)).not.toBeChecked()
  await mark(page,first).check()
  const {bytes}=await openNativePDF(page,()=>batchButton(page).click())
  expect(decode(pdfImage(bytes).crop(0,128,320,92))).toBe(first)
  expect(receipts).toEqual([])
})

for (const mode of ['parts-host','unmatched-host','object-host','object-cancel','object-stale','platform-fallback','multiple-unremembered','remembered','disconnected-top','disconnected-modal','cancel','unsupported']) test('DP26 workbench connection: '+mode, async ({page,demo})=>{
  const receipts=[]
  await page.addInitScript(({mode})=>{
    localStorage.setItem('muchen-label-print.method','bluetooth')
    if(mode==='remembered'||mode.startsWith('disconnected-'))localStorage.setItem('muchen-label-print.dp26.deviceId','fixture-B')
    localStorage.setItem('ump_user',JSON.stringify({id:73}))
    localStorage.setItem('ump_access_token','mock-local-test-access')
    window.dp26Requests=[];window.dp26Opened=[];window.dp26Output=0;window.dp26Closed=0
    const device=id=>({id,name:'DP26 '+id,gatt:{connected:false,connect(){},disconnect(){}}})
    window.dp26TestMode=mode
    if(mode==='object-host')Object.defineProperty(crypto,'randomUUID',{value:undefined});
    Object.defineProperty(navigator,'bluetooth',{value:mode==='unsupported'?undefined:{
      ...(mode.startsWith('object-')?{}:{getDevices:async()=>mode==='remembered'||mode==='multiple-unremembered'||mode.startsWith('disconnected-')?[device('fixture-A'),device('fixture-B')]:
        localStorage.getItem('dp26-test-grant')?[device('fixture-A'),device('fixture-B')]:[]}),
      requestDevice:options=>{
        window.dp26Requests.push({active:navigator.userActivation.isActive,stack:window.dp26HostClick===true,options})
        if(mode==='cancel'||mode==='object-cancel')return Promise.reject(new DOMException('Cancelled','NotFoundError'))
        localStorage.setItem('dp26-test-grant','yes')
        return Promise.resolve(device(mode==='unmatched-host'?'fixture-C':'fixture-B'))
      }
    }})
  },{mode})
  const sdk=`
    let connected=false;const cache=new Map();
    export const LPA_Result={OK:0};
    export class LPAPI {
      static getInstance(){return new LPAPI()}
      Printer={getBLEManager:()=>({adapter:{mDeviceMap:cache}})}
      async requestDevice({deviceFound}) {
        const d=await navigator.bluetooth.requestDevice({filters:[{namePrefix:'DP26'}]})
        cache.set(d.id,d);const item={name:d.name,deviceId:d.id};deviceFound?.([item]);return {statusCode:0,resultInfo:[item]}
      }
      async openPrinter({deviceId,tryTimes}){window.dp26Opened.push(deviceId);if(window.dp26TestMode==='object-stale')await new Promise(resolve=>window.dp26ReleaseOpen=resolve);connected=cache.has(deviceId)&&!(window.dp26TestMode.startsWith('disconnected-')&&tryTimes===1);return {statusCode:connected?0:1}}
      async closePrinter(){window.dp26Closed++;connected=false;return {statusCode:0}}
      isPrinterOpened(){return connected}
      getPrinterWidthMM(){return 48}
      startJob(){window.dp26Output++;return true}
    }`
  await page.route('**/assets/index.esm-*.js',route=>route.fulfill({contentType:'text/javascript',body:sdk}))
  await page.route('**/api/session',route=>route.fulfill({json:{user:{id:17,username:'fixture'}}}))
  await page.route('**/api/v1/auth/me',route=>route.fulfill({json:{data:{id:73}}}))
  await page.route('**/api/label-print/jobs?**',route=>route.fulfill({json:{items:(mode==='parts-host'||mode==='unmatched-host'||mode.startsWith('object-'))?[{kind:'device',id:'RX-1002',code:'RX-1002',model:'测试机型',spec:'',conditionMark:null,imei:null,serial:'DEMO123456',idLocked:null,prints:0,status:'待拆解'}]:
    [{id:'u1',code:first,model:'测试机型',part:'屏幕',grade:'A',price:10,prints:0,status:'在库'}],page:1,pageSize:20,total:1}}))
  await page.route('**/api/label-print/confirm',route=>{receipts.push(route.request().url());return route.abort()})
  await page.route('**/dp26-host-fixture',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html><meta charset="utf-8"><button id="launch">打标</button><iframe allow="bluetooth 'self'"></iframe><script>
    const frame=document.querySelector('iframe');let result;
    document.getElementById('launch').onclick=()=>{
      window.dp26HostClick=true;
      result=navigator.bluetooth.requestDevice({filters:[{namePrefix:'DP26'}]}).then(d=>window.dp26TestMode.startsWith('object-')?d:d.id,()=>null);
      window.dp26HostClick=false;
      frame.src='/?source=parts&intakeId=RX-1002&unitId=__parts_whole_device__';
    };
    addEventListener('message',event=>{if(event.origin===location.origin&&event.source===frame.contentWindow&&event.data?.type==='muchen-label-print:dp26-ready')
      result.then(device=>{if(window.dp26TestMode.startsWith('object-')){const child=frame.contentWindow,fn=child.__muchenDp26AcceptDevice,token=event.data.handoffToken;window.handoffResults=[fn(child,token,device),fn(window,'wrong-token',device),fn(window,token,device),fn(window,token,device)]}else frame.contentWindow.postMessage({type:'muchen-label-print:dp26-selected',deviceId:device},location.origin)})});
  </script>`}))
  await page.setViewportSize({width:390,height:844})
  if(mode==='parts-host'||mode==='unmatched-host'||mode.startsWith('object-')){
    await page.goto(demo+'/dp26-host-fixture')
    await page.getByRole('button',{name:'打标'}).click()
    const frame=page.frameLocator('iframe')
    await expect(frame.getByRole("list",{name:"可打印整机"})).toBeVisible()
    if(mode.startsWith('object-')){
      await expect.poll(()=>page.evaluate(()=>window.handoffResults)).toEqual([false,false,true,false]);
      expect(await page.frames()[1].evaluate(()=>typeof navigator.bluetooth.getDevices)).toBe('undefined');
      if(mode==='object-host'||mode==='object-stale')await expect.poll(()=>page.frames()[1].evaluate(()=>window.dp26Opened)).toEqual(['fixture-B']);
      if(mode==='object-stale'){
        await page.frames()[1].evaluate(()=>{dispatchEvent(new PageTransitionEvent('pagehide'));dispatchEvent(new PageTransitionEvent('pageshow'));window.dp26ReleaseOpen()});
        await expect.poll(()=>page.frames()[1].evaluate(()=>window.dp26Closed)).toBe(1);
        await expect(frame.getByRole('dialog',{name:'连接 DP26'})).toBeVisible();
      }else if(mode==='object-cancel')expect(await page.frames()[1].evaluate(()=>window.dp26Opened)).toEqual([]);
    }else if(mode==='unmatched-host'){
      await expect(frame.getByRole('dialog',{name:'连接 DP26'})).toBeVisible()
      await expect(frame.getByRole('dialog',{name:'连接 DP26'}).getByRole('button',{name:'连接 DP26'})).toBeEnabled()
      expect(await page.frames()[1].evaluate(()=>window.dp26Opened)).toEqual([])
    }else await expect.poll(()=>page.frames()[1].evaluate(()=>window.dp26Opened)).toEqual(['fixture-B'])
    expect(await page.evaluate(()=>window.dp26Requests.map(x=>[x.active,x.stack]))).toEqual([[true,true]])
    expect(await page.frames()[1].evaluate(()=>window.dp26Requests)).toEqual([])
    if(mode==='parts-host'||mode==='object-host')await expect(frame.getByRole('dialog',{name:'连接 DP26'})).toHaveCount(0)
  }else{
    await page.goto(demo+'/?source=platform&orderId=ORDER-DEMO')
    await expect(row(page,first)).toBeVisible()
    if(mode==='unsupported'){
      await expect(page.getByRole('dialog',{name:'连接 DP26'})).toHaveCount(0)
      await expect(batchButton(page)).toBeEnabled()
    }else if(mode==='remembered'){
      await expect.poll(()=>page.evaluate(()=>window.dp26Opened)).toEqual(['fixture-B'])
      await expect(page.getByRole('dialog',{name:'连接 DP26'})).toHaveCount(0)
      expect(await page.evaluate(()=>window.dp26Requests)).toEqual([])
    }else if(mode.startsWith('disconnected-')){
      const prompt=page.getByRole('dialog',{name:'连接 DP26'})
      await expect(prompt).toBeVisible()
      await expect.poll(()=>page.evaluate(()=>window.dp26Opened)).toEqual(['fixture-B'])
      await expect(prompt.getByRole('button',{name:'连接 DP26'})).toBeEnabled()
      expect(await page.evaluate(()=>window.dp26Requests)).toEqual([])
      if(mode==='disconnected-top'){
        await prompt.getByRole('button',{name:'稍后连接'}).click()
        await expect(prompt).not.toBeVisible()
        await page.locator('header').getByRole('button',{name:'连接 DP26'}).click()
        await expect(prompt).toHaveCount(0)
      }else await prompt.getByRole('button',{name:'连接 DP26'}).click()
      expect(await page.evaluate(()=>window.dp26Requests.map(x=>x.active))).toEqual([true])
      await expect.poll(()=>page.evaluate(()=>window.dp26Opened)).toEqual(['fixture-B','fixture-B'])
      await expect(prompt).not.toBeVisible()
    }else{
      const prompt=page.getByRole('dialog',{name:'连接 DP26'})
      await expect(prompt).toBeVisible()
      expect(await page.evaluate(()=>window.dp26Opened)).toEqual([])
      await prompt.getByRole('button',{name:'连接 DP26'}).click()
      expect(await page.evaluate(()=>window.dp26Requests.map(x=>x.active))).toEqual([true])
      if(mode==='cancel'){
        await expect(batchButton(page)).toBeDisabled()
        await prompt.getByRole('button',{name:'稍后连接'}).click()
        await expect(prompt).not.toBeVisible()
        expect(await page.evaluate(()=>window.dp26Opened)).toEqual([])
        await expect(batchButton(page)).toBeDisabled()
      }else{
        await expect.poll(()=>page.evaluate(()=>window.dp26Opened)).toEqual(['fixture-B'])
        await expect(prompt).not.toBeVisible()
      }
    }
  }
  expect(receipts).toEqual([])
  for(const frame of page.frames())expect(await frame.evaluate(()=>window.dp26Output||0)).toBe(0)
})
