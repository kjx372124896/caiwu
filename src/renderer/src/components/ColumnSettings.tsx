import { useEffect, useRef, useState, type JSX } from 'react'
import type { DatasetColumn } from '../../../core/data/datasets'

export default function ColumnSettings(props: {
  columns: DatasetColumn[]
  visibleKeys: string[]
  onChange: (nextVisibleKeys: string[]) => void
}): JSX.Element {
  const { columns, visibleKeys, onChange } = props
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rootRef = useRef<HTMLDivElement | null>(null)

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
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const toggleOpen = (): void => {
    if (!open) setQuery('')
    setOpen((current) => !current)
  }

  const toggleColumn = (key: string): void => {
    const next = new Set(visibleKeys)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    onChange(columns.filter((column) => next.has(column.key)).map((column) => column.key))
  }

  const filteredColumns = columns.filter((column) => column.key.includes(query))

  return (
    <div className="column-settings" ref={rootRef}>
      <button
        type="button"
        className="column-settings-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggleOpen}
      >
        列设置 {visibleKeys.length}/{columns.length}
      </button>
      {open && (
        <div className="column-settings-popover" role="dialog" aria-label="列设置">
          <input
            type="search"
            className="column-settings-search"
            aria-label="搜索字段"
            placeholder="搜索字段"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {filteredColumns.length === 0 ? (
            <p className="column-settings-empty">无匹配字段</p>
          ) : (
            <ul className="column-settings-list">
              {filteredColumns.map((column) => (
                <li key={column.key}>
                  <label>
                    <input
                      type="checkbox"
                      checked={visibleKeys.includes(column.key)}
                      onChange={() => toggleColumn(column.key)}
                    />
                    <span>{column.key}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <div className="column-settings-footer">
            <button
              type="button"
              onClick={() => onChange(columns.map((column) => column.key))}
            >
              全选
            </button>
            <button type="button" onClick={() => onChange([])}>
              清空
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
