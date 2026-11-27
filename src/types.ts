// All coordinates are in PDF points, relative to the page's top-left corner
// (y grows downward). Conversion to PDF's bottom-left space happens on export.

export type Tool = 'select' | 'text' | 'draw' | 'line' | 'sign'

export type StdFont = 'Helvetica' | 'Times' | 'Courier'
export type Align = 'left' | 'center' | 'right'
export type PenMode = 'pen' | 'highlighter' | 'eraser'
export type LineCap = 'none' | 'arrow'
export type LineStyle = 'solid' | 'dashed' | 'dotted'

interface Base {
  id: string
  page: number // 0-based
}

export interface TextObj extends Base {
  type: 'text'
  x: number
  y: number
  text: string
  font: StdFont
  size: number
  color: string
  fill: string | null
  opacity: number
  align: Align
}

export interface InkObj extends Base {
  type: 'ink'
  points: number[] // flat [x0, y0, x1, y1, ...]
  color: string
  width: number
  opacity: number
  highlighter: boolean
}

export interface LineObj extends Base {
  type: 'line'
  x1: number
  y1: number
  x2: number
  y2: number
  color: string
  width: number
  opacity: number
  start: LineCap
  end: LineCap
  style: LineStyle
}

export interface ImageObj extends Base {
  type: 'image'
  x: number
  y: number
  w: number
  h: number
  src: string // PNG data URL
}

export type Obj = TextObj | InkObj | LineObj | ImageObj

export interface TextOpts {
  font: StdFont
  size: number
  color: string
  fill: string | null
  opacity: number
  align: Align
}

export interface DrawOpts {
  mode: PenMode
  color: string
  width: number
}

export interface LineOpts {
  color: string
  width: number
  opacity: number
  start: LineCap
  end: LineCap
  style: LineStyle
}

export interface PageSize {
  width: number
  height: number
}
