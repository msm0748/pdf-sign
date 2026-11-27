import { AnnotationMode, type PDFPageProxy } from 'pdfjs-dist'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString } from 'pdf-lib'
import type { ImportedAnnot, InkObj, LineObj, Obj, StaticImage, StdFont, TextObj, ImageObj } from '../types'
import { uid } from './geometry'
import { openPdf } from './pdfjs'

/** pdf.js annotation data (only the fields used here). */
interface AnnotData {
  id: string
  subtype: string
  rect: number[]
  color: Uint8ClampedArray | number[] | null
  opacity?: number
  annotationFlags?: number
  borderStyle?: { width: number; style: number; dashArray?: number[] }
  inkLists?: (Float32Array | number[])[]
  lineCoordinates?: number[]
  lineEndings?: string[]
  textContent?: string[]
  contentsObj?: { str: string }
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

/** Key under which this app stores an object's exact settings in annotations it writes. */
export const APP_DATA_KEY = 'PDFSignObj'

/** Raw values pdf.js doesn't expose (or derives unreliably), read with pdf-lib. */
export interface RawAnnot {
  da?: string // default appearance, e.g. "/Helv 16 Tf 0 0 0.6 rg"
  data?: Partial<Obj> // settings written by this app
}

/** The original file opened with pdf-lib, plus raw values for each annotation by pdf.js id. */
export interface AnnotSource {
  doc: PDFDocument
  raw: Map<string, RawAnnot>
}

const refId = (ref: PDFRef) => `${ref.objectNumber}R${ref.generationNumber || ''}`

export async function loadAnnotationSource(bytes: Uint8Array): Promise<AnnotSource> {
  const map = new Map<string, RawAnnot>()
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })
  const text = (v: unknown) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined)
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray)
    if (!annots) continue
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i)
      if (!(ref instanceof PDFRef)) continue
      const dict = doc.context.lookupMaybe(ref, PDFDict)
      if (!dict) continue
      const raw: RawAnnot = { da: text(dict.get(PDFName.of('DA'))) }
      const json = text(dict.get(PDFName.of(APP_DATA_KEY)))
      if (json) {
        try {
          raw.data = JSON.parse(json)
        } catch {
          // ignore malformed data; fall back to the annotation itself
        }
      }
      map.set(refId(ref), raw)
    }
  }
  return { doc, raw: map }
}

