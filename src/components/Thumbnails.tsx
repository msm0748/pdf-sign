import { memo, useEffect, useRef, useState } from 'react'
import { AnnotationMode, type PDFPageProxy } from 'pdfjs-dist'
import type { Obj, PageSize, StaticImage } from '../types'
import { CSS_FONT, LINE_HEIGHT } from '../lib/fonts'
import { arrowHead, dashArray, inkPath, shaftEnds } from '../lib/geometry'

const THUMB_WIDTH = 120

interface Props {
  pages: PDFPageProxy[]
  sizes: PageSize[]
  statics: StaticImage[][]
  objects: Obj[]
  current: number
  onSelect: (index: number) => void
}

export function Thumbnails({ pages, sizes, statics, objects, current, onSelect }: Props) {
  const listRef = useRef<HTMLDivElement>(null)

  // Keep the current page's thumbnail in view as the document scrolls.
  // Scroll only the list itself: scrollIntoView would also scroll ancestors, and can
  // shift the whole (overflow: hidden) app while the user is dragging something.
  useEffect(() => {
    const list = listRef.current
    const el = list?.querySelector<HTMLElement>(`[data-thumb="${current}"]`)
    if (!list || !el) return
    const top = el.offsetTop // .thumbs-list is the offset parent (position: relative)
    const bottom = top + el.offsetHeight
    if (top < list.scrollTop) list.scrollTop = top - 8
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 8
  }, [current])

  return (
    <aside className="thumbs" aria-label="페이지 목록">
      <div className="thumbs-head">전체 {pages.length}페이지</div>
      <div className="thumbs-list" ref={listRef}>
        {pages.map((page, i) => (
          <button
            key={i}
            data-thumb={i}
            className={`thumb ${i === current ? 'active' : ''}`}
            aria-label={`${i + 1}페이지로 이동`}
            aria-current={i === current ? 'page' : undefined}
            onClick={() => onSelect(i)}
          >
            <Thumb page={page} size={sizes[i]} statics={statics[i]} objects={objects.filter((o) => o.page === i)} />
            <span className="thumb-num">{i + 1}</span>
          </button>
        ))}
      </div>
    </aside>
  )
}

const Thumb = memo(function Thumb({
  page,
  size,
  statics,
  objects,
}: {
  page: PDFPageProxy
  size: PageSize
  statics: StaticImage[]
  objects: Obj[]
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const scale = THUMB_WIDTH / size.width
  const height = size.height * scale

  useEffect(() => {
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setVisible(true), { rootMargin: '400px 0px' })
    io.observe(boxRef.current!)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    if (!visible) return
    const canvas = canvasRef.current!
    const dpr = window.devicePixelRatio || 1
    const viewport = page.getViewport({ scale: scale * dpr, rotation: 0 })
    canvas.width = Math.floor(viewport.width)
    canvas.height = Math.floor(viewport.height)
    const task = page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE })
    task.promise.catch(() => {})
    return () => task.cancel()
  }, [page, scale, visible])

  return (
    <div className="thumb-page" ref={boxRef} style={{ width: THUMB_WIDTH, height }}>
      <canvas ref={canvasRef} style={{ width: THUMB_WIDTH, height }} />
      {(objects.length > 0 || statics.length > 0) && <MiniObjects objects={objects} statics={statics} size={size} />}
    </div>
  )
})

/** A simplified, non-interactive drawing of the page's added objects. */
function MiniObjects({ objects, statics, size }: { objects: Obj[]; statics: StaticImage[]; size: PageSize }) {
  return (
    <svg className="thumb-objects" viewBox={`0 0 ${size.width} ${size.height}`} aria-hidden>
      {statics.map((st, i) => (
        <image key={`s${i}`} href={st.src} x={st.x} y={st.y} width={st.w} height={st.h} preserveAspectRatio="none" />
      ))}
      {objects.map((o) => {
        switch (o.type) {
          case 'ink':
            return (
              <path
                key={o.id}
                d={inkPath(o.points)}
                fill="none"
                stroke={o.color}
                strokeOpacity={o.opacity}
                strokeWidth={o.width}
                strokeLinecap="round"
                strokeLinejoin="round"
                style={o.highlighter ? { mixBlendMode: 'multiply' } : undefined}
              />
            )
          case 'line': {
            const s = shaftEnds(o)
            return (
              <g key={o.id} opacity={o.opacity}>
                <line
                  x1={s.x1}
                  y1={s.y1}
                  x2={s.x2}
                  y2={s.y2}
                  stroke={o.color}
                  strokeWidth={o.width}
                  strokeDasharray={dashArray(o.style, o.width)?.join(' ')}
                  strokeLinecap={o.style === 'dotted' ? 'round' : 'butt'}
                />
                {o.end === 'arrow' && <path d={arrowHead(o.x1, o.y1, o.x2, o.y2, o.width).d} fill={o.color} />}
                {o.start === 'arrow' && <path d={arrowHead(o.x2, o.y2, o.x1, o.y1, o.width).d} fill={o.color} />}
              </g>
            )
          }
          case 'image':
            return (
              <image
                key={o.id}
                href={o.src}
                x={o.x}
                y={o.y}
                width={o.w}
                height={o.h}
                preserveAspectRatio="none"
                style={o.blend ? { mixBlendMode: o.blend } : undefined}
              />
            )
          case 'text':
            return (
              <text
                key={o.id}
                x={o.x}
                y={o.y}
                fontFamily={CSS_FONT[o.font]}
                fontSize={o.size}
                fill={o.color}
                opacity={o.opacity}
                dominantBaseline="hanging"
              >
                {o.text.split('\n').map((line, i) => (
                  <tspan key={i} x={o.x} y={o.y + i * o.size * LINE_HEIGHT + o.size * 0.1}>
                    {line}
                  </tspan>
                ))}
              </text>
            )
        }
      })}
    </svg>
  )
}
