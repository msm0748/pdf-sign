import { AnnotationMode, type PDFPageProxy } from 'pdfjs-dist'
import type { ImportedAnnot, InkObj, LineObj, Obj, StaticImage, StdFont, TextObj, ImageObj } from '../types'
import { uid } from './geometry'

/** pdf.js annotation data (only the fields used here). */
interface AnnotData {
  id: string
  subtype: string
  rect: number[]
  color: Uint8ClampedArray | number[] | null
  opacity?: number
  annotationFlags?: number
  borderStyle?: { width: number; style: number }
  inkLists?: (Float32Array | number[])[]
  lineCoordinates?: number[]
  lineEndings?: string[]
  textContent?: string[]
  defaultAppearanceData?: { fontSize: number; fontName: string; fontColor: Uint8ClampedArray | number[] }
  popupRef?: string | null
}

// Annotation flags (PDF spec 12.5.3)
const FLAG_HIDDEN = 2
const FLAG_NOVIEW = 32

/** Not drawn on the page, or only meaningful as interaction: leave them alone. */
const SKIP = new Set(['Popup', 'Link'])
const ARROWS = new Set(['OpenArrow', 'ClosedArrow', 'ROpenArrow', 'RClosedArrow'])

/** Render resolution for annotations imported as pictures (pixels per point). */
const RASTER = 3

export interface PageAnnotations {
  objects: Obj[]
  statics: StaticImage[]
  imported: ImportedAnnot[]
}

function hex(c: Uint8ClampedArray | number[] | null | undefined, fallback = '#111111') {
  if (!c || c.length < 3) return fallback
  return '#' + [c[0], c[1], c[2]].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')
}

function fontFor(name = ''): StdFont {
  const n = name.toLowerCase()
  if (n.includes('cour')) return 'Courier'
  if (n.startsWith('ti') || n.includes('times') || n.includes('serif')) return 'Times'
  return 'Helvetica'
}

/**
 * Turns the annotations already in a page into editable objects.
 * - Ink, Line and FreeText become native objects (fully editable).
 * - Other visible annotations (shapes, highlights, notes, stamps...) become
 *   picture objects that can be moved, resized and deleted.
 * - Form fields stay in the file untouched and are shown as static pictures.
 * The page canvas itself is rendered without annotations, so nothing is drawn twice.
 */
export async function importAnnotations(page: PDFPageProxy, index: number): Promise<PageAnnotations> {
  const result: PageAnnotations = { objects: [], statics: [], imported: [] }
  const all = (await page.getAnnotations({ intent: 'display' })) as AnnotData[]
  const annots = all.filter(
    (a) => !SKIP.has(a.subtype) && !((a.annotationFlags ?? 0) & (FLAG_HIDDEN | FLAG_NOVIEW)),
  )
  if (!annots.length) return result

  const [vx0, , , vy1] = page.view
  const X = (x: number) => x - vx0
  const Y = (y: number) => vy1 - y

  const native: { a: AnnotData; objs: Obj[] }[] = []
  const pictures: AnnotData[] = []

  for (const a of annots) {
    const objs = toNative(a, index, X, Y)
    if (objs) native.push({ a, objs })
    else pictures.push(a)
  }

  for (const { a, objs } of native) {
    result.objects.push(...objs)
    result.imported.push({ ref: a.id, page: index, popupRef: a.popupRef ?? null, snapshot: snapshot(objs) })
  }

  if (pictures.length) {
    const crops = await rasterize(page, pictures)
    pictures.forEach((a, i) => {
      const crop = crops[i]
      if (!crop) return // pdf.js draws nothing for it; leave it in the file as is
      const [x0, y0, x1, y1] = crop.rect
      const box = { x: X(x0), y: Y(y1), w: x1 - x0, h: y1 - y0, src: crop.src }
      if (a.subtype === 'Widget') {
        result.statics.push(box)
        return
      }
      const obj: ImageObj = { id: uid(), type: 'image', page: index, origin: a.id, ...box }
      result.objects.push(obj)
      result.imported.push({ ref: a.id, page: index, popupRef: a.popupRef ?? null, snapshot: snapshot([obj]) })
    })
  }
  return result
}

