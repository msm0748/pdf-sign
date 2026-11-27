import {
  BlendMode,
  LineCapStyle,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib'
import type { ImageObj, ImportedAnnot, InkObj, LineObj, Obj, StdFont, TextObj } from '../types'
import { APP_DATA_KEY, snapshot } from './annotations'
import { CSS_FONT, LINE_HEIGHT, measureText } from './fonts'
import { arrowHead, dashArray, inkPath, shaftEnds } from './geometry'

const STD: Record<StdFont, StandardFonts> = {
  Helvetica: StandardFonts.Helvetica,
  Times: StandardFonts.TimesRoman,
  Courier: StandardFonts.Courier,
}

/** Distance from the top of a CSS line box (line-height 1.2) to the baseline, in em. */
const BASELINE: Record<StdFont, number> = {
  Helvetica: 0.945,
  Times: 0.937,
  Courier: 0.866,
}

function color(hex: string) {
  const n = parseInt(hex.replace('#', ''), 16)
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
}

/** Maps top-left page coordinates (points) to PDF user space for one page. */
function mapper(page: PDFPage) {
  const box = page.getCropBox()
  return {
    x: (x: number) => box.x + x,
    y: (y: number) => box.y + box.height - y,
    originX: box.x,
    originY: box.y + box.height,
  }
}

/** pdf.js annotation ids look like "12R" (generation 0) or "12R3". */
function parseRef(id: string | null): PDFRef | null {
  const m = id?.match(/^(\d+)R(\d*)$/)
  return m ? PDFRef.of(Number(m[1]), m[2] ? Number(m[2]) : 0) : null
}

/**
 * Annotations imported from the file are kept exactly as they were unless the user
 * changed or deleted them. Changed ones are removed and redrawn like any other object.
 */
function changedImports(objects: Obj[], imported: ImportedAnnot[]) {
  const byOrigin = new Map<string, Obj[]>()
  for (const o of objects) if (o.origin) byOrigin.set(o.origin, [...(byOrigin.get(o.origin) ?? []), o])
  return new Set(imported.filter((a) => snapshot(byOrigin.get(a.ref) ?? []) !== a.snapshot).map((a) => a.ref))
}

/** Comment-related entries worth carrying over when an annotation is rewritten. */
const META_KEYS = ['T', 'Subj', 'CreationDate', 'NM', 'RC']

function metadata(doc: PDFDocument, id: string) {
  const ref = parseRef(id)
  const dict = ref && doc.context.lookupMaybe(ref, PDFDict)
  if (!dict) return null
  const out = doc.context.obj({})
  for (const k of [...META_KEYS, 'Contents']) {
    const v = dict.get(PDFName.of(k))
    if (v) out.set(PDFName.of(k), v)
  }
  return out
}

/**
 * Moves/resizes an annotation in place: maps its Rect and coordinate arrays from the
 * picture's original box to its new box. Its appearance stream scales with the Rect.
 */
function moveAnnotation(doc: PDFDocument, page: PDFPage, id: string, from: NonNullable<ImportedAnnot['box']>, to: ImageObj) {
  const ref = parseRef(id)
  const dict = ref && doc.context.lookupMaybe(ref, PDFDict)
  if (!dict || from.w <= 0 || from.h <= 0) return false
  const m = mapper(page)
  // Bottom-left corners in PDF space, and scale factors.
  const ox = m.x(from.x)
  const oy = m.y(from.y + from.h)
  const nx = m.x(to.x)
  const ny = m.y(to.y + to.h)
  const sx = to.w / from.w
  const sy = to.h / from.h
  const map = (arr: PDFArray) =>
    arr.asArray().forEach((v, i) => {
      if (!(v instanceof PDFNumber)) return
      const n = v.asNumber()
      arr.set(i, PDFNumber.of(i % 2 === 0 ? nx + (n - ox) * sx : ny + (n - oy) * sy))
    })
  for (const key of ['Rect', 'QuadPoints', 'Vertices', 'L', 'CL']) {
    const arr = dict.lookupMaybe(PDFName.of(key), PDFArray)
    if (arr) map(arr)
  }
  const ink = dict.lookupMaybe(PDFName.of('InkList'), PDFArray)
  ink?.asArray().forEach((l) => {
    const arr = l instanceof PDFArray ? l : doc.context.lookupMaybe(l as PDFRef, PDFArray)
    if (arr) map(arr)
  })
  dict.set(PDFName.of('M'), PDFString.fromDate(new Date()))
  return true
}

function removeAnnotation(doc: PDFDocument, page: PDFPage, ids: (string | null)[]) {
  const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray)
  for (const id of ids) {
    const ref = parseRef(id)
    if (!ref) continue
    if (annots) {
      for (let i = annots.size() - 1; i >= 0; i--) {
        const item = annots.get(i)
        if (item instanceof PDFRef && item.objectNumber === ref.objectNumber && item.generationNumber === ref.generationNumber) {
          annots.remove(i)
        }
      }
    }
    doc.context.delete(ref)
  }
}

