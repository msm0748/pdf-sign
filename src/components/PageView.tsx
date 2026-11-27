import { useEffect, useRef, useState } from 'react'
import { AnnotationMode, type PDFPageProxy } from 'pdfjs-dist'
import type { StaticImage, DrawOpts, ImageObj, InkObj, LineObj, Obj, PageSize, TextObj, TextOpts, LineOpts, Tool } from '../types'
import type { ObjectHistory } from '../lib/history'
import { CSS_FONT, LINE_HEIGHT, measureText } from '../lib/fonts'
import { arrowHead, dashArray, distToPolyline, inkPath, shaftEnds, uid } from '../lib/geometry'

type Gesture =
  | { kind: 'ink'; id: string }
  | { kind: 'erase' }
  | { kind: 'line'; id: string }
  | { kind: 'move'; id: string; sx: number; sy: number; orig: Obj; moved: boolean; wasSelected: boolean }
  | { kind: 'resize'; id: string; sx: number; sy: number; orig: TextObj | ImageObj }
  | { kind: 'endpoint'; id: string; which: 1 | 2 }

interface Props {
  page: PDFPageProxy
  index: number
  size: PageSize
  statics: StaticImage[]
  scale: number
  tool: Tool
  objects: Obj[]
  history: ObjectHistory
  selectedId: string | null
  editingId: string | null
  textOpts: TextOpts
  drawOpts: DrawOpts
  lineOpts: LineOpts
  onSelect: (id: string | null) => void
  onEdit: (id: string | null) => void
}

