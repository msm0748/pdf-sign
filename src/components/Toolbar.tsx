import type { ReactNode } from 'react'
import type { Tool } from '../types'

const I = {
  undo: <path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />,
  redo: <path d="m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3" />,
  select: <path d="m5 3 14 8-6 2-2 6L5 3z" />,
  text: <path d="M5 6V4h14v2M12 4v16M9 20h6" />,
  sign: (
    <>
      <path d="M3 17c3-1 4-9 6-9s0 9 2 9 2-4 4-4 1 3 3 3 2-1 3-1" />
      <path d="M3 21h18" />
    </>
  ),
  draw: <path d="M4 20l1-5L15.5 4.5a2.1 2.1 0 0 1 3 3L8 18l-4 2zM13.5 6.5l3 3" />,
  line: (
    <>
      <path d="M6 18 18 6" />
      <circle cx="5" cy="19" r="2" />
      <circle cx="19" cy="5" r="2" />
    </>
  ),
}

export function Icon({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  )
}

interface Props {
  tool: Tool
  setTool: (t: Tool) => void
  onSign: () => void
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
}

export function Toolbar({ tool, setTool, onSign, canUndo, canRedo, onUndo, onRedo }: Props) {
  const tools: { id: Tool; label: string; icon: ReactNode; key: string }[] = [
    { id: 'select', label: '선택', icon: I.select, key: 'V' },
    { id: 'text', label: '텍스트', icon: I.text, key: 'T' },
    { id: 'sign', label: '서명', icon: I.sign, key: 'S' },
    { id: 'draw', label: '그리기', icon: I.draw, key: 'D' },
    { id: 'line', label: '선', icon: I.line, key: 'L' },
  ]
  return (
    <div className="toolbar" role="toolbar" aria-label="편집 도구">
      <button className="tool" disabled={!canUndo} onClick={onUndo} title="실행 취소 (⌘Z)">
        <Icon>{I.undo}</Icon>
        <span>실행 취소</span>
      </button>
      <button className="tool" disabled={!canRedo} onClick={onRedo} title="다시 실행 (⇧⌘Z)">
        <Icon>{I.redo}</Icon>
        <span>다시 실행</span>
      </button>
      <span className="divider" />
      {tools.map((t) => (
        <button
          key={t.id}
          className={`tool ${tool === t.id ? 'active' : ''}`}
          aria-pressed={tool === t.id}
          title={`${t.label} (${t.key})`}
          onClick={() => (t.id === 'sign' ? onSign() : setTool(t.id))}
        >
          <Icon>{t.icon}</Icon>
          <span>{t.label}</span>
        </button>
      ))}
    </div>
  )
}
