import { useRef, type PointerEventHandler } from 'react'

const paths = {
  print: 'M6 8V3h12v5M6 17H3v-7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v7h-3M6 14h12v7H6zM17 11h1',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6',
  check: 'M5 12l4.5 4.5L19 7', next: 'M9 5l7 7-7 7', prev: 'M15 5l-7 7 7 7',
  close: 'M6 6l12 12M6 18 18 6', plus: 'M5 12h14M12 5v14', minus: 'M5 12h14',
  zoom: 'M4 10V4h6m4 16h6v-6M4 4l6 6m4 4 6 6',
}
export function WorkbenchIcon({ name, size = 19 }: { name: keyof typeof paths; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>
}
export function ItemThumb({ part, device }: { part: string; device: boolean }) {
  const style = device ? 't3' : /屏幕|显示屏/.test(part) ? '' : /摄像头|镜头/.test(part) ? 't1'
    : /中框|外壳|后盖/.test(part) ? 't2' : 'll-generic'
  return <i className={'xThumb ' + style} aria-hidden="true"><b /></i>
}
export function usePreviewSwipe(step: (offset: number) => void) {
  const origin = useRef<{ x: number; y: number; id: number } | null>(null)
  const suppress = useRef(0)
  const start: PointerEventHandler<HTMLElement> = event => {
    if (event.pointerType !== 'mouse') origin.current = {x:event.clientX,y:event.clientY,id:event.pointerId}
  }
  const end: PointerEventHandler<HTMLElement> = event => {
    const initial = origin.current
    origin.current = null
    if (!initial || initial.id !== event.pointerId) return
    const dx = event.clientX-initial.x, dy = event.clientY-initial.y
    if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy)*1.35) {
      suppress.current = performance.now()+350
      step(dx>0 ? -1 : 1)
    }
  }
  return { start, end, cancel: () => { origin.current = null }, clicked: () => performance.now() > suppress.current }
}

