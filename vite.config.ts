import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, normalize } from 'node:path'

/**
 * pdf.js loads extra data at runtime: CMaps (needed for CJK text in fonts that are
 * not embedded, e.g. Korean HWP exports), standard font data, WASM image decoders
 * (JPEG 2000 / JBIG2, common in scans) and ICC color profiles. Without them that
 * content silently disappears. This serves them in dev and copies them on build.
 */
function pdfjsAssets(): Plugin {
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
  const dirs = ['cmaps', 'standard_fonts', 'wasm', 'iccs']
  const base = '/pdfjs/'
  return {
    name: 'pdfjs-assets',
    configureServer(server) {
      server.middlewares.use(base, (req, res, next) => {
        const rel = normalize(decodeURIComponent((req.url ?? '').split('?')[0])).replace(/^[/\\]+/, '')
        const top = rel.split(/[/\\]/)[0]
        const file = join(root, rel)
        if (!dirs.includes(top) || !file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) return next()
        res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream')
        createReadStream(file).pipe(res)
      })
    },
    generateBundle() {
      for (const dir of dirs) {
        const abs = join(root, dir)
        if (!existsSync(abs)) continue
        for (const name of readdirSync(abs)) {
          this.emitFile({ type: 'asset', fileName: `pdfjs/${dir}/${name}`, source: readFileSync(join(abs, name)) })
        }
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), pdfjsAssets()],
})