export function PageView(props: Props) {
  const { page, index, size, scale, tool, objects, history, selectedId, editingId } = props
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const [visible, setVisible] = useState(false)

  // Render the page only once it is near the viewport.
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setVisible(true), {
      rootMargin: '800px 0px',
    })
    io.observe(wrapRef.current!)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    if (!visible) return
    const canvas = canvasRef.current!
    let task: ReturnType<PDFPageProxy['render']> | null = null
    // While zooming, the old bitmap is stretched by CSS; re-render once zooming pauses.
    const delay = canvas.width ? 120 : 0
    const timer = setTimeout(() => {
      // Render off-screen, then copy, so the visible canvas never flashes blank.
      const dpr = window.devicePixelRatio || 1
      const viewport = page.getViewport({ scale: scale * dpr, rotation: 0 })
      const off = document.createElement('canvas')
      off.width = Math.floor(viewport.width)
      off.height = Math.floor(viewport.height)
      // Annotations are drawn by the app (as objects or static pictures), not by pdf.js.
      task = page.render({ canvas: off, viewport, annotationMode: AnnotationMode.DISABLE })
      task.promise
        .then(() => {
          canvas.width = off.width
          canvas.height = off.height
          canvas.getContext('2d')!.drawImage(off, 0, 0)
        })
        .catch(() => {}) // cancelled when zoom changes again
    }, delay)
    return () => {
      clearTimeout(timer)
      task?.cancel()
    }
  }, [page, scale, visible])

  const pt = (e: { clientX: number; clientY: number }) => {
    const r = overlayRef.current!.getBoundingClientRect()
    return {
      x: Math.min(size.width, Math.max(0, (e.clientX - r.left) / scale)),
      y: Math.min(size.height, Math.max(0, (e.clientY - r.top) / scale)),
    }
  }

  const update = (id: string, fn: (o: Obj) => Obj) =>
    history.preview((cur) => cur.map((o) => (o.id === id ? fn(o) : o)))

  // ---- pointer handling on empty page area ----
  function onPointerDown(e: React.PointerEvent) {
    if (e.button !== 0) return
    finishEditing()
    const p = pt(e)
    const { textOpts, drawOpts, lineOpts } = props

    if (tool === 'text') {
      e.preventDefault()
      const obj: TextObj = {
        id: uid(),
        type: 'text',
        page: index,
        x: p.x,
        y: Math.max(0, p.y - (textOpts.size * LINE_HEIGHT) / 2),
        text: '',
        ...textOpts,
      }
      history.preview((cur) => [...cur, obj])
      props.onSelect(obj.id)
      props.onEdit(obj.id)
      return
    }

    if (tool === 'draw') {
      overlayRef.current!.setPointerCapture(e.pointerId)
      if (drawOpts.mode === 'eraser') {
        gesture.current = { kind: 'erase' }
        erase(p.x, p.y)
        return
      }
      const hl = drawOpts.mode === 'highlighter'
      const obj: InkObj = {
        id: uid(),
        type: 'ink',
        page: index,
        points: [p.x, p.y],
        color: drawOpts.color,
        width: hl ? drawOpts.width * 4 : drawOpts.width,
        opacity: hl ? 0.4 : 1,
        highlighter: hl,
      }
      history.preview((cur) => [...cur, obj])
      gesture.current = { kind: 'ink', id: obj.id }
      return
    }

    if (tool === 'line') {
      overlayRef.current!.setPointerCapture(e.pointerId)
      const obj: LineObj = { id: uid(), type: 'line', page: index, x1: p.x, y1: p.y, x2: p.x, y2: p.y, ...lineOpts }
      history.preview((cur) => [...cur, obj])
      gesture.current = { kind: 'line', id: obj.id }
      return
    }

    props.onSelect(null)
  }

  function erase(x: number, y: number) {
    const r = 6 / scale
    history.preview((cur) =>
      cur.filter((o) => !(o.page === index && o.type === 'ink' && distToPolyline(x, y, o.points) <= r + o.width / 2)),
    )
  }

  function onPointerMove(e: React.PointerEvent) {
    const g = gesture.current
    if (!g) return
    const p = pt(e)
    if (g.kind === 'erase') erase(p.x, p.y)
    else if (g.kind === 'ink') {
      update(g.id, (o) => {
        const ink = o as InkObj
        const n = ink.points.length
        if (Math.hypot(p.x - ink.points[n - 2], p.y - ink.points[n - 1]) < 0.8 / scale) return o
        return { ...ink, points: [...ink.points, p.x, p.y] }
      })
    } else if (g.kind === 'line' || g.kind === 'endpoint') {
      const which = g.kind === 'line' ? 2 : g.which
      update(g.id, (o) => {
        const l = o as LineObj
        const [ox, oy] = which === 2 ? [l.x1, l.y1] : [l.x2, l.y2]
        let { x, y } = p
        if (e.shiftKey) {
          // snap to 45° steps
          const a = Math.round(Math.atan2(y - oy, x - ox) / (Math.PI / 4)) * (Math.PI / 4)
          const d = Math.hypot(x - ox, y - oy)
          x = ox + d * Math.cos(a)
          y = oy + d * Math.sin(a)
        }
        return which === 2 ? { ...l, x2: x, y2: y } : { ...l, x1: x, y1: y }
      })
    } else if (g.kind === 'move') {
      const dx = p.x - g.sx
      const dy = p.y - g.sy
      if (!g.moved && Math.hypot(dx, dy) * scale < 3) return
      g.moved = true
      update(g.id, () => translate(g.orig, dx, dy))
    } else if (g.kind === 'resize') {
      const o = g.orig
      if (o.type === 'image') {
        const w = Math.max(12, o.w + (p.x - g.sx))
        update(g.id, () => ({ ...o, w, h: (w * o.h) / o.w }))
      } else {
        const box = measureText(o.text || ' ', o.font, o.size)
        const k = Math.max(0.2, (box.width + (p.x - g.sx)) / box.width)
        update(g.id, () => ({ ...o, size: Math.round(Math.min(200, Math.max(4, o.size * k)) * 2) / 2 }))
      }
    }
  }

  function onPointerUp() {
    const g = gesture.current
    gesture.current = null
    if (!g) return
    if (g.kind === 'line') {
      const l = objects.find((o) => o.id === g.id) as LineObj | undefined
      if (!l || Math.hypot(l.x2 - l.x1, l.y2 - l.y1) * scale < 4) {
        history.cancelPreview()
        return
      }
      history.endPreview()
      props.onSelect(g.id)
      return
    }
    if (g.kind === 'move' && !g.moved) {
      history.cancelPreview()
      // Clicking an already-selected text box starts editing it.
      if (g.wasSelected && g.orig.type === 'text') props.onEdit(g.id)
      return
    }
    history.endPreview()
  }

  // ---- pointer handling on objects ----
  const interactive = tool !== 'draw'

  function startMove(e: React.PointerEvent, o: Obj) {
    if (!interactive || e.button !== 0 || editingId === o.id) return
    e.stopPropagation()
    e.preventDefault()
    finishEditing()
    overlayRef.current!.setPointerCapture(e.pointerId)
    const p = pt(e)
    gesture.current = { kind: 'move', id: o.id, sx: p.x, sy: p.y, orig: o, moved: false, wasSelected: selectedId === o.id }
    props.onSelect(o.id)
  }

  function startResize(e: React.PointerEvent, o: TextObj | ImageObj) {
    e.stopPropagation()
    e.preventDefault()
    overlayRef.current!.setPointerCapture(e.pointerId)
    const p = pt(e)
    gesture.current = { kind: 'resize', id: o.id, sx: p.x, sy: p.y, orig: o }
  }

  function startEndpoint(e: React.PointerEvent, o: LineObj, which: 1 | 2) {
    e.stopPropagation()
    e.preventDefault()
    overlayRef.current!.setPointerCapture(e.pointerId)
    gesture.current = { kind: 'endpoint', id: o.id, which }
  }

  const vectors = objects.filter((o): o is InkObj | LineObj => o.type === 'ink' || o.type === 'line')
  const boxes = objects.filter((o): o is TextObj | ImageObj => o.type === 'text' || o.type === 'image')
  const selected = objects.find((o) => o.id === selectedId)

  return (
    <div
      ref={wrapRef}
      className="page"
      data-page={index}
      style={{ width: size.width * scale, height: size.height * scale }}
    >
      <canvas ref={canvasRef} style={{ width: size.width * scale, height: size.height * scale }} />
      {props.statics.map((st, i) => (
        <img
          key={i}
          className="static-annot"
          src={st.src}
          alt=""
          draggable={false}
          style={{ left: st.x * scale, top: st.y * scale, width: st.w * scale, height: st.h * scale }}
        />
      ))}
      <div
        ref={overlayRef}
        className={`overlay tool-${tool}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <svg
          className="vectors"
          width={size.width * scale}
          height={size.height * scale}
          viewBox={`0 0 ${size.width} ${size.height}`}
        >
          {vectors.map((o) =>
            o.type === 'ink' ? (
              <g key={o.id} style={o.highlighter ? { mixBlendMode: 'multiply' } : undefined}>
                <path
                  d={inkPath(o.points)}
                  fill="none"
                  stroke={o.color}
                  strokeOpacity={o.opacity}
                  strokeWidth={o.width}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {interactive && (
                  <path
                    className="hit"
                    d={inkPath(o.points)}
                    strokeWidth={Math.max(o.width, 12 / scale)}
                    onPointerDown={(e) => startMove(e, o)}
                  />
                )}
              </g>
            ) : (
              <LineShape key={o.id} l={o} scale={scale} onPointerDown={interactive ? (e) => startMove(e, o) : undefined} />
            ),
          )}
          {selected?.type === 'ink' && <InkSelection o={selected} scale={scale} />}
        </svg>

        {boxes.map((o) =>
          o.type === 'image' ? (
            <div
              key={o.id}
              className={`obj image ${selectedId === o.id ? 'selected' : ''}`}
              style={{ left: o.x * scale, top: o.y * scale, width: o.w * scale, height: o.h * scale }}
              onPointerDown={(e) => startMove(e, o)}
            >
              <img src={o.src} alt="" draggable={false} style={o.blend ? { mixBlendMode: o.blend } : undefined} />
              {selectedId === o.id && interactive && (
                <span className="handle se" onPointerDown={(e) => startResize(e, o)} />
              )}
            </div>
          ) : (
            <TextBox
              key={o.id}
              o={o}
              scale={scale}
              selected={selectedId === o.id}
              editing={editingId === o.id}
              interactive={interactive}
              onPointerDown={(e) => startMove(e, o)}
              onDoubleClick={() => props.onEdit(o.id)}
              onResize={(e) => startResize(e, o)}
              onChange={(text) => update(o.id, (x) => ({ ...(x as TextObj), text }))}
              onDone={(text) => {
                props.onEdit(null)
                if (!text.trim()) {
                  // A brand-new empty box disappears without leaving an undo step;
                  // an existing box emptied by the user is deleted as one step.
                  history.cancelPreview()
                  history.commit((cur) => (cur.some((x) => x.id === o.id) ? cur.filter((x) => x.id !== o.id) : cur))
                  props.onSelect(null)
                } else history.endPreview()
              }}
            />
          ),
        )}

        {selected?.type === 'line' && interactive && (
          <>
            <span
              className="handle point"
              style={{ left: selected.x1 * scale, top: selected.y1 * scale }}
              onPointerDown={(e) => startEndpoint(e, selected, 1)}
            />
            <span
              className="handle point"
              style={{ left: selected.x2 * scale, top: selected.y2 * scale }}
              onPointerDown={(e) => startEndpoint(e, selected, 2)}
            />
          </>
        )}
      </div>
    </div>
  )
}

/**
 * Pointer handlers call preventDefault, which stops the browser from blurring an
 * open text box. Blur it explicitly so its edit is finished (and recorded) first.
 */
function finishEditing() {
  const el = document.activeElement
  if (el instanceof HTMLTextAreaElement && el.classList.contains('editing')) el.blur()
}

function translate(o: Obj, dx: number, dy: number): Obj {
  switch (o.type) {
    case 'ink':
      return { ...o, points: o.points.map((v, i) => v + (i % 2 ? dy : dx)) }
    case 'line':
      return { ...o, x1: o.x1 + dx, y1: o.y1 + dy, x2: o.x2 + dx, y2: o.y2 + dy }
    default:
      return { ...o, x: o.x + dx, y: o.y + dy }
  }
}

function LineShape({
  l,
  scale,
  onPointerDown,
}: {
  l: LineObj
  scale: number
  onPointerDown?: (e: React.PointerEvent) => void
}) {
  const s = shaftEnds(l)
  return (
    <g opacity={l.opacity}>
      <line
        x1={s.x1}
        y1={s.y1}
        x2={s.x2}
        y2={s.y2}
        stroke={l.color}
        strokeWidth={l.width}
        strokeDasharray={dashArray(l.style, l.width)?.join(' ')}
        strokeLinecap={l.style === 'dotted' ? 'round' : 'butt'}
      />
      {l.end === 'arrow' && <path d={arrowHead(l.x1, l.y1, l.x2, l.y2, l.width).d} fill={l.color} />}
      {l.start === 'arrow' && <path d={arrowHead(l.x2, l.y2, l.x1, l.y1, l.width).d} fill={l.color} />}
      {onPointerDown && (
        <line
          className="hit"
          x1={l.x1}
          y1={l.y1}
          x2={l.x2}
          y2={l.y2}
          strokeWidth={Math.max(l.width, 12 / scale)}
          onPointerDown={onPointerDown}
        />
      )}
    </g>
  )
}

function InkSelection({ o, scale }: { o: InkObj; scale: number }) {
  const xs = o.points.filter((_, i) => i % 2 === 0)
  const ys = o.points.filter((_, i) => i % 2 === 1)
  const pad = o.width / 2 + 3 / scale
  const x = Math.min(...xs) - pad
  const y = Math.min(...ys) - pad
  return (
    <rect
      className="ink-selection"
      x={x}
      y={y}
      width={Math.max(...xs) + pad - x}
      height={Math.max(...ys) + pad - y}
      strokeWidth={1.5 / scale}
      strokeDasharray={`${4 / scale} ${3 / scale}`}
    />
  )
}

function TextBox({
  o,
  scale,
  selected,
  editing,
  interactive,
  onPointerDown,
  onDoubleClick,
  onResize,
  onChange,
  onDone,
}: {
  o: TextObj
  scale: number
  selected: boolean
  editing: boolean
  interactive: boolean
  onPointerDown: (e: React.PointerEvent) => void
  onDoubleClick: () => void
  onResize: (e: React.PointerEvent) => void
  onChange: (text: string) => void
  onDone: (text: string) => void
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const box = measureText(o.text || ' ', o.font, o.size)
  const style: React.CSSProperties = {
    left: o.x * scale,
    top: o.y * scale,
    fontFamily: CSS_FONT[o.font],
    fontSize: o.size * scale,
    lineHeight: LINE_HEIGHT,
    color: o.color,
    background: o.fill ?? 'transparent',
    opacity: o.opacity,
    textAlign: o.align,
  }

  useEffect(() => {
    if (editing) {
      const t = ref.current!
      t.focus()
      t.setSelectionRange(t.value.length, t.value.length)
    }
  }, [editing])

  if (editing) {
    return (
      <textarea
        ref={ref}
        className="obj text editing"
        style={{ ...style, opacity: 1, width: box.width * scale + o.size * scale, height: box.height * scale }}
        value={o.text}
        placeholder="텍스트 입력"
        spellCheck={false}
        onPointerDown={(e) => e.stopPropagation()}
        onChange={(e) => onChange(e.target.value)}
        onBlur={(e) => onDone(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') ref.current!.blur()
          // Home/End at the start/end of the text would otherwise scroll the whole viewer.
          if ((e.key === 'Home' || e.key === 'End') && !e.metaKey && !e.ctrlKey) {
            e.preventDefault()
            const t = ref.current!
            const v = t.value
            const at = t.selectionStart
            const pos = e.key === 'Home' ? v.lastIndexOf('\n', at - 1) + 1 : (v.indexOf('\n', at) + 1 || v.length + 1) - 1
            if (e.shiftKey) t.setSelectionRange(Math.min(pos, t.selectionStart), Math.max(pos, t.selectionEnd))
            else t.setSelectionRange(pos, pos)
          }
          e.stopPropagation()
        }}
      />
    )
  }

  return (
    <div
      className={`obj text ${selected ? 'selected' : ''}`}
      style={{ ...style, width: box.width * scale, height: box.height * scale }}
      onPointerDown={onPointerDown}
      onDoubleClick={interactive ? onDoubleClick : undefined}
    >
      {o.text}
      {selected && interactive && <span className="handle se" onPointerDown={onResize} />}
    </div>
  )
}
