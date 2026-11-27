import type { StdFont } from '../types'

/** CSS stacks that match pdf-lib's standard 14 fonts as closely as possible. */
export const CSS_FONT: Record<StdFont, string> = {
  Helvetica: 'Helvetica, Arial, sans-serif',
  Times: '"Times New Roman", Times, serif',
  Courier: '"Courier New", Courier, monospace',
}

export const FONT_LABEL: Record<StdFont, string> = {
  Helvetica: 'Helvetica',
  Times: 'Times New Roman',
  Courier: 'Courier',
}

export const LINE_HEIGHT = 1.2

let measureCtx: CanvasRenderingContext2D | null = null

/** Width and height (in points) of a multi-line text block. */
export function measureText(text: string, font: StdFont, size: number) {
  measureCtx ??= document.createElement('canvas').getContext('2d')!
  measureCtx.font = `${size}px ${CSS_FONT[font]}`
  const lines = text.split('\n')
  const width = Math.max(size * 0.5, ...lines.map((l) => measureCtx!.measureText(l).width))
  return { width, height: lines.length * size * LINE_HEIGHT, lines }
}

/** Handwriting fonts offered for typed signatures (bundled via @fontsource). */
export const SIGNATURE_FONTS = [
  'Dancing Script',
  'Great Vibes',
  'Pacifico',
  'Caveat',
  'Satisfy',
  'Sacramento',
  'Allura',
  'Homemade Apple',
]
