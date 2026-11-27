import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

// Data files pdf.js needs for non-embedded CJK fonts, standard fonts, JPEG 2000 /
// JBIG2 images and color profiles. Served from /pdfjs/ by the plugin in vite.config.ts.
const pdfjsBase = new URL(`${import.meta.env.BASE_URL}pdfjs/`, window.location.href).href
const PDFJS_DATA = {
  cMapUrl: `${pdfjsBase}cmaps/`,
  cMapPacked: true,
  standardFontDataUrl: `${pdfjsBase}standard_fonts/`,
  wasmUrl: `${pdfjsBase}wasm/`,
  iccUrl: `${pdfjsBase}iccs/`,
}

/** Opens PDF bytes with pdf.js. pdf.js takes ownership of the buffer, so pass a copy. */
export function openPdf(data: Uint8Array) {
  return pdfjs.getDocument({ data, ...PDFJS_DATA }).promise
}
