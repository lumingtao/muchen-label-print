import { drawOrderQr } from './label-qr'
import { useEffect, useSyncExternalStore } from 'react'
import type { LPAPI } from 'lpapi-ble'
import { dotsPerMillimeter as dots, drawBarcodeBars } from './label-barcode'
import { labelLayout, type LabelFields, type LabelSize } from './label-layout'

type Sdk = typeof import('lpapi-ble')
type Device = { name: string; maxWidth: number }
type PrinterChoice = { name: string; deviceId: string }
export type AuthorizedDevice = { id: string; name?: string; gatt?: { disconnect(): void } }
type HostSelection = { deviceId: string; device?: AuthorizedDevice }
type Connection = { ready: boolean; device?: Device; busy?: 'connect' | 'disconnect' | 'print' }
export type BluetoothPrintResult = { accepted: number; uncertain?: LabelFields; error?: string }

let sdk: Sdk | undefined
let loading: Promise<Sdk> | undefined
let printer: LPAPI | undefined
let connection: Connection = { ready: false }
let lastPrinter: PrinterChoice | undefined
let activeSessions = 0
let reconnectRequested = false
let authorizedSelection: HostSelection | undefined
let sessionGeneration = 0
let connectingDevice: AuthorizedDevice | undefined
let handedOffDevice: AuthorizedDevice | undefined
const printerKey = 'muchen-label-print.dp26.deviceId'
const listeners = new Set<() => void>()

function update(next: Partial<Connection>) {
  connection = { ...connection, ...next }
  for (const listener of listeners) listener()
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useDp26Connection() {
  return useSyncExternalStore(subscribe, () => connection)
}

export function useDp26Session(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    let active = false
    function enter() {
      if (active) return
      active = true
      activeSessions++
      reconnectRequested = true
      reconcileConnection()
    }
    function leave() {
      if (!active) return
      active = false
      if (--activeSessions === 0) {
        sessionGeneration++
        reconnectRequested = false
        authorizedSelection = undefined
        if (connection.busy === 'connect') connectingDevice?.gatt?.disconnect()
        reconcileConnection()
      }
    }
    function leavePage() {
      if (active && activeSessions === 1 && !connection.busy && printer && lastPrinter) {
        // A page kept in the back/forward cache can freeze before SDK cleanup completes.
        sdkDeviceCache(printer)?.get(lastPrinter.deviceId)?.gatt?.disconnect()
      }
      leave()
    }
    enter()
    window.addEventListener('pagehide', leavePage)
    window.addEventListener('pageshow', enter)
    return () => {
      window.removeEventListener('pagehide', leavePage)
      window.removeEventListener('pageshow', enter)
      leave()
    }
  }, [enabled])
}

function reconcileConnection() {
  if (!sdk || connection.busy) return
  if (activeSessions === 0) {
    if (connection.device) void disconnectDp26().catch(() => undefined)
  } else if (authorizedSelection) {
    const selected = authorizedSelection
    if (connection.device && lastPrinter?.deviceId !== selected.deviceId) {
      authorizedSelection = undefined
      reconnectRequested = false
      const generation = sessionGeneration
      void disconnectDp26().then(() => {
        if (activeSessions && generation === sessionGeneration && !connection.device && !authorizedSelection) {
          authorizedSelection = selected
          reconcileConnection()
        }
      }).catch(() => undefined)
      return
    }
    authorizedSelection = undefined
    reconnectRequested = false
    if (!connection.device) void connectDp26(false, selected.deviceId, selected.device).catch(() => undefined)
  } else if (reconnectRequested) {
    reconnectRequested = false
    if (!connection.device) void connectDp26(false).catch(() => undefined)
  }
}

/** A same-origin host may hand off an ID selected in its real click handler.
 * The browser grant is still looked up here; an ID alone never grants permission. */
export function acceptDp26HostSelection(deviceId: string) {
  if (!activeSessions || typeof deviceId !== 'string' || !deviceId || deviceId.length > 256) return
  authorizedSelection = {deviceId}
  reconcileConnection()
}

/** The parent already received this same-origin BluetoothDevice from its chooser. */
export function acceptDp26HostDevice(device: AuthorizedDevice): boolean {
  // Cross-realm native objects need structural checks, not instanceof.
  if (!activeSessions || !device || typeof device.id !== 'string' || !device.id || device.id.length > 256 ||
      typeof device.name !== 'string' || !/^DP26/i.test(device.name) ||
      typeof device.gatt?.disconnect !== 'function' ||
      typeof (device.gatt as {connect?: unknown}).connect !== 'function') return false
  authorizedSelection = {deviceId: device.id, device}
  reconcileConnection()
  return true
}

export function bluetoothAvailable() {
  return window.isSecureContext && 'bluetooth' in navigator && !!navigator.bluetooth
}

