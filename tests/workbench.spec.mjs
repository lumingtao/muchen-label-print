import { test as base, expect } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'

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

const row = (page, code) => page.locator('.batch-label-row').filter({ hasText: code })
const mark = (page, code) => row(page, code).getByRole('checkbox')
const first = '000001000001'
const second = '000001000002'
const third = '000001000003'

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
  await page.getByRole('checkbox', { name: '全选', exact: true }).uncheck()
  const rangeHeading = page.getByRole('heading', { name: /^打印范围/ })
  await expect(rangeHeading).toHaveText('打印范围 · 已选 0/24 件')
  await mark(page, first).check()
  await mark(page, second).check()
  await expect(rangeHeading).toHaveText('打印范围 · 已选 2/24 件')
  await page.getByLabel('纸宽（mm）').fill('42')
  await page.getByLabel('每件份数').fill('2')
  await page.getByRole('button', { name: '系统批量打印' }).click()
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

test('preview fits its frame and matches the desktop settings height', async ({ page, demo }) => {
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
  const previewCard = page.locator('.label-workbench-preview')
  const controls = page.locator('.label-workbench-controls')
  const left = await previewCard.boundingBox()
  const right = await controls.boundingBox()
  expect(left.y).toBeCloseTo(right.y)
  expect(left.height).toBeCloseTo(right.height)
  await page.getByLabel('纸宽（mm）').fill('54')
  await page.getByLabel('纸高（mm）').fill('20')
  await expectFit(54, 20)
  await page.setViewportSize({ width: 360, height: 760 })
  await expectFit(54, 20)
  const upper = await previewCard.boundingBox()
  const lower = await controls.boundingBox()
  expect(lower.y).toBeGreaterThan(upper.y + upper.height)
  await page.getByLabel('纸宽（mm）').fill('30')
  await page.getByLabel('纸高（mm）').fill('100')
  await expectFit(30, 100)
})

test('row preview and direct print keep the batch selection independent', async ({ page, demo }) => {
  await captureSystemPrint(page)
  await page.setViewportSize({ width: 360, height: 760 })
  await page.goto(demo)
  await mark(page, second).uncheck()
  const preview = row(page, second).getByRole('button', { name: '预览 电源组件 ' + second })
  await preview.focus()
  await preview.press('Enter')
  await expect(preview).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('img', { name: '物料码 ' + second + ' 条形码' })).toBeAttached()
  await expect(mark(page, second)).not.toBeChecked()
  await expect(mark(page, first)).toBeChecked()
  await expect(mark(page, third)).toBeChecked()
  await page.getByLabel('每件份数').fill('2')
  await row(page, second).getByRole('button', { name: '打印 电源组件 ' + second }).click()
  expect(await page.evaluate(() => window.printOutput.codes)).toEqual([second, second])
  await expect(row(page, second)).toContainText('已提交打印')
  await expect(mark(page, second)).not.toBeChecked()
  await expect(mark(page, first)).toBeChecked()
  await expect(mark(page, third)).toBeChecked()
  await expect(row(page, second).getByRole('button', { name: '补打 电源组件 ' + second })).toBeEnabled()
  await expect(page.getByRole('button', { name: '系统批量打印' })).toBeEnabled()
})

test('mobile viewport exports textual codes and automatically records draft printing', async ({ page, demo, request }) => {
  await captureSystemPrint(page)
  await page.setViewportSize({ width: 360, height: 760 })
  await page.goto(demo + '/?draftId=DRAFT-01')
  await page.getByRole('checkbox', { name: '显示组件', exact: true }).check()
  await page.getByRole('button', { name: '分配单件码' }).click()
  await expect(page.locator('.batch-label-row')).toHaveCount(1)
  const code = await page.locator('.batch-label-row code').textContent()
  const downloadReady = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出微打 Excel' }).click()
  const download = await downloadReady
  const files = unzipSync(new Uint8Array(await readFile(await download.path())))
  expect(strFromU8(files['xl/sharedStrings.xml'])).toContain(code)
  expect(strFromU8(files['xl/worksheets/sheet1.xml'])).toContain('<c r="A2" t="s">')
  await expect(row(page, code)).toContainText('未提交打印')
  await page.getByRole('button', { name: '系统打印', exact: true }).click()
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
  await page.getByRole('checkbox', { name: '全选', exact: true }).uncheck()
  await mark(page, first).check()
  await mark(page, second).check()
  await mark(page, third).check()
  await page.getByRole('button', { name: '连接 DP26' }).click()
  await expect(page.getByRole('status')).toContainText('已连接 DP26 test')
  await page.getByRole('button', { name: '蓝牙批量打印' }).click()
  await expect(page.getByText(/蓝牙打印中断，已发送 1 件/)).toBeVisible()
  await expect(row(page, first)).toContainText('已提交打印')
  await expect(row(page, second)).toContainText('未提交打印')
  await expect(row(page, third)).toContainText('未提交打印')
  await expect(mark(page, second)).toBeChecked()
  await expect(mark(page, third)).toBeChecked()
  await page.getByRole('button', { name: '蓝牙批量打印' }).click()
  await expect(page.getByText('已提交打印')).toHaveCount(3)
  await page.reload()
  await expect(page.getByRole('status')).toContainText('已连接 DP26 test')
})

test('iOS branch keeps the Bluefy link and prepares a single PNG share without registering a print', async ({ page, demo }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'iPhone' })
    Object.defineProperty(navigator, 'bluetooth', { value: undefined })
    Object.defineProperty(navigator, 'canShare', { value: ({ files }) => files.length === 1 })
    Object.defineProperty(navigator, 'share', { value: async ({ files }) => {
      const [file] = files
      window.sharedFile = { name: file.name, type: file.type, size: file.size }
    } })
  })
  await page.goto(demo + '/?unitId=sample-1')
  await expect(page.getByRole('link', { name: '用 Bluefy 打印' })).toHaveAttribute('href', /^bluefy:\/\/open/)
  await page.getByRole('button', { name: '分享到微打' }).click()
  expect(await page.evaluate(() => window.sharedFile)).toMatchObject({ name: 'DP26-' + first + '.png', type: 'image/png', size: expect.any(Number) })
  await expect(page.getByRole('button', { name: '分享到微打' })).toBeEnabled()
  await expect(page.getByRole('button', { name: '确认已出标' })).toHaveCount(0)
  await expect(row(page, first)).toContainText('未提交打印')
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