export async function exportPdf(original: Uint8Array, objects: Obj[], imported: ImportedAnnot[] = []): Promise<Uint8Array> {
  const doc = await PDFDocument.load(original, { ignoreEncryption: true })
  const pages = doc.getPages()

  const replaced = changedImports(objects, imported)
  const inPlace = new Set<string>()
  const keepMeta = new Map<string, PDFDict>()
  for (const a of imported) {
    const page = pages[a.page]
    if (!replaced.has(a.ref) || !page) continue
    const pic = a.box && objects.find((o): o is ImageObj => o.origin === a.ref && o.type === 'image')
    if (a.box && pic && moveAnnotation(doc, page, a.ref, a.box, pic)) {
      // Pictures stand for annotations of any kind (notes, shapes, stamps...):
      // move/resize the original in place so its type, comment and author survive.
      inPlace.add(a.ref)
    } else {
      const meta = metadata(doc, a.ref)
      if (meta) keepMeta.set(a.ref, meta)
      removeAnnotation(doc, page, [a.ref, a.popupRef])
    }
  }
  // Unchanged imported annotations are still in the file; don't draw them again.
  objects = objects.filter((o) => !o.origin || (replaced.has(o.origin) && !inPlace.has(o.origin)))

  const draw = drawer(doc)
  for (const obj of objects) {
    const page = pages[obj.page]
    if (!page) continue
    if (obj.origin) {
      // An edited annotation from the file goes back in as an annotation,
      // so it stays editable here and in other PDF apps.
      await addAnnotation(doc, page, obj, keepMeta.get(obj.origin))
    } else {
      // Objects added in this app (signatures etc.) are fixed into the page.
      await draw(page, obj)
    }
  }
  return doc.save()
}

/** Draws objects onto pages of `doc`, embedding each standard font once. */
function drawer(doc: PDFDocument) {
  const fonts = new Map<StdFont, PDFFont>()
  const font = async (f: StdFont) => {
    if (!fonts.has(f)) fonts.set(f, await doc.embedFont(STD[f]))
    return fonts.get(f)!
  }
  return async (page: PDFPage, obj: Obj) => {
    if (obj.type === 'text') await drawText(doc, page, obj, await font(obj.font))
    else if (obj.type === 'ink') drawInk(page, obj)
    else if (obj.type === 'line') drawLine(page, obj)
    else await drawImage(doc, page, obj)
  }
}

/** Bounding box of an object in top-left page coordinates, with room for strokes. */
function bounds(o: Obj) {
  const pad = 2
  if (o.type === 'text') {
    const b = measureText(o.text || ' ', o.font, o.size)
    return { x0: o.x - pad, y0: o.y - pad, x1: o.x + b.width + pad, y1: o.y + b.height + pad }
  }
  if (o.type === 'image') return { x0: o.x - pad, y0: o.y - pad, x1: o.x + o.w + pad, y1: o.y + o.h + pad }
  const pts = o.type === 'ink' ? o.points : [o.x1, o.y1, o.x2, o.y2]
  const xs = pts.filter((_, i) => i % 2 === 0)
  const ys = pts.filter((_, i) => i % 2 === 1)
  const r = (o.type === 'line' && (o.start === 'arrow' || o.end === 'arrow') ? Math.max(8, o.width * 3.5) : o.width / 2) + pad
  return { x0: Math.min(...xs) - r, y0: Math.min(...ys) - r, x1: Math.max(...xs) + r, y1: Math.max(...ys) + r }
}

