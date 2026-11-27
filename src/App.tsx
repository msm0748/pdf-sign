import { useCallback, useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { openPdf } from './lib/pdfjs'
import type { DrawOpts, ImageObj, ImportedAnnot, LineOpts, Obj, PageSize, StaticImage, TextOpts, Tool } from './types'
import { importAnnotations, loadAnnotationSource } from './lib/annotations'
import { useObjectHistory } from './lib/history'
import { useZoomPan } from './lib/useZoomPan'
import { download, exportPdf } from './lib/exportPdf'
import { objectBounds, translate, uid } from './lib/geometry'
import type { Signature } from './lib/signature'
import { PageView } from './components/PageView'
import { Toolbar } from './components/Toolbar'
import { Thumbnails } from './components/Thumbnails'
import { OptionsBar } from './components/OptionsBar'
import { SignatureModal } from './components/SignatureModal'
import './App.css'

interface Doc {
  name: string
  bytes: Uint8Array // untouched copy for pdf-lib (pdf.js takes ownership of its own copy)
  pdf: PDFDocumentProxy
  pages: PDFPageProxy[]
  sizes: PageSize[]
  statics: StaticImage[][] // per page: annotations shown but not editable (form fields)
  imported: ImportedAnnot[] // annotations from the file that became editable objects
}

/** Default color for every tool (matches the black swatch in the palettes). */
const DEFAULT_COLOR = '#111111'
/** The highlighter starts yellow (the palette's yellow swatch). */
const DEFAULT_HIGHLIGHT = '#f2a900'

const ZOOMS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5]

