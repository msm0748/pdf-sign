import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export const MIN_SCALE = 0.25
export const MAX_SCALE = 5
const clamp = (v: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, v))

interface Anchor {
  page: number
  // point under the cursor, in PDF points relative to that page
  px: number
  py: number
  // where that point should stay on screen
  cx: number
  cy: number
}

/**
 * Zoom (⌘/Ctrl + wheel, trackpad pinch, buttons) that keeps the point under the
 * cursor in place, and hand-tool panning by dragging the viewer.
 */
export function useZoomPan(
  scrollRef: React.RefObject<HTMLElement | null>,
  scale: number,
  setScale: (s: number) => void,
  enabled: boolean,
) {
  const anchor = useRef<Anchor | null>(null)
  const gestureAnchor = useRef<{ a: Anchor; time: number } | null>(null)
  const renderedScale = useRef(scale)
  const targetScale = useRef(scale)
  const [handMode, setHandMode] = useState(false)
  const [spaceHeld, setSpaceHeld] = useState(false)
  const [panning, setPanning] = useState(false)
  const panActive = handMode || spaceHeld

  /** Zoom to `next`, keeping the content at (cx, cy) fixed; defaults to the viewer center. */
  const zoomTo = useCallback(
    (next: number, cx?: number, cy?: number) => {
      const el = scrollRef.current
      if (!el) return
      next = clamp(next)
      const vr = el.getBoundingClientRect()
      cx ??= vr.left + vr.width / 2
      cy ??= vr.top + vr.height / 2
      // During one continuous wheel/pinch gesture, keep the point picked at its start.
      // While a page is narrower than the view it stays centered and the point drifts;
      // reusing the original point brings it back under the cursor once it can scroll.
      const g = gestureAnchor.current
      const now = performance.now()
      if (g && now - g.time < 350 && Math.hypot(g.a.cx - cx, g.a.cy - cy) < 4) {
        g.time = now
        anchor.current = g.a
        targetScale.current = next
        setScale(next)
        return
      }
      const pages = [...el.querySelectorAll<HTMLElement>('.page')]
      // The page under the point, or the nearest one below it.
      const pageEl = pages.find((p) => p.getBoundingClientRect().bottom >= cy!) ?? pages[pages.length - 1]
      gestureAnchor.current = null
      if (pageEl) {
        const r = pageEl.getBoundingClientRect()
        anchor.current = {
          page: Number(pageEl.dataset.page),
          px: (cx - r.left) / renderedScale.current,
          py: (cy - r.top) / renderedScale.current,
          cx,
          cy,
        }
        gestureAnchor.current = { a: anchor.current, time: now }
      }
      targetScale.current = next
      setScale(next)
    },
    [scrollRef, setScale],
  )

  // After the new scale is laid out, scroll so the anchored point is back under the cursor.
  useLayoutEffect(() => {
    renderedScale.current = scale
    targetScale.current = scale
    const a = anchor.current
    const el = scrollRef.current
    anchor.current = null
    if (!a || !el) return
    const pageEl = el.querySelector<HTMLElement>(`.page[data-page="${a.page}"]`)
    if (!pageEl) return
    const r = pageEl.getBoundingClientRect()
    el.scrollLeft += r.left + a.px * scale - a.cx
    el.scrollTop += r.top + a.py * scale - a.cy
  }, [scale, scrollRef])

  // ⌘/Ctrl + wheel. Trackpad pinch also arrives as a wheel event with ctrlKey set.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !enabled) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      let dy = e.deltaY
      if (e.deltaMode === 1) dy *= 16 // lines → pixels
      // Small deltas come from trackpads/pinch; mouse wheels jump by ~100 per notch.
      const k = Math.abs(dy) < 30 ? Math.exp(-dy * 0.01) : Math.exp(-Math.sign(dy) * 0.18)
      zoomTo(targetScale.current * k, e.clientX, e.clientY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [scrollRef, enabled, zoomTo])

  // Hold Space to pan temporarily.
  useEffect(() => {
    if (!enabled) return
    const typing = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]')
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !typing(e.target)) {
        e.preventDefault()
        setSpaceHeld(true)
      }
    }
    const up = (e: KeyboardEvent) => e.code === 'Space' && setSpaceHeld(false)
    const blur = () => setSpaceHeld(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [enabled])

  // Drag to pan: with the hand tool / Space, or with the middle mouse button anytime.
  const drag = useRef<{ x: number; y: number; left: number; top: number; id: number } | null>(null)
  const panHandlers = {
    onPointerDownCapture: (e: React.PointerEvent<HTMLElement>) => {
      if (!(panActive && e.button === 0) && e.button !== 1) return
      e.preventDefault()
      e.stopPropagation()
      const el = e.currentTarget
      el.setPointerCapture(e.pointerId)
      drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, id: e.pointerId }
      setPanning(true)
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const d = drag.current
      if (!d || d.id !== e.pointerId) return
      e.currentTarget.scrollLeft = d.left - (e.clientX - d.x)
      e.currentTarget.scrollTop = d.top - (e.clientY - d.y)
    },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => endDrag(e.pointerId),
    onPointerCancel: (e: React.PointerEvent<HTMLElement>) => endDrag(e.pointerId),
    // Stop Chrome's middle-click autoscroll from taking over.
    onMouseDown: (e: React.MouseEvent) => e.button === 1 && e.preventDefault(),
  }
  function endDrag(id: number) {
    if (drag.current?.id !== id) return
    drag.current = null
    setPanning(false)
  }

  return { zoomTo, handMode, setHandMode, panActive, panning, panHandlers }
}