const DA_FONT: Record<StdFont, string> = { Helvetica: 'Helv', Times: 'TiRo', Courier: 'Cour' }

function rgbArray(hex: string) {
  const n = parseInt(hex.replace('#', ''), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((v) => Math.round(v * 1000) / 1000)
}

/**
 * Adds `obj` to `page` as a PDF annotation: Ink, Line, FreeText, or Stamp for pictures.
 * Its appearance is drawn with the same code used for flattening (on a scratch page,
 * then embedded as a Form XObject), so it looks the same everywhere.
 */
async function addAnnotation(doc: PDFDocument, page: PDFPage, obj: Obj, meta?: PDFDict) {
  const box = page.getCropBox()
  const m = mapper(page)
  const b = bounds(obj)
  const rect = { left: m.x(b.x0), bottom: m.y(b.y1), right: m.x(b.x1), top: m.y(b.y0) }

  // Appearance stream
  const scratch = await PDFDocument.create()
  const sp = scratch.addPage([box.width, box.height])
  sp.setMediaBox(box.x, box.y, box.width, box.height)
  await drawer(scratch)(sp, obj)
  // pdf-lib embeds fonts and images lazily on save; write them now so the
  // copied appearance doesn't point at objects that were never created.
  await scratch.flush()
  const appearance = await doc.embedPage(sp, rect)

  const ctx = doc.context
  const dict: Record<string, unknown> = {
    Type: 'Annot',
    Rect: [rect.left, rect.bottom, rect.right, rect.top],
    F: 4, // print
    P: page.ref,
    M: PDFString.fromDate(new Date()),
    AP: { N: appearance.ref },
  }

  if (obj.type === 'ink') {
    const pts: number[] = []
    for (let i = 0; i + 1 < obj.points.length; i += 2) pts.push(m.x(obj.points[i]), m.y(obj.points[i + 1]))
    Object.assign(dict, { Subtype: 'Ink', InkList: [pts], C: rgbArray(obj.color), CA: obj.opacity, BS: { W: obj.width } })
  } else if (obj.type === 'line') {
    const end = (c: string) => (c === 'arrow' ? 'ClosedArrow' : 'None')
    const dash = dashArray(obj.style, obj.width)
    Object.assign(dict, {
      Subtype: 'Line',
      L: [m.x(obj.x1), m.y(obj.y1), m.x(obj.x2), m.y(obj.y2)],
      LE: [end(obj.start), end(obj.end)],
      C: rgbArray(obj.color),
      IC: rgbArray(obj.color),
      CA: obj.opacity,
      BS: dash ? { W: obj.width, S: 'D', D: dash } : { W: obj.width, S: 'S' },
    })
  } else if (obj.type === 'text') {
    const [r, g, bl] = rgbArray(obj.color)
    Object.assign(dict, {
      Subtype: 'FreeText',
      DA: PDFString.of(`/${DA_FONT[obj.font]} ${obj.size} Tf ${r} ${g} ${bl} rg`),
      Q: { left: 0, center: 1, right: 2 }[obj.align],
      CA: obj.opacity,
      BS: { W: 0 },
      ...(obj.fill ? { C: rgbArray(obj.fill) } : {}),
    })
  } else {
    Object.assign(dict, { Subtype: 'Stamp', Name: 'Image' })
  }

  // ctx.obj turns plain JS strings into PDF names; text content must be a text string.
  const annot = (ctx.obj as (literal: unknown) => unknown).call(ctx, dict) as PDFDict
  // Keep the original's author, subject, comment etc.
  if (meta) for (const [k, v] of meta.entries()) annot.set(k, v)
  if (obj.type === 'text') annot.set(PDFName.of('Contents'), PDFHexString.fromText(obj.text))
  // Keep this app's exact settings so reopening restores the object as it was.
  // (Pictures are cut from the appearance instead of storing the image twice.)
  const { id: _id, page: _page, origin: _origin, ...settings } = obj
  if (settings.type === 'image') delete (settings as Partial<ImageObj>).src
  annot.set(PDFName.of(APP_DATA_KEY), PDFHexString.fromText(JSON.stringify(settings)))
  page.node.addAnnot(ctx.register(annot))
}

async function drawText(doc: PDFDocument, page: PDFPage, t: TextObj, pdfFont: PDFFont) {
  if (!t.text.trim()) return
  const m = mapper(page)
  const box = measureText(t.text, t.font, t.size)

  if (t.fill) {
    page.drawRectangle({
      x: m.x(t.x),
      y: m.y(t.y + box.height),
      width: box.width,
      height: box.height,
      color: color(t.fill),
      opacity: t.opacity,
    })
  }

  // Standard fonts only cover Latin (WinAnsi). Anything else, such as Korean,
  // is drawn as a high-resolution image of the text instead.
  try {
    pdfFont.encodeText(t.text.replace(/\n/g, ''))
  } catch {
    const png = await rasterizeText(t, box.width, box.height)
    const img = await doc.embedPng(png)
    page.drawImage(img, {
      x: m.x(t.x),
      y: m.y(t.y + box.height),
      width: box.width,
      height: box.height,
      opacity: t.opacity,
    })
    return
  }

  box.lines.forEach((line, i) => {
    const w = pdfFont.widthOfTextAtSize(line, t.size)
    const dx = t.align === 'center' ? (box.width - w) / 2 : t.align === 'right' ? box.width - w : 0
    const baseline = t.y + i * t.size * LINE_HEIGHT + t.size * BASELINE[t.font]
    page.drawText(line, {
      x: m.x(t.x + dx),
      y: m.y(baseline),
      size: t.size,
      font: pdfFont,
      color: color(t.color),
      opacity: t.opacity,
    })
  })
}

async function rasterizeText(t: TextObj, width: number, height: number) {
  const k = 4
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(width * k)
  canvas.height = Math.ceil(height * k)
  const ctx = canvas.getContext('2d')!
  ctx.scale(k, k)
  ctx.font = `${t.size}px ${CSS_FONT[t.font]}`
  ctx.fillStyle = t.color
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = t.align
  const ax = t.align === 'center' ? width / 2 : t.align === 'right' ? width : 0
  t.text.split('\n').forEach((line, i) => {
    ctx.fillText(line, ax, i * t.size * LINE_HEIGHT + t.size * BASELINE[t.font])
  })
  return canvas.toDataURL('image/png')
}

function drawInk(page: PDFPage, ink: InkObj) {
  const m = mapper(page)
  page.drawSvgPath(inkPath(ink.points), {
    x: m.originX,
    y: m.originY,
    borderColor: color(ink.color),
    borderWidth: ink.width,
    borderOpacity: ink.opacity,
    borderLineCap: LineCapStyle.Round,
    blendMode: ink.highlighter ? BlendMode.Multiply : undefined,
  })
}

function drawLine(page: PDFPage, l: LineObj) {
  const m = mapper(page)
  const c = color(l.color)
  const s = shaftEnds(l)
  page.drawLine({
    start: { x: m.x(s.x1), y: m.y(s.y1) },
    end: { x: m.x(s.x2), y: m.y(s.y2) },
    thickness: l.width,
    color: c,
    opacity: l.opacity,
    dashArray: dashArray(l.style, l.width),
    lineCap: l.style === 'dotted' ? LineCapStyle.Round : LineCapStyle.Butt,
  })
  const heads: [number, number, number, number][] = []
  if (l.end === 'arrow') heads.push([l.x1, l.y1, l.x2, l.y2])
  if (l.start === 'arrow') heads.push([l.x2, l.y2, l.x1, l.y1])
  for (const [ax, ay, bx, by] of heads) {
    page.drawSvgPath(arrowHead(ax, ay, bx, by, l.width).d, {
      x: m.originX,
      y: m.originY,
      color: c,
      opacity: l.opacity,
    })
  }
}

async function drawImage(doc: PDFDocument, page: PDFPage, im: ImageObj) {
  const m = mapper(page)
  const img = await doc.embedPng(im.src)
  page.drawImage(img, {
    x: m.x(im.x),
    y: m.y(im.y + im.h),
    width: im.w,
    height: im.h,
    blendMode: im.blend ? BlendMode.Multiply : undefined,
  })
}

export function download(bytes: Uint8Array, filename: string) {
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