export default function App() {
  const [doc, setDoc] = useState<Doc | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [tool, setTool] = useState<Tool>('select')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [scale, setScale] = useState(1.25)
  const [showSign, setShowSign] = useState(false)
  const [saving, setSaving] = useState(false)
  const [currentPage, setCurrentPage] = useState(0)
  const [textOpts, setTextOpts] = useState<TextOpts>({
    font: 'Helvetica',
    size: 18,
    color: DEFAULT_COLOR,
    fill: null,
    opacity: 1,
    align: 'left',
  })
  const [drawOpts, setDrawOpts] = useState<DrawOpts>({
    mode: 'pen',
    color: DEFAULT_COLOR,
    highlightColor: DEFAULT_HIGHLIGHT,
    width: 2,
  })
  const [lineOpts, setLineOpts] = useState<LineOpts>({
    color: DEFAULT_COLOR,
    width: 3,
    opacity: 1,
    start: 'none',
    end: 'none',
    style: 'solid',
  })
  const history = useObjectHistory()
  const { objects } = history
  const scrollRef = useRef<HTMLDivElement>(null)
  const selected = objects.find((o) => o.id === selectedId)

  async function openFile(file: File) {
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setError('PDF 파일만 열 수 있어요.')
      return
    }
    setLoading(true)
    setError('')
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const pdf = await openPdf(bytes.slice())
      const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)))
      const sizes = pages.map((p) => {
        const v = p.getViewport({ scale: 1, rotation: 0 })
        return { width: v.width, height: v.height }
      })
      // Bring annotations made in other apps in as editable objects.
      const statics: StaticImage[][] = []
      const imported: ImportedAnnot[] = []
      const initial: Obj[] = []
      const source = await loadAnnotationSource(bytes).catch(() => undefined)
      for (let i = 0; i < pages.length; i++) {
        const r = await importAnnotations(pages[i], i, source).catch((err) => {
          console.warn(`Could not import annotations on page ${i + 1}`, err)
          return { objects: [], statics: [], imported: [] }
        })
        statics.push(r.statics)
        imported.push(...r.imported)
        initial.push(...r.objects)
      }
      await doc?.pdf.loadingTask.destroy()
      history.reset(initial)
      setSelectedId(null)
      setEditingId(null)
      setTool('select')
      setCurrentPage(0)
      setDoc({ name: file.name, bytes, pdf, pages, sizes, statics, imported })
    } catch (e) {
      const msg = (e as Error).name === 'PasswordException' ? '암호가 걸린 PDF는 열 수 없어요.' : 'PDF를 열 수 없어요. 파일이 손상되었을 수 있어요.'
      setError(msg)
    } finally {
      setLoading(false)
    }
  }

  // ---- option changes apply to the tool defaults and to the selected object ----
  const patchSelected = (type: Obj['type'], patch: Partial<Obj>) => {
    if (!selected || selected.type !== type || !Object.keys(patch).length) return
    history.commit((cur) => cur.map((o) => (o.id === selected.id ? ({ ...o, ...patch } as Obj) : o)))
  }
  const onText = (p: Partial<TextOpts>) => {
    setTextOpts((o) => ({ ...o, ...p }))
    patchSelected('text', p)
  }
  const onDraw = (p: Partial<DrawOpts>) => {
    const { color, ...rest } = p
    if (color) {
      // The color picked applies to the highlighter or the pen, whichever is in use
      // (or whichever the selected stroke was drawn with).
      const highlighter = selected?.type === 'ink' ? selected.highlighter : drawOpts.mode === 'highlighter'
      setDrawOpts((o) => ({ ...o, ...rest, [highlighter ? 'highlightColor' : 'color']: color }))
    } else {
      setDrawOpts((o) => ({ ...o, ...rest }))
    }
    patchSelected('ink', {
      ...(color ? { color } : {}),
      ...(p.width !== undefined ? { width: p.width } : {}),
    })
  }
  const onLine = (p: Partial<LineOpts>) => {
    setLineOpts((o) => ({ ...o, ...p }))
    patchSelected('line', p)
  }

  const deleteSelected = useCallback(() => {
    if (!selectedId) return
    history.commit((cur) => cur.filter((o) => o.id !== selectedId))
    setSelectedId(null)
    setEditingId(null)
  }, [history, selectedId])

  // ---- copy / paste ----
  // App-internal clipboard: the copied object and how many times it was pasted,
  // so repeated pastes cascade instead of stacking exactly on top of each other.
  const clipboard = useRef<{ obj: Obj; pastes: number } | null>(null)

  const copySelected = () => {
    if (!selected) return false
    const { origin: _origin, ...copy } = selected
    clipboard.current = { obj: copy as Obj, pastes: 0 }
    return true
  }

  const paste = () => {
    const clip = clipboard.current
    if (!clip || !doc) return
    // Paste onto the page in view; offset only when it lands on the source page.
    const page = currentPage
    const size = doc.sizes[page]
    clip.pastes += 1
    const step = page === clip.obj.page ? 12 * clip.pastes : 0
    let obj = translate({ ...clip.obj, id: uid(), page }, step, step)
    // Keep it on the page.
    const b = objectBounds(obj)
    const dx = b.x1 > size.width ? size.width - b.x1 : b.x0 < 0 ? -b.x0 : 0
    const dy = b.y1 > size.height ? size.height - b.y1 : b.y0 < 0 ? -b.y0 : 0
    if (dx || dy) obj = translate(obj, dx, dy)
    history.commit((cur) => [...cur, obj])
    setTool('select')
    setEditingId(null)
    setSelectedId(obj.id)
  }

  const duplicateSelected = () => {
    if (copySelected()) paste()
  }

  const cutSelected = () => {
    if (copySelected()) deleteSelected()
  }

  const changeTool = useCallback((t: Tool) => {
    setTool(t)
    setSelectedId(null)
    setEditingId(null)
  }, [])

  function placeSignature(sig: Signature) {
    if (!doc) return
    const page = currentPage
    const size = doc.sizes[page]
    const w = Math.min(sig.width, 180, size.width * 0.6)
    const h = (w * sig.height) / sig.width
    // Center it in the visible part of the current page.
    const el = scrollRef.current!.querySelector<HTMLElement>(`[data-page="${page}"]`)!
    const pr = el.getBoundingClientRect()
    const vr = scrollRef.current!.getBoundingClientRect()
    const midY = ((Math.max(pr.top, vr.top) + Math.min(pr.bottom, vr.bottom)) / 2 - pr.top) / scale
    const obj: ImageObj = {
      id: uid(),
      type: 'image',
      page,
      x: (size.width - w) / 2,
      y: Math.min(Math.max(0, midY - h / 2), size.height - h),
      w,
      h,
      src: sig.src,
    }
    history.commit((cur) => [...cur, obj])
    setShowSign(false)
    setTool('select')
    setSelectedId(obj.id)
  }

  async function save() {
    if (!doc) return
    ;(document.activeElement as HTMLElement | null)?.blur()
    setSaving(true)
    setError('')
    try {
      // Let a text box that was just blurred record its edit first.
      await new Promise((r) => setTimeout(r, 0))
      const bytes = await exportPdf(doc.bytes, objectsRef.current, doc.imported)
      download(bytes, doc.name.replace(/\.pdf$/i, '') + '_signed.pdf')
    } catch (e) {
      console.error(e)
      setError('PDF를 저장하지 못했어요. ' + (e as Error).message)
    } finally {
      setSaving(false)
    }
  }
  const objectsRef = useRef(objects)
  useEffect(() => {
    objectsRef.current = objects
  }, [objects])

  const { zoomTo, handMode, setHandMode, panActive, panning, panHandlers } = useZoomPan(scrollRef, scale, setScale, !!doc)

  /** Buttons and ⌘+/⌘- step through ZOOMS, from wherever wheel zoom left off. */
  const zoom = (dir: 1 | -1) => {
    const next = dir > 0 ? ZOOMS.find((z) => z > scale + 0.001) : [...ZOOMS].reverse().find((z) => z < scale - 0.001)
    if (next) zoomTo(next)
  }

  // ---- keyboard shortcuts ----
  useEffect(() => {
    if (!doc) return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (showSign || t.closest('input, textarea, select')) return
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) history.redo()
        else history.undo()
        setSelectedId(null)
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        history.redo()
      } else if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault()
        save()
      } else if (mod && e.key.toLowerCase() === 'c' && selected) {
        e.preventDefault()
        copySelected()
      } else if (mod && e.key.toLowerCase() === 'x' && selected) {
        e.preventDefault()
        cutSelected()
      } else if (mod && e.key.toLowerCase() === 'v' && clipboard.current) {
        e.preventDefault()
        paste()
      } else if (mod && e.key.toLowerCase() === 'd' && selected) {
        e.preventDefault()
        duplicateSelected()
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        e.preventDefault()
        deleteSelected()
      } else if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault()
        zoom(1)
      } else if (mod && e.key === '-') {
        e.preventDefault()
        zoom(-1)
      } else if (mod && e.key === '0') {
        e.preventDefault()
        zoomTo(1)
      } else if (e.key === 'Escape') {
        setSelectedId(null)
      } else if (!mod && !e.altKey && e.key.toLowerCase() === 'h') {
        setHandMode((v) => !v)
      } else if (!mod && !e.altKey) {
        const map: Record<string, Tool> = { v: 'select', t: 'text', d: 'draw', l: 'line' }
        const k = e.key.toLowerCase()
        if (map[k]) {
          changeTool(map[k])
          setHandMode(false)
        }
        else if (k === 's') setShowSign(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // ---- track which page is in view ----
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !doc) return
    const onScroll = () => {
      const mid = el.getBoundingClientRect().top + el.clientHeight / 2
      const pages = el.querySelectorAll<HTMLElement>('.page')
      for (const p of pages) {
        const r = p.getBoundingClientRect()
        if (r.bottom >= mid) {
          setCurrentPage(Number(p.dataset.page))
          break
        }
      }
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [doc])

  const goToPage = (i: number) => {
    // Scroll the viewer only (scrollIntoView would also scroll its ancestors).
    const viewer = scrollRef.current
    const el = viewer?.querySelector<HTMLElement>(`[data-page="${i}"]`)
    if (!viewer || !el) return
    const delta = el.getBoundingClientRect().top - viewer.getBoundingClientRect().top - 24
    viewer.scrollBy({ top: delta, behavior: 'smooth' })
  }

  if (!doc) {
    return <UploadScreen loading={loading} error={error} onFile={openFile} />
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img className="logo" src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" />
          <span className="filename" title={doc.name}>
            {doc.name}
          </span>
        </div>
        <div className="top-actions">
          <label className="btn ghost">
            다른 PDF 열기
            <input type="file" accept="application/pdf,.pdf" hidden onChange={(e) => e.target.files?.[0] && openFile(e.target.files[0])} />
          </label>
          <button className="btn primary" onClick={save} disabled={saving}>
            {saving ? '저장 중…' : '저장 및 다운로드'}
          </button>
        </div>
      </header>

      <Toolbar
        tool={tool}
        setTool={(t) => {
          changeTool(t)
          setHandMode(false)
        }}
        onSign={() => setShowSign(true)}
        canUndo={history.canUndo}
        canRedo={history.canRedo}
        onUndo={() => {
          history.undo()
          setSelectedId(null)
        }}
        onRedo={() => {
          history.redo()
          setSelectedId(null)
        }}
      />
      <OptionsBar
        tool={tool}
        selected={selected}
        textOpts={textOpts}
        drawOpts={drawOpts}
        lineOpts={lineOpts}
        onText={onText}
        onDraw={onDraw}
        onLine={onLine}
        onDelete={deleteSelected}
        onDuplicate={duplicateSelected}
      />
      {error && (
        <div className="banner error" role="alert">
          {error}
          <button className="icon-btn" aria-label="닫기" onClick={() => setError('')}>
            ✕
          </button>
        </div>
      )}

      <div className="workspace">
        <Thumbnails pages={doc.pages} sizes={doc.sizes} statics={doc.statics} objects={objects} current={currentPage} onSelect={goToPage} />
        <main
        className={`viewer ${panActive ? 'pan' : ''} ${panning ? 'panning' : ''}`}
        ref={scrollRef}
        {...panHandlers}
      >
        {doc.pages.map((page, i) => (
          <PageView
            key={i}
            page={page}
            index={i}
            size={doc.sizes[i]}
            statics={doc.statics[i]}
            scale={scale}
            tool={tool}
            objects={objects.filter((o) => o.page === i)}
            history={history}
            selectedId={selectedId}
            editingId={editingId}
            textOpts={textOpts}
            drawOpts={drawOpts}
            lineOpts={lineOpts}
            onSelect={setSelectedId}
            onEdit={setEditingId}
          />
        ))}
        </main>
      </div>

      <div className="pager">
        <span>페이지</span>
        <button className="icon-btn" aria-label="이전 페이지" disabled={currentPage === 0} onClick={() => goToPage(currentPage - 1)}>
          ‹
        </button>
        <span className="num-label">
          {currentPage + 1} / {doc.pages.length}
        </span>
        <button
          className="icon-btn"
          aria-label="다음 페이지"
          disabled={currentPage >= doc.pages.length - 1}
          onClick={() => goToPage(currentPage + 1)}
        >
          ›
        </button>
        <span className="sep" />
        <button
          className={`icon-btn ${handMode ? 'active' : ''}`}
          aria-label="손 도구"
          aria-pressed={handMode}
          title="손 도구: 끌어서 화면 이동 (H, 또는 Space 누른 채 드래그)"
          onClick={() => setHandMode((v) => !v)}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11.5v-7a1.5 1.5 0 0 1 3 0V12M14 6.5a1.5 1.5 0 0 1 3 0V12M17 8.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-2c-2.5 0-4-1-5.5-3L4 14.5a1.6 1.6 0 0 1 2.4-2L8 14" />
          </svg>
        </button>
        <span className="sep" />
        <button className="icon-btn" aria-label="축소" onClick={() => zoom(-1)}>
          −
        </button>
        <button className="num-label zoom-reset" title="100%로 (⌘0)" onClick={() => zoomTo(1)}>
          {Math.round(scale * 100)}%
        </button>
        <button className="icon-btn" aria-label="확대" onClick={() => zoom(1)}>
          +
        </button>
      </div>

      {showSign && <SignatureModal onClose={() => setShowSign(false)} onPlace={placeSignature} />}
    </div>
  )
}

function UploadScreen({ loading, error, onFile }: { loading: boolean; error: string; onFile: (f: File) => void }) {
  const [over, setOver] = useState(false)
  return (
    <div className="upload-screen">
      <h1>PDF 서명</h1>
      <p className="lead">PDF에 서명하고, 텍스트와 선, 그림을 추가하세요. 파일은 브라우저 밖으로 나가지 않아요.</p>
      <label
        className={`dropzone ${over ? 'over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          const f = e.dataTransfer.files[0]
          if (f) onFile(f)
        }}
      >
        <input type="file" accept="application/pdf,.pdf" hidden onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
        <strong>{loading ? '여는 중…' : 'PDF 파일을 여기에 끌어다 놓으세요'}</strong>
        <span>또는</span>
        <span className="btn primary">파일 선택</span>
      </label>
      {error && <p className="error">{error}</p>}
    </div>
  )
}
