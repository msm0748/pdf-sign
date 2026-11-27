import { useEffect, useRef, useState } from 'react'
import { SIGNATURE_FONTS } from '../lib/fonts'
import {
  loadImageFile,
  loadSaved,
  removeSaved,
  renderTyped,
  saveSignature,
  trimCanvas,
  type Signature,
} from '../lib/signature'

type Method = 'saved' | 'type' | 'draw' | 'upload'

const COLORS = [
  { name: '검정', value: '#111111' },
  { name: '빨강', value: '#e53935' },
  { name: '초록', value: '#1e9e4a' },
  { name: '파랑', value: '#1a5fd0' },
]

interface Props {
  onClose: () => void
  onPlace: (sig: Signature) => void
}

export function SignatureModal({ onClose, onPlace }: Props) {
  const [saved, setSaved] = useState<Signature[]>(loadSaved)
  const [method, setMethod] = useState<Method>(saved.length ? 'saved' : 'type')
  const [name, setName] = useState('')
  const [color, setColor] = useState(COLORS[0].value)
  const [font, setFont] = useState(SIGNATURE_FONTS[0])
  const [savedPick, setSavedPick] = useState<Signature | null>(saved[0] ?? null)
  const [upload, setUpload] = useState<Signature | null>(null)
  const [uploadError, setUploadError] = useState('')
  const [hasInk, setHasInk] = useState(false)
  const [remember, setRemember] = useState(true)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const canPlace =
    (method === 'saved' && !!savedPick) ||
    (method === 'type' && name.trim().length > 0) ||
    (method === 'draw' && hasInk) ||
    (method === 'upload' && !!upload)

  async function place() {
    let sig: Signature | null = null
    if (method === 'saved') sig = savedPick
    else if (method === 'type') sig = await renderTyped(name.trim(), font, color)
    else if (method === 'draw' && canvasRef.current) {
      const s = trimCanvas(canvasRef.current, 8)
      sig = s && { ...s, width: s.width / 2, height: s.height / 2 }
    } else if (method === 'upload') sig = upload
    if (!sig) return
    if (remember && method !== 'saved') saveSignature(sig)
    onPlace(sig)
  }

  const methods: { id: Method; title: string; desc: string; icon: string }[] = [
    ...(saved.length
      ? [{ id: 'saved' as Method, title: '저장된 서명', desc: '이전에 저장한 서명 사용', icon: '★' }]
      : []),
    { id: 'type', title: '입력', desc: '이름을 입력하고 필기체 글꼴로 서명 만들기', icon: 'Aa' },
    { id: 'draw', title: '그리기', desc: '마우스나 트랙패드로 직접 서명', icon: '✎' },
    { id: 'upload', title: '업로드', desc: '기기에 있는 서명 이미지 사용', icon: '⇪' },
  ]

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="sig-title">
        <header className="modal-head">
          <div>
            <h2 id="sig-title">서명 만들기</h2>
            <p>입력, 그리기, 이미지 업로드로 서명을 추가하세요.</p>
          </div>
          <button className="icon-btn" aria-label="닫기" onClick={onClose}>
            ✕
          </button>
        </header>

        <div className="modal-body">
          <nav className="sig-methods">
            {methods.map((m) => (
              <button
                key={m.id}
                className={`sig-method ${method === m.id ? 'active' : ''}`}
                onClick={() => setMethod(m.id)}
              >
                <span className="sig-method-icon">{m.icon}</span>
                <span>
                  <strong>{m.title}</strong>
                  <small>{m.desc}</small>
                </span>
              </button>
            ))}
          </nav>

          <section className="sig-panel">
            {method !== 'saved' && method !== 'upload' && (
              <ColorPicker color={color} onChange={setColor} />
            )}

            {method === 'saved' && (
              <div className="sig-grid">
                {saved.map((s) => (
                  <div key={s.src} className="sig-saved">
                    <button
                      className={`sig-choice ${savedPick?.src === s.src ? 'active' : ''}`}
                      onClick={() => setSavedPick(s)}
                    >
                      <img src={s.src} alt="저장된 서명" />
                    </button>
                    <button
                      className="sig-remove"
                      aria-label="저장된 서명 삭제"
                      onClick={() => {
                        const list = removeSaved(s.src)
                        setSaved(list)
                        if (savedPick?.src === s.src) setSavedPick(list[0] ?? null)
                        if (!list.length) setMethod('type')
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}

            {method === 'type' && (
              <>
                <label className="field">
                  <span>이름</span>
                  <input
                    autoFocus
                    value={name}
                    placeholder="이름을 입력하세요"
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && canPlace && place()}
                  />
                </label>
                <div className="sig-grid fonts">
                  {SIGNATURE_FONTS.map((f, i) => (
                    <button
                      key={f}
                      aria-label={`서명 글꼴 ${i + 1}`}
                      className={`sig-choice ${font === f ? 'active' : ''}`}
                      style={{ fontFamily: `"${f}"`, color }}
                      onClick={() => setFont(f)}
                    >
                      {name.trim() || 'Signature'}
                    </button>
                  ))}
                </div>
              </>
            )}

            {method === 'draw' && (
              <DrawPad canvasRef={canvasRef} color={color} onInk={setHasInk} />
            )}

            {method === 'upload' && (
              <div className="upload-box">
                {upload ? (
                  <>
                    <img src={upload.src} alt="업로드한 서명" />
                    <button className="btn ghost" onClick={() => setUpload(null)}>
                      다른 이미지 선택
                    </button>
                  </>
                ) : (
                  <label className="dropzone small">
                    <input
                      type="file"
                      accept="image/png,image/jpeg"
                      hidden
                      onChange={async (e) => {
                        const f = e.target.files?.[0]
                        if (!f) return
                        try {
                          setUploadError('')
                          setUpload(await loadImageFile(f))
                        } catch (err) {
                          setUploadError((err as Error).message)
                        }
                      }}
                    />
                    <strong>이미지 선택</strong>
                    <span>PNG 또는 JPG. 배경이 투명한 PNG를 권장해요.</span>
                  </label>
                )}
                {uploadError && <p className="error">{uploadError}</p>}
              </div>
            )}
          </section>
        </div>

        <footer className="modal-foot">
          {method !== 'saved' ? (
            <label className="check">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              다음에도 쓰도록 저장
            </label>
          ) : (
            <span />
          )}
          <button className="btn primary" disabled={!canPlace} onClick={place}>
            PDF에 넣기
          </button>
        </footer>
      </div>
    </div>
  )
}

function ColorPicker({ color, onChange }: { color: string; onChange: (c: string) => void }) {
  const custom = !COLORS.some((c) => c.value === color)
  return (
    <div className="color-row">
      <span>색상</span>
      {COLORS.map((c) => (
        <button
          key={c.value}
          aria-label={c.name}
          className={`swatch ${color === c.value ? 'active' : ''}`}
          style={{ background: c.value }}
          onClick={() => onChange(c.value)}
        />
      ))}
      <label className={`swatch rainbow ${custom ? 'active' : ''}`} aria-label="사용자 지정 색상">
        <input type="color" value={color} onChange={(e) => onChange(e.target.value)} />
      </label>
    </div>
  )
}

function DrawPad({
  canvasRef,
  color,
  onInk,
}: {
  canvasRef: React.RefObject<HTMLCanvasElement | null>
  color: string
  onInk: (v: boolean) => void
}) {
  const drawing = useRef(false)
  const last = useRef<[number, number]>([0, 0])

  useEffect(() => {
    const c = canvasRef.current!
    const r = c.getBoundingClientRect()
    c.width = r.width * 2
    c.height = r.height * 2
    const ctx = c.getContext('2d')!
    ctx.scale(2, 2)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 2.5
    onInk(false)
  }, [canvasRef, onInk])

  useEffect(() => {
    canvasRef.current!.getContext('2d')!.strokeStyle = color
  }, [canvasRef, color])

  const pos = (e: React.PointerEvent): [number, number] => {
    const r = canvasRef.current!.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }

  return (
    <div className="draw-pad">
      <canvas
        ref={canvasRef}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          drawing.current = true
          last.current = pos(e)
          const ctx = canvasRef.current!.getContext('2d')!
          ctx.beginPath()
          ctx.arc(last.current[0], last.current[1], 1.2, 0, Math.PI * 2)
          ctx.fillStyle = color
          ctx.fill()
          onInk(true)
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return
          const p = pos(e)
          const ctx = canvasRef.current!.getContext('2d')!
          ctx.beginPath()
          ctx.moveTo(...last.current)
          ctx.lineTo(...p)
          ctx.stroke()
          last.current = p
        }}
        onPointerUp={() => (drawing.current = false)}
      />
      <div className="draw-pad-line" />
      <button
        className="btn ghost small clear"
        onClick={() => {
          const c = canvasRef.current!
          c.getContext('2d')!.clearRect(0, 0, c.width, c.height)
          onInk(false)
        }}
      >
        지우기
      </button>
    </div>
  )
}
