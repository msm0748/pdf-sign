export interface Signature {
  src: string // PNG data URL, transparent background
  width: number // natural size in CSS px
  height: number
}

/** Crops a canvas to its non-transparent pixels plus a little padding. */
export function trimCanvas(canvas: HTMLCanvasElement, pad = 6): Signature | null {
  const ctx = canvas.getContext('2d')!
  const { width, height } = canvas
  const data = ctx.getImageData(0, 0, width, height).data
  let minX = width, minY = height, maxX = -1, maxY = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) return null
  minX = Math.max(0, minX - pad)
  minY = Math.max(0, minY - pad)
  maxX = Math.min(width - 1, maxX + pad)
  maxY = Math.min(height - 1, maxY + pad)
  const w = maxX - minX + 1
  const h = maxY - minY + 1
  const out = document.createElement('canvas')
  out.width = w
  out.height = h
  out.getContext('2d')!.drawImage(canvas, minX, minY, w, h, 0, 0, w, h)
  return { src: out.toDataURL('image/png'), width: w, height: h }
}

/** Renders a typed name in a handwriting font. Rendered at 3x for a crisp PDF. */
export async function renderTyped(name: string, font: string, color: string): Promise<Signature | null> {
  const k = 3
  const size = 64
  await document.fonts.load(`${size}px "${font}"`, name)
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')!
  ctx.font = `${size * k}px "${font}"`
  const w = ctx.measureText(name).width
  canvas.width = Math.ceil(w + size * k)
  canvas.height = Math.ceil(size * k * 2)
  ctx.font = `${size * k}px "${font}"`
  ctx.fillStyle = color
  ctx.textBaseline = 'middle'
  ctx.fillText(name, (size * k) / 2, canvas.height / 2)
  const sig = trimCanvas(canvas, 4 * k)
  return sig && { ...sig, width: sig.width / k, height: sig.height / k }
}

/** Loads an uploaded image and returns it as a PNG, scaled down if very large. */
export function loadImageFile(file: File): Promise<Signature> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('이미지를 읽을 수 없어요.'))
      img.onload = () => {
        const max = 1200
        const s = Math.min(1, max / Math.max(img.width, img.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(img.width * s)
        canvas.height = Math.round(img.height * s)
        canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
        resolve({ src: canvas.toDataURL('image/png'), width: canvas.width / 2, height: canvas.height / 2 })
      }
      img.src = reader.result as string
    }
    reader.readAsDataURL(file)
  })
}

const KEY = 'pdf-sign:saved-signatures'

export function loadSaved(): Signature[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '[]')
  } catch {
    return []
  }
}

export function saveSignature(sig: Signature) {
  const list = [sig, ...loadSaved().filter((s) => s.src !== sig.src)].slice(0, 6)
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch {
    // Storage full: keep only the newest one.
    localStorage.setItem(KEY, JSON.stringify([sig]))
  }
  return list
}

export function removeSaved(src: string) {
  const list = loadSaved().filter((s) => s.src !== src)
  localStorage.setItem(KEY, JSON.stringify(list))
  return list
}
