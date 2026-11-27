import {
  BlendMode,
  LineCapStyle,
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib'
import type { ImageObj, InkObj, LineObj, Obj, StdFont, TextObj } from '../types'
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

export async function exportPdf(original: Uint8Array, objects: Obj[]): Promise<Uint8Array> {
  const doc = await PDFDocument.load(original, { ignoreEncryption: true })
  const pages = doc.getPages()
  const fonts = new Map<StdFont, PDFFont>()
  const font = async (f: StdFont) => {
    if (!fonts.has(f)) fonts.set(f, await doc.embedFont(STD[f]))
    return fonts.get(f)!
  }

  for (const obj of objects) {
    const page = pages[obj.page]
    if (!page) continue
    if (obj.type === 'text') await drawText(doc, page, obj, await font(obj.font))
    else if (obj.type === 'ink') drawInk(page, obj)
    else if (obj.type === 'line') drawLine(page, obj)
    else await drawImage(doc, page, obj)
  }
  return doc.save()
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
  page.drawImage(img, { x: m.x(im.x), y: m.y(im.y + im.h), width: im.w, height: im.h })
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
