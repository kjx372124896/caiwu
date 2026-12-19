import { useEffect, useRef, useState, type JSX } from 'react'

function parseYear(value: string): number {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value)
  return match ? Number(match[1]) : new Date().getFullYear()
}

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1)
const POPOVER_WIDTH = 240
const POPOVER_HEIGHT = 250

export default function MonthPicker(props: {
  id: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  allowClear?: boolean
  disabled?: boolean
}): JSX.Element {
  const {
    id,
    value,
    onChange,
    placeholder = 'YYYY-MM',
    allowClear = false,
    disabled = false,
  } = props
  const [open, setOpen] = useState(false)
  const [viewYear, setViewYear] = useState(() => parseYear(value))
  const [placement, setPlacement] = useState({ alignRight: false, openUp: false })
  const rootRef = useRef<HTMLDivElement | null>(null)

  const updatePlacement = (): void => {
    const rect = rootRef.current?.getBoundingClientRect()
    if (!rect) return
    setPlacement({
      alignRight: rect.right + POPOVER_WIDTH + 8 > window.innerWidth,
      openUp: rect.bottom + POPOVER_HEIGHT + 8 > window.innerHeight,
    })
  }

  useEffect(() => {
    if (!open) return
    const onMouseDown = (event: MouseEvent): void => {
      if (
        rootRef.current &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    const onResize = (): void => updatePlacement()
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onResize)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const toggle = (): void => {
    if (disabled) return
    if (!open) {
      setViewYear(parseYear(value))
      updatePlacement()
    }
    setOpen((current) => !current)
  }

  const selectMonth = (month: number): void => {
    onChange(`${viewYear}-${String(month).padStart(2, '0')}`)
    setOpen(false)
  }

  const clear = (): void => {
    onChange('')
    setOpen(false)
  }

  return (
    <div className="month-picker" ref={rootRef}>
      <div className="month-picker-control">
        <input
          id={id}
          type="text"
          readOnly
          className="month-picker-input"
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={toggle}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
              event.preventDefault()
              toggle()
            }
          }}
        />
        <span className="month-picker-caret" aria-hidden="true">
          ▾
        </span>
      </div>
      {open && (
        <div
          className={[
            'month-picker-popover',
            placement.alignRight ? 'align-right' : '',
            placement.openUp ? 'open-up' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          role="dialog"
          aria-label="选择月份"
        >
          <div className="month-picker-header">
            <button
              type="button"
              aria-label="上一年"
              onClick={() => setViewYear((year) => year - 1)}
            >
              ‹
            </button>
            <span className="month-picker-year">{viewYear}年</span>
            <button
              type="button"
              aria-label="下一年"
              onClick={() => setViewYear((year) => year + 1)}
            >
              ›
            </button>
          </div>
          <div className="month-picker-grid">
            {MONTHS.map((month) => {
              const key = `${viewYear}-${String(month).padStart(2, '0')}`
              const selected = value === key
              return (
                <button
                  key={month}
                  type="button"
                  className={selected ? 'month-picker-month selected' : 'month-picker-month'}
                  aria-pressed={selected}
                  onClick={() => selectMonth(month)}
                >
                  {month}月
                </button>
              )
            })}
          </div>
          {allowClear && (
            <div className="month-picker-footer">
              <button type="button" onClick={clear}>
                清空（全部）
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