export function prepareDp26() {
  loading ??= import('lpapi-ble').then(module => {
    sdk = module
    update({ ready: true })
    reconcileConnection()
    return module
  }).catch(error => {
    loading = undefined
    throw error
  })
  return loading
}

function sdkDeviceCache(api: LPAPI) {
  // lpapi-ble 1.8.261015 clears this cache and returns [] from its getDevices().
  // Register only devices the browser has already granted this origin.
  const manager = api.Printer?.getBLEManager?.(true) as
    { adapter?: { mDeviceMap?: Map<string, AuthorizedDevice> } } | undefined
  const cache = manager?.adapter?.mDeviceMap
  return cache instanceof Map ? cache : undefined
}

function releaseHandedOffDevice(api: LPAPI) {
  const device = handedOffDevice
  if (!device) return
  const cache = sdkDeviceCache(api)
  if (cache?.get(device.id) === device) cache.delete(device.id)
  handedOffDevice = undefined
}

async function rememberedPrinter(cache: Map<string, AuthorizedDevice> | undefined, explicitId?: string): Promise<PrinterChoice | undefined> {
  if (!cache) return
  const { bluetooth } = navigator as Navigator & { bluetooth?: { getDevices?: () => Promise<AuthorizedDevice[]> } }
  const authorized = (await bluetooth?.getDevices?.() ?? []).filter(device => device.gatt && /^DP26/i.test(device.name ?? ''))
  let savedId: string | null = null
  try { savedId = localStorage.getItem(printerKey) } catch { /* The browser can disable storage. */ }
  const target = explicitId || lastPrinter?.deviceId || savedId
  const device = target ? authorized.find(item => item.id === target) : authorized.length === 1 ? authorized[0] : undefined
  if (!device?.name) return
  cache.set(device.id, device)
  return { name: device.name, deviceId: device.id }
}

async function choosePrinter(api: LPAPI): Promise<PrinterChoice> {
  let pickedId: string | undefined
  const selection = await api.requestDevice({
    webBLE: true, models: 'DP26', bleFilters: 'DP26',
    deviceFound: devices => { pickedId = devices[0]?.deviceId },
  })
  const matches = selection.resultInfo?.filter(item => /^DP26/i.test(item.name ?? '')) ?? []
  const picked = pickedId ? matches.find(item => item.deviceId === pickedId) : matches.length === 1 ? matches[0] : undefined
  if (!picked || selection.statusCode !== sdk?.LPA_Result.OK) {
    throw new Error('未选中 DP26。请确认打印机已开机，且其他设备已断开蓝牙连接。')
  }
  return picked
}

export async function connectDp26(interactive = true, explicitId?: string, explicitDevice?: AuthorizedDevice) {
  if (!sdk || !activeSessions || connection.busy || connection.device) return
  let deadline: ReturnType<typeof setTimeout> | undefined
  const generation = sessionGeneration
  update({ busy: 'connect' })
  try {
    const api = sdk.LPAPI.getInstance({ webBLE: true, logLevel: 0 })
    printer = api
    const cache = sdkDeviceCache(api)
    const userSelected = interactive || !!explicitDevice
    const picked = interactive ? await choosePrinter(api) : explicitDevice
      ? (() => {
          if (!cache || !explicitDevice.name || explicitDevice.id !== explicitId) return
          cache.set(explicitDevice.id, explicitDevice)
          handedOffDevice = explicitDevice
          return {name: explicitDevice.name, deviceId: explicitDevice.id}
        })()
      : await rememberedPrinter(cache, explicitId)
    if (!picked || !activeSessions || generation !== sessionGeneration) return
    const { name, deviceId } = picked
    connectingDevice = cache?.get(deviceId)
    // GATT disconnect also cancels a pending connect to an out-of-range printer.
    if (!userSelected && connectingDevice) {
      const device = connectingDevice
      deadline = setTimeout(() => device.gatt?.disconnect(), 8000)
    }
    const result = await api.openPrinter({
      name, deviceId, webBLE: true, autoScan: false, tryTimes: userSelected ? undefined : 1,
      connectionStateChange: () => {
        if (generation !== sessionGeneration) return
        if (!connection.busy) releaseHandedOffDevice(api)
        update({ device: undefined })
      },
    })
    if (!activeSessions || generation !== sessionGeneration) {
      // The old chooser session ended while GATT was connecting. Do not publish it
      // into a later session; finish close before clearing busy and reconciling.
      connectingDevice?.gatt?.disconnect()
      if (api.isPrinterOpened()) await api.closePrinter({force:true}).catch(() => undefined)
      releaseHandedOffDevice(api)
      return
    }
    if (result.statusCode !== sdk.LPA_Result.OK || !api.isPrinterOpened()) {
      throw new Error(`无法连接 DP26（${result.statusCode}）。${result.errMsg || sdk.LPAPI.getResultMessage(result.statusCode)}`)
    }
    lastPrinter = { name, deviceId }
    try { localStorage.setItem(printerKey, deviceId) } catch { /* The current tab still remembers the printer. */ }
    update({ device: { name: result.resultInfo?.name || name, maxWidth: Math.floor(api.getPrinterWidthMM()) } })
  } catch (error) {
    if (printer?.isPrinterOpened()) await printer.closePrinter({ force: true }).catch(() => undefined)
    update({ device: undefined })
    throw error
  } finally {
    clearTimeout(deadline)
    connectingDevice = undefined
    if (printer && !printer.isPrinterOpened()) releaseHandedOffDevice(printer)
    update({ busy: undefined })
    reconcileConnection()
  }
}