function toNative(a: AnnotData, page: number, X: (x: number) => number, Y: (y: number) => number): Obj[] | null {
  const width = a.borderStyle?.width || 1
  const opacity = a.opacity ?? 1

  if (a.subtype === 'Ink' && a.inkLists?.length) {
    return a.inkLists
      .filter((l) => l.length >= 2)
      .map((list): InkObj => {
        const points: number[] = []
        for (let i = 0; i + 1 < list.length; i += 2) points.push(X(list[i]), Y(list[i + 1]))
        return { id: uid(), type: 'ink', page, origin: a.id, points, color: hex(a.color), width, opacity, highlighter: false }
      })
  }

  if (a.subtype === 'Line' && a.lineCoordinates?.length === 4) {
    const [x1, y1, x2, y2] = a.lineCoordinates
    const [start, end] = a.lineEndings ?? []
    const line: LineObj = {
      id: uid(),
      type: 'line',
      page,
      origin: a.id,
      x1: X(x1),
      y1: Y(y1),
      x2: X(x2),
      y2: Y(y2),
      color: hex(a.color),
      width,
      opacity,
      start: ARROWS.has(start) ? 'arrow' : 'none',
      end: ARROWS.has(end) ? 'arrow' : 'none',
      style: a.borderStyle?.style === 2 ? 'dashed' : 'solid',
    }
    return [line]
  }

  if (a.subtype === 'FreeText' && a.textContent?.length) {
    const da = a.defaultAppearanceData
    const text: TextObj = {
      id: uid(),
      type: 'text',
      page,
      origin: a.id,
      x: X(Math.min(a.rect[0], a.rect[2])) + 2,
      y: Y(Math.max(a.rect[1], a.rect[3])) + 2,
      text: a.textContent.join('\n'),
      font: fontFor(da?.fontName),
      size: da?.fontSize || 12,
      color: hex(da?.fontColor),
      fill: a.color ? hex(a.color) : null,
      opacity,
      align: 'left',
    }
    return [text]
  }
  return null
}

/** Objects created from one annotation, in a stable form for "was it changed?" checks. */
export function snapshot(objs: Obj[]) {
  return JSON.stringify([...objs].sort((a, b) => a.id.localeCompare(b.id)))
}

/**
 * Cuts each annotation's appearance out of the page as a transparent PNG.
 * The page is rendered with and without annotations; pixels that differ inside the
 * annotation's rectangle belong to the annotation.
 */
async function rasterize(page: PDFPageProxy, annots: AnnotData[]) {
  const viewport = page.getViewport({ scale: RASTER, rotation: 0 })
  const render = async (annotationMode: number) => {
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    await page.render({ canvas, viewport, annotationMode }).promise
    return canvas.getContext('2d', { willReadFrequently: true })!
  }
  const withA = await render(AnnotationMode.ENABLE)
  const without = await render(AnnotationMode.DISABLE)
  const [vx0, , , vy1] = page.view

  return annots.map((a) => {
    // Normalize and pad the rectangle a little: strokes can spill past it.
    const pad = (a.borderStyle?.width ?? 1) / 2 + 1
    const x0 = Math.min(a.rect[0], a.rect[2]) - pad
    const x1 = Math.max(a.rect[0], a.rect[2]) + pad
    const y0 = Math.min(a.rect[1], a.rect[3]) - pad
    const y1 = Math.max(a.rect[1], a.rect[3]) + pad
    const px = Math.max(0, Math.floor((x0 - vx0) * RASTER))
    const py = Math.max(0, Math.floor((vy1 - y1) * RASTER))
    const pw = Math.min(withA.canvas.width, Math.ceil((x1 - vx0) * RASTER)) - px
    const ph = Math.min(withA.canvas.height, Math.ceil((vy1 - y0) * RASTER)) - py
    if (pw <= 0 || ph <= 0) return null

    const on = withA.getImageData(px, py, pw, ph)
    const off = without.getImageData(px, py, pw, ph).data
    const d = on.data
    let any = false
    for (let i = 0; i < d.length; i += 4) {
      const diff = Math.abs(d[i] - off[i]) + Math.abs(d[i + 1] - off[i + 1]) + Math.abs(d[i + 2] - off[i + 2])
      if (diff > 12) any = true
      else d[i + 3] = 0
    }
    if (!any) return null
    const out = document.createElement('canvas')
    out.width = pw
    out.height = ph
    out.getContext('2d')!.putImageData(on, 0, 0)
    // Convert the pixel box back to points so the picture lines up exactly.
    const rect = [vx0 + px / RASTER, vy1 - (py + ph) / RASTER, vx0 + (px + pw) / RASTER, vy1 - py / RASTER]
    return { rect, src: out.toDataURL('image/png') }
  })
}