/** Parses "/Helv 16 Tf 0 0 0.6 rg" (or "... 0.5 g") into font name, size and color. */
function parseDA(da: string | undefined) {
  if (!da) return {}
  const tf = da.match(/\/([^\s/]+)\s+([\d.]+)\s+Tf/)
  const rgb = da.match(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/)
  const gray = da.match(/(?:^|\s)([\d.]+)\s+g(?:\s|$)/)
  const c = rgb ? [rgb[1], rgb[2], rgb[3]].map(Number) : gray ? [Number(gray[1]), Number(gray[1]), Number(gray[1])] : null
  return {
    fontName: tf?.[1],
    fontSize: tf ? Number(tf[2]) : undefined,
    color: c ? c.map((v) => v * 255) : undefined,
  }
}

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
export async function importAnnotations(
  page: PDFPageProxy,
  index: number,
  source?: AnnotSource,
): Promise<PageAnnotations> {
  const raw = source?.raw ?? new Map<string, RawAnnot>()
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
  const pictures: { a: AnnotData; exact: boolean }[] = []

  for (const a of annots) {
    const r = raw.get(a.id)
    const data = r?.data
    if (data?.type === 'image' && typeof data.x === 'number' && typeof data.w === 'number') {
      // A picture written by this app: cut out exactly the box it was saved with.
      const { x, y, w, h } = data as ImageObj
      pictures.push({ a: { ...a, rect: [vx0 + x, vy1 - y - h, vx0 + x + w, vy1 - y] }, exact: true })
      continue
    }
    if (data?.type && data.type !== 'image') {
      // Written by this app: restore its exact settings.
      native.push({ a, objs: [{ ...data, id: uid(), page: index, origin: a.id } as Obj] })
      continue
    }
    const objs = toNative(a, index, X, Y, r?.da)
    if (objs) native.push({ a, objs })
    else pictures.push({ a, exact: false })
  }

  for (const { a, objs } of native) {
    result.objects.push(...objs)
    result.imported.push({ ref: a.id, page: index, popupRef: a.popupRef ?? null, snapshot: snapshot(objs) })
  }

  if (pictures.length) {
    // Editable pictures are rendered one at a time, so overlapping annotations never
    // end up inside each other's picture. Form fields don't move, so the cheaper
    // whole-page comparison is fine for them (and the fallback if isolation fails).
    const isolate = pictures.map((p) => p.a.subtype !== 'Widget' && !!source)
    const isolated = source
      ? await rasterizeIsolated(source, index, pictures.filter((_, i) => isolate[i])).catch((err) => {
          console.warn('Could not render annotations separately', err)
          return null
        })
      : null
    const rest = pictures.filter((_, i) => !isolate[i] || !isolated)
    const compared = rest.length ? await rasterize(page, rest) : []
    let ii = 0
    let ci = 0
    const crops = pictures.map((_, i) => (isolate[i] && isolated ? isolated[ii++] : compared[ci++]))
    pictures.forEach(({ a }, i) => {
      const crop = crops[i]
      if (!crop) return // pdf.js draws nothing for it; leave it in the file as is
      const [x0, y0, x1, y1] = crop.rect
      const box = { x: X(x0), y: Y(y1), w: x1 - x0, h: y1 - y0, src: crop.src }
      if (a.subtype === 'Widget') {
        result.statics.push(box)
        return
      }
      const obj: ImageObj = {
        id: uid(),
        type: 'image',
        page: index,
        origin: a.id,
        ...box,
        ...(a.subtype === 'Highlight' ? { blend: 'multiply' as const } : {}),
      }
      result.objects.push(obj)
      result.imported.push({
        ref: a.id,
        page: index,
        popupRef: a.popupRef ?? null,
        snapshot: snapshot([obj]),
        box: { x: box.x, y: box.y, w: box.w, h: box.h },
      })
    })
  }
  return result
}