export async function disconnectDp26() {
  if (!printer || !connection.device || connection.busy) return
  update({ busy: 'disconnect' })
  try {
    const result = await printer.closePrinter({ force: true })
    if (result.statusCode !== sdk?.LPA_Result.OK) throw new Error('断开蓝牙失败，请重试。')
  } finally {
    if (!printer.isPrinterOpened()) {
      releaseHandedOffDevice(printer)
      update({ device: undefined })
    }
    update({ busy: undefined })
    if (activeSessions > 0) reconcileConnection()
  }
}

function drawLabel(api: LPAPI, paper: LabelSize, label: LabelFields) {
  const layout = labelLayout(paper, label)
  for (const row of layout.rows) {
    if (!api.drawText({
      text: row.text, x: row.x, y: row.y, width: row.width, height: row.height,
      fontName: 'Arial', fontStyle: 0, fontHeight: row.size, autoShrink: false,
      autoReturn: row.lines > 1 ? 2 : 0,
    })) throw new Error('未能绘制标签文字。')
  }
  function drawGraphic(box: {x:number;y:number;width:number;height:number}, draw: (context:CanvasRenderingContext2D,width:number,height:number)=>void) {
    const image = document.createElement('canvas')
    image.width = Math.round(box.width * dots)
    image.height = Math.round(box.height * dots)
    const context = image.getContext('2d')
    if (!context) throw new Error('无法生成标签码图片。')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, image.width, image.height)
    draw(context, image.width, image.height)
    if (!api.drawImage({image, x:Math.round(box.x*dots)/dots, y:Math.round(box.y*dots)/dots,
      width:image.width/dots, height:image.height/dots})) throw new Error('未能绘制标签码。')
  }
  if (layout.barcode) {
    const barcode=layout.barcode
    drawGraphic(barcode, (context,width,height)=>drawBarcodeBars(context, barcode.value, 0, 0, width, height, barcode.inkAnchor === undefined ? undefined : Math.round(barcode.inkAnchor * dots), barcode.format))
  }
  if (layout.qr) {
    const qr=layout.qr
    drawGraphic({...qr,width:qr.size,height:qr.size}, (context,size)=>drawOrderQr(context, qr.value, 0, 0, size))
  }
}

export async function printDp26(paper: LabelSize, labels: LabelFields[], copies = 1): Promise<BluetoothPrintResult> {
  const api = printer
  const device = connection.device
  if (connection.busy) return { accepted: 0, error: 'DP26 正在处理另一项操作。' }
  if (!api?.isPrinterOpened() || !sdk || !device) {
    update({ device: undefined })
    return { accepted: 0, error: 'DP26 已断开。请重新连接后再打印。' }
  }
  if (paper.width > device.maxWidth) {
    return { accepted: 0, error: `纸宽超出当前 DP26 的 ${device.maxWidth} mm 打印宽度。` }
  }

  update({ busy: 'print' })
  let accepted = 0
  let uncertain: LabelFields | undefined
  try {
    for (const label of labels) {
      if (!api.isPrinterOpened()) throw new Error('打印机蓝牙连接已断开。')
      if (!api.startJob({ ...paper, printCopies: copies })) throw new Error('未能创建标签打印任务。')
      drawLabel(api, paper, label)
      uncertain = label
      const result = await api.commitJob({ printCopies: copies })
      if (result.statusCode !== sdk.LPA_Result.OK) {
        const detail = result.printable === undefined
          ? result.errMsg || sdk.LPAPI.getResultMessage(result.statusCode)
          : sdk.LPAPI.getPrintableMessage(result.printable)
        throw new Error(detail || `打印机返回错误（${result.statusCode}）。`)
      }
      accepted++
      uncertain = undefined
    }
    return { accepted }
  } catch (error) {
    try {
      api.stopPrint()
      api.abortJob()
    } catch { /* Preserve the last known job outcome if SDK cleanup also fails. */ }
    return { accepted, uncertain, error: error instanceof Error ? error.message : '蓝牙发送失败。' }
  } finally {
    if (!api.isPrinterOpened()) {
      releaseHandedOffDevice(api)
      update({ device: undefined })
    }
    update({ busy: undefined })
    reconcileConnection()
  }
}
