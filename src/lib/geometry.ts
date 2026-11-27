import type { LineObj } from '../types'

export function uid() {
  return Math.random().toString(36).slice(2, 10)
}

/** Distance from point (px, py) to segment (ax, ay)-(bx, by). */
export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax
  const dy = by - ay
  const len2 = dx * dx + dy * dy
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

export function distToPolyline(px: number, py: number, pts: number[]) {
  if (pts.length === 2) return Math.hypot(px - pts[0], py - pts[1])
  let best = Infinity
  for (let i = 0; i + 3 < pts.length; i += 2) {
    best = Math.min(best, distToSegment(px, py, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]))
  }
  return best
}

/** SVG path for a freehand stroke, smoothed with quadratic curves through midpoints. */
export function inkPath(pts: number[]) {
  if (pts.length < 2) return ''
  if (pts.length === 2) return `M${pts[0]} ${pts[1]} L${pts[0] + 0.01} ${pts[1]}`
  let d = `M${pts[0]} ${pts[1]}`
  for (let i = 2; i + 2 < pts.length; i += 2) {
    const mx = (pts[i] + pts[i + 2]) / 2
    const my = (pts[i + 1] + pts[i + 3]) / 2
    d += ` Q${pts[i]} ${pts[i + 1]} ${mx} ${my}`
  }
  const n = pts.length
  d += ` L${pts[n - 2]} ${pts[n - 1]}`
  return d
}

/** Arrowhead triangle at (x2, y2) pointing away from (x1, y1). */
export function arrowHead(x1: number, y1: number, x2: number, y2: number, width: number) {
  const angle = Math.atan2(y2 - y1, x2 - x1)
  const len = Math.max(8, width * 3.5)
  const spread = Math.PI / 7
  const ax = x2 - len * Math.cos(angle - spread)
  const ay = y2 - len * Math.sin(angle - spread)
  const bx = x2 - len * Math.cos(angle + spread)
  const by = y2 - len * Math.sin(angle + spread)
  return { d: `M${x2} ${y2} L${ax} ${ay} L${bx} ${by} Z`, len }
}

/**
 * Where the visible shaft should end so it doesn't poke through an arrowhead.
 */
export function shaftEnds(l: LineObj) {
  const len = Math.hypot(l.x2 - l.x1, l.y2 - l.y1) || 1
  const ux = (l.x2 - l.x1) / len
  const uy = (l.y2 - l.y1) / len
  const head = Math.max(8, l.width * 3.5) * Math.cos(Math.PI / 7) * 0.8
  return {
    x1: l.start === 'arrow' ? l.x1 + ux * head : l.x1,
    y1: l.start === 'arrow' ? l.y1 + uy * head : l.y1,
    x2: l.end === 'arrow' ? l.x2 - ux * head : l.x2,
    y2: l.end === 'arrow' ? l.y2 - uy * head : l.y2,
  }
}

export function dashArray(style: LineObj['style'], width: number): number[] | undefined {
  if (style === 'dashed') return [width * 3, width * 2]
  if (style === 'dotted') return [width * 0.01, width * 2]
  return undefined
}