function toNative(
  a: AnnotData,
  page: number,
  X: (x: number) => number,
  Y: (y: number) => number,
  rawDA?: string,
): Obj[] | null {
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
      style: lineStyle(a, width),
    }
    return [line]
  }

  const freeText = a.textContent?.join('\n') || a.contentsObj?.str
  if (a.subtype === 'FreeText' && freeText) {
    // Prefer the annotation's own DA; pdf.js guesses it from the appearance when one exists.
    const parsed = parseDA(rawDA)
    const da = {
      fontName: parsed.fontName ?? a.defaultAppearanceData?.fontName,
      fontSize: parsed.fontSize ?? a.defaultAppearanceData?.fontSize,
      fontColor: parsed.color ?? a.defaultAppearanceData?.fontColor,
    }
    const text: TextObj = {
      id: uid(),
      type: 'text',
      page,
      origin: a.id,
      x: X(Math.min(a.rect[0], a.rect[2])) + 2,
      y: Y(Math.max(a.rect[1], a.rect[3])) + 2,
      text: freeText,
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

/** Dashed border style (2): tiny dashes with round caps are how dotted lines are written. */
function lineStyle(a: AnnotData, width: number): LineObj['style'] {
  if (a.borderStyle?.style !== 2) return 'solid'
  const first = a.borderStyle.dashArray?.[0] ?? 3
  return first <= width * 0.1 ? 'dotted' : 'dashed'
}

/** Objects created from one annotation, in a stable form for "was it changed?" checks. */
export function snapshot(objs: Obj[]) {
  return JSON.stringify([...objs].sort((a, b) => a.id.localeCompare(b.id)))
}

/** Pixel box (at RASTER scale) and matching point rectangle for an annotation. */
function cropBox(a: AnnotData, exact: boolean, view: number[], width: number, height: number) {
  const [vx0, , , vy1] = view
  // Normalize and pad the rectangle a little: strokes can spill past it.
  const pad = exact ? 0 : (a.borderStyle?.width ?? 1) / 2 + 1
  const x0 = Math.min(a.rect[0], a.rect[2]) - pad
  const x1 = Math.max(a.rect[0], a.rect[2]) + pad
  const y0 = Math.min(a.rect[1], a.rect[3]) - pad
  const y1 = Math.max(a.rect[1], a.rect[3]) + pad
  const px = Math.max(0, Math.floor((x0 - vx0) * RASTER))
  const py = Math.max(0, Math.floor((vy1 - y1) * RASTER))
  const pw = Math.min(width, Math.ceil((x1 - vx0) * RASTER)) - px
  const ph = Math.min(height, Math.ceil((vy1 - y0) * RASTER)) - py
  // Convert the pixel box back to points so the picture lines up exactly.
  const rect = [vx0 + px / RASTER, vy1 - (py + ph) / RASTER, vx0 + (px + pw) / RASTER, vy1 - py / RASTER]
  return { px, py, pw, ph, rect }
}

/**
 * Renders each annotation on its own: a scratch PDF gets one blank copy of the page
 * per annotation, each holding only that annotation, drawn on a transparent background.
 */
async function rasterizeIsolated(source: AnnotSource, index: number, items: { a: AnnotData; exact: boolean }[]) {
  if (!items.length) return []
  const srcPage = source.doc.getPages()[index]
  const srcAnnots = srcPage?.node.lookupMaybe(PDFName.of('Annots'), PDFArray)
  const ids = srcAnnots ? srcAnnots.asArray().map((r) => (r instanceof PDFRef ? refId(r) : '')) : []

  const scratch = await PDFDocument.create()
  const pageOf: (number | null)[] = []
  for (const { a } of items) {
    const at = ids.indexOf(a.id)
    if (at < 0) {
      pageOf.push(null)
      continue
    }
    const [copy] = await scratch.copyPages(source.doc, [index])
    copy.node.delete(PDFName.of('Contents'))
    const keep = copy.node.lookupMaybe(PDFName.of('Annots'), PDFArray)?.get(at)
    copy.node.set(PDFName.of('Annots'), scratch.context.obj(keep ? [keep] : []))
    scratch.addPage(copy)
    pageOf.push(scratch.getPageCount())
  }
  if (pageOf.every((n) => n === null)) return items.map(() => null)

  const pdf = await openPdf(await scratch.save())
  try {
    const out = []
    for (let i = 0; i < items.length; i++) {
      const n = pageOf[i]
      if (n === null) {
        out.push(null)
        continue
      }
      const pg = await pdf.getPage(n)
      const full = pg.getViewport({ scale: RASTER, rotation: 0 })
      const box = cropBox(items[i].a, items[i].exact, pg.view, Math.ceil(full.width), Math.ceil(full.height))
      if (box.pw <= 0 || box.ph <= 0) {
        out.push(null)
        continue
      }
      const canvas = document.createElement('canvas')
      canvas.width = box.pw
      canvas.height = box.ph
      // pdf.js asks for an opaque context; create a transparent one first so it reuses it.
      canvas.getContext('2d', { alpha: true, willReadFrequently: true })
      const viewport = pg.getViewport({ scale: RASTER, rotation: 0, offsetX: -box.px, offsetY: -box.py })
      await pg.render({ canvas, viewport, annotationMode: AnnotationMode.ENABLE, background: 'rgba(0,0,0,0)' }).promise
      const data = canvas.getContext('2d')!.getImageData(0, 0, box.pw, box.ph).data
      let any = false
      for (let k = 3; k < data.length; k += 4) {
        if (data[k] > 8) {
          any = true
          break
        }
      }
      out.push(any ? { rect: box.rect, src: canvas.toDataURL('image/png') } : null)
    }
    return out
  } finally {
    await pdf.loadingTask.destroy()
  }
}

/**
 * Cuts each annotation's appearance out of the page as a transparent PNG.
 * The page is rendered with and without annotations; pixels that differ inside the
 * annotation's rectangle belong to the annotation.
 */
async function rasterize(page: PDFPageProxy, items: { a: AnnotData; exact: boolean }[]) {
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

  return items.map(({ a, exact }) => {
    const { px, py, pw, ph, rect } = cropBox(a, exact, page.view, withA.canvas.width, withA.canvas.height)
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
    return { rect, src: out.toDataURL('image/png') }
  })
}
