import type { ReactNode } from 'react'
import type { Align, DrawOpts, LineCap, LineOpts, LineStyle, Obj, PenMode, StdFont, TextOpts, Tool } from '../types'
import { FONT_LABEL } from '../lib/fonts'

const PALETTE = ['#111111', '#e53935', '#f2a900', '#1e9e4a', '#1a73e8', '#7e3ff2', '#ffffff']
const OPACITY = [1, 0.75, 0.5, 0.25]
const WIDTHS = [1, 2, 3, 5, 8, 12]

interface Props {
  tool: Tool
  selected: Obj | undefined
  textOpts: TextOpts
  drawOpts: DrawOpts
  lineOpts: LineOpts
  onText: (p: Partial<TextOpts>) => void
  onDraw: (p: Partial<DrawOpts>) => void
  onLine: (p: Partial<LineOpts>) => void
  onDelete: () => void
  onDuplicate: () => void
}

/** Keeps focus in an open text box when a button here is clicked. */
const keepFocus = (e: React.MouseEvent) => {
  if ((e.target as HTMLElement).closest('button')) e.preventDefault()
}

export function OptionsBar(p: Props) {
  const kind = p.selected?.type ?? p.tool
  let body: ReactNode = <span className="hint">{hint(p.tool)}</span>

  if (kind === 'text') {
    const o = p.selected?.type === 'text' ? p.selected : p.textOpts
    body = (
      <>
        <Group label="글꼴">
          <select value={o.font} onChange={(e) => p.onText({ font: e.target.value as StdFont })}>
            {(Object.keys(FONT_LABEL) as StdFont[]).map((f) => (
              <option key={f} value={f}>
                {FONT_LABEL[f]}
              </option>
            ))}
          </select>
          <input
            type="number"
            className="num"
            min={4}
            max={200}
            value={o.size}
            aria-label="글자 크기"
            onChange={(e) => {
              const v = Number(e.target.value)
              if (v >= 4 && v <= 200) p.onText({ size: v })
            }}
          />
        </Group>
        <Group label="글자색">
          <Colors value={o.color} onChange={(c) => c && p.onText({ color: c })} />
        </Group>
        <Group label="배경">
          <Colors value={o.fill} onChange={(fill) => p.onText({ fill })} allowNone />
        </Group>
        <Group label="투명도">
          <Opacity value={o.opacity} onChange={(opacity) => p.onText({ opacity })} />
        </Group>
        <Group label="정렬">
          {(['left', 'center', 'right'] as Align[]).map((a) => (
            <button key={a} className={`chip ${o.align === a ? 'active' : ''}`} onClick={() => p.onText({ align: a })}>
              {{ left: '왼쪽', center: '가운데', right: '오른쪽' }[a]}
            </button>
          ))}
        </Group>
      </>
    )
  } else if (kind === 'draw' || kind === 'ink') {
    const o = p.drawOpts
    body = (
      <>
        {kind === 'draw' && (
          <Group label="도구">
            {(['pen', 'highlighter', 'eraser'] as PenMode[]).map((m) => (
              <button key={m} className={`chip ${o.mode === m ? 'active' : ''}`} onClick={() => p.onDraw({ mode: m })}>
                {{ pen: '펜', highlighter: '형광펜', eraser: '지우개' }[m]}
              </button>
            ))}
          </Group>
        )}
        {(kind === 'ink' || o.mode !== 'eraser') && (
          <>
            <Group label="두께">
              <Widths value={p.selected?.type === 'ink' ? p.selected.width : o.width} onChange={(width) => p.onDraw({ width })} />
            </Group>
            <Group label="색상">
              <Colors
                value={p.selected?.type === 'ink' ? p.selected.color : o.mode === 'highlighter' ? o.highlightColor : o.color}
                onChange={(c) => c && p.onDraw({ color: c })}
              />
            </Group>
          </>
        )}
        {kind === 'draw' && o.mode === 'eraser' && <span className="hint">지울 선 위를 드래그하세요.</span>}
      </>
    )
  } else if (kind === 'line') {
    const o = p.selected?.type === 'line' ? p.selected : p.lineOpts
    body = (
      <>
        <Group label="색상">
          <Colors value={o.color} onChange={(c) => c && p.onLine({ color: c })} />
        </Group>
        <Group label="투명도">
          <Opacity value={o.opacity} onChange={(opacity) => p.onLine({ opacity })} />
        </Group>
        <Group label="두께">
          <Widths value={o.width} onChange={(width) => p.onLine({ width })} />
        </Group>
        <Group label="시작">
          <Cap value={o.start} onChange={(start) => p.onLine({ start })} flip />
        </Group>
        <Group label="스타일">
          <select value={o.style} onChange={(e) => p.onLine({ style: e.target.value as LineStyle })}>
            <option value="solid">실선</option>
            <option value="dashed">파선</option>
            <option value="dotted">점선</option>
          </select>
        </Group>
        <Group label="끝">
          <Cap value={o.end} onChange={(end) => p.onLine({ end })} />
        </Group>
      </>
    )
  } else if (kind === 'image') {
    body = <span className="hint">모서리 핸들을 끌어 크기를 바꾸고, 드래그해서 옮기세요.</span>
  }

  return (
    <div className="options" onMouseDown={keepFocus}>
      {body}
      {p.selected && (
        <span className="push-right selection-actions">
          <button className="chip" onClick={p.onDuplicate} title="복제 (⌘D) · 복사 ⌘C, 붙여넣기 ⌘V">
            복제
          </button>
          <button className="chip danger" onClick={p.onDelete} title="삭제 (Delete)">
            삭제
          </button>
        </span>
      )}
    </div>
  )
}

function hint(tool: Tool) {
  switch (tool) {
    case 'select':
      return '개체를 클릭해 선택하고 드래그해서 옮기세요. 텍스트는 더블클릭하면 수정돼요. ⌘C·⌘V로 복사·붙여넣기, ⌘D로 복제할 수 있어요.'
    default:
      return ''
  }
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="group" role="group" aria-label={label}>
      <span className="group-label">{label}</span>
      {children}
    </div>
  )
}

function Colors({
  value,
  onChange,
  allowNone,
}: {
  value: string | null
  onChange: (c: string | null) => void
  allowNone?: boolean
}) {
  const custom = value !== null && !PALETTE.includes(value)
  return (
    <span className="swatches">
      {allowNone && (
        <button className={`swatch none ${value === null ? 'active' : ''}`} aria-label="없음" onClick={() => onChange(null)} />
      )}
      {PALETTE.map((c) => (
        <button
          key={c}
          className={`swatch ${value === c ? 'active' : ''}`}
          style={{ background: c }}
          aria-label={c}
          onClick={() => onChange(c)}
        />
      ))}
      <label className={`swatch rainbow ${custom ? 'active' : ''}`} aria-label="사용자 지정 색상">
        <input type="color" value={value ?? '#000000'} onChange={(e) => onChange(e.target.value)} />
      </label>
    </span>
  )
}

function Opacity({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {OPACITY.map((o) => (
        <option key={o} value={o}>
          {Math.round(o * 100)}%
        </option>
      ))}
    </select>
  )
}

function Widths({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {[...new Set([...WIDTHS, value])].sort((a, b) => a - b).map((w) => (
        <option key={w} value={w}>
          {w} pt
        </option>
      ))}
    </select>
  )
}

function Cap({ value, onChange, flip }: { value: LineCap; onChange: (v: LineCap) => void; flip?: boolean }) {
  return (
    <span className="caps">
      {(['none', 'arrow'] as LineCap[]).map((c) => (
        <button key={c} className={`chip ${value === c ? 'active' : ''}`} onClick={() => onChange(c)} aria-label={c === 'none' ? '없음' : '화살표'}>
          <svg viewBox="0 0 28 12" width="28" height="12" style={flip ? { transform: 'scaleX(-1)' } : undefined}>
            <line x1="2" y1="6" x2={c === 'arrow' ? 22 : 26} y2="6" stroke="currentColor" strokeWidth="2" />
            {c === 'arrow' && <path d="M26 6 19 2v8z" fill="currentColor" />}
          </svg>
        </button>
      ))}
    </span>
  )
}
