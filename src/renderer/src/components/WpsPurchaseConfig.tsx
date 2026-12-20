import { useState, type JSX } from 'react'
import type { WpsSpreadsheet } from '../../../core/accounts/wpsSpreadsheets'
import { WPS_PURCHASE_FIELDS, type WpsPurchaseFieldKey } from '../../../core/collection/items/wpsPurchasePure'

export interface WpsPurchaseDraftTable {
  spreadsheetId: string
  sheetName: string
  headerRow: number
  columns: Record<WpsPurchaseFieldKey, string>
}

export interface WpsPurchaseConfigProps {
  spreadsheets: WpsSpreadsheet[]
  storeNameById: Record<string, string>
  value: WpsPurchaseDraftTable[]
  onChange(next: WpsPurchaseDraftTable[]): void
  disabled?: boolean
}

const PREVIEW_ROW_COUNT = 10

interface TableMeta {
  loadingSheets: boolean
  loadingPreview: boolean
  sheets: string[]
  preview: { firstRow: number; rows: string[][] } | null
  error: string
}

function emptyMeta(): TableMeta {
  return {
    loadingSheets: false,
    loadingPreview: false,
    sheets: [],
    preview: null,
    error: '',
  }
}

function emptyColumns(): Record<WpsPurchaseFieldKey, string> {
  return { date: '', subOrderNo: '', purchaseNo: '', purchaseAmount: '', refundAmount: '' }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function columnsFromRow(row: string[] | undefined): string[] {
  const seen = new Set<string>()
  const columns: string[] = []
  for (const cell of row ?? []) {
    const text = String(cell ?? '').trim()
    if (text && !seen.has(text)) {
      seen.add(text)
      columns.push(text)
    }
  }
  return columns
}

function headerRowLabel(rowNumber: number, row: string[] | undefined): string {
  if (!row) return `第 ${rowNumber} 行`
  const text = row
    .map((cell) => String(cell ?? '').trim())
    .filter(Boolean)
    .join(' | ')
  if (!text) return `第 ${rowNumber} 行（空行）`
  const truncated = text.length > 60 ? `${text.slice(0, 60)}…` : text
  return `第 ${rowNumber} 行：${truncated}`
}

export default function WpsPurchaseConfig({
  spreadsheets,
  storeNameById,
  value,
  onChange,
  disabled = false,
}: WpsPurchaseConfigProps): JSX.Element {
  const [meta, setMeta] = useState<Record<string, TableMeta>>({})

  const getMeta = (id: string): TableMeta => meta[id] ?? emptyMeta()

  const patchMeta = (id: string, patch: Partial<TableMeta>): void => {
    setMeta((current) => ({
      ...current,
      [id]: { ...(current[id] ?? emptyMeta()), ...patch },
    }))
  }

  const toggle = (spreadsheet: WpsSpreadsheet, checked: boolean): void => {
    if (checked) {
      if (value.some((table) => table.spreadsheetId === spreadsheet.id)) return
      onChange([
        ...value,
        { spreadsheetId: spreadsheet.id, sheetName: '', headerRow: 1, columns: emptyColumns() },
      ])
    } else {
      onChange(value.filter((table) => table.spreadsheetId !== spreadsheet.id))
    }
  }

  const update = (spreadsheetId: string, patch: Partial<WpsPurchaseDraftTable>): void => {
    onChange(
      value.map((table) =>
        table.spreadsheetId === spreadsheetId ? { ...table, ...patch } : table,
      ),
    )
  }

  const readSheets = async (spreadsheetId: string): Promise<void> => {
    patchMeta(spreadsheetId, { loadingSheets: true, error: '' })
    try {
      const result = await window.workbench.collection.inspectWpsSpreadsheet({ spreadsheetId })
      patchMeta(spreadsheetId, {
        loadingSheets: false,
        sheets: 'sheets' in result ? result.sheets : [],
      })
    } catch (err) {
      patchMeta(spreadsheetId, { loadingSheets: false, error: errorMessage(err) })
    }
  }

  const readPreview = async (table: WpsPurchaseDraftTable): Promise<void> => {
    if (!table.sheetName.trim()) {
      patchMeta(table.spreadsheetId, { error: '请先选择子表' })
      return
    }
    patchMeta(table.spreadsheetId, { loadingPreview: true, error: '' })
    try {
      const result = await window.workbench.collection.inspectWpsSpreadsheet({
        spreadsheetId: table.spreadsheetId,
        sheetName: table.sheetName,
        previewRows: PREVIEW_ROW_COUNT,
      })
      if ('previewRows' in result) {
        patchMeta(table.spreadsheetId, {
          loadingPreview: false,
          preview: { firstRow: result.firstRow, rows: result.previewRows },
        })
      } else {
        patchMeta(table.spreadsheetId, { loadingPreview: false, preview: null })
      }
    } catch (err) {
      patchMeta(table.spreadsheetId, { loadingPreview: false, error: errorMessage(err) })
    }
  }

  const withSaved = (saved: string, loaded: string[]): string[] => {
    const options = [...loaded]
    if (saved && !options.includes(saved)) options.unshift(saved)
    return options
  }

  const selectedIds = new Set(value.map((table) => table.spreadsheetId))
  const orphanIds = value
    .map((table) => table.spreadsheetId)
    .filter((id) => !spreadsheets.some((spreadsheet) => spreadsheet.id === id))

  return (
    <div className="wps-purchase-config">
      {spreadsheets.length === 0 && (
        <p className="empty-hint">暂无已绑定的 WPS 在线表格，请先在账号管理中添加</p>
      )}
      {spreadsheets.length > 0 && (
        <div className="wps-purchase-row wps-purchase-row-header">
          <span>在线表格</span>
          <span>子表</span>
          <span>表头行号</span>
          {WPS_PURCHASE_FIELDS.map((field) => (
            <span key={field.key}>{field.label}</span>
          ))}
        </div>
      )}
      {spreadsheets.map((spreadsheet) => {
        const checked = selectedIds.has(spreadsheet.id)
        const table = value.find((candidate) => candidate.spreadsheetId === spreadsheet.id)
        const storeName = storeNameById[spreadsheet.storeAccountId] ?? spreadsheet.storeAccountId
        const info = getMeta(spreadsheet.id)
        const previewRowNumbers =
          info.preview && info.preview.rows.length > 0
            ? info.preview.rows.map((_, index) => info.preview!.firstRow + index)
            : []
        const headerRowNumbers =
          table && previewRowNumbers.length > 0
            ? Array.from(new Set([...previewRowNumbers, table.headerRow])).sort((a, b) => a - b)
            : table
              ? [table.headerRow]
              : []
        const selectedPreviewRow =
          table && info.preview
            ? info.preview.rows[table.headerRow - info.preview.firstRow]
            : undefined
        const columns = columnsFromRow(selectedPreviewRow)
        return (
          <div className="wps-purchase-row" key={spreadsheet.id}>
            <label className="checkbox-label wps-purchase-table-label">
              <input
                type="checkbox"
                disabled={disabled}
                checked={checked}
                onChange={(event) => toggle(spreadsheet, event.target.checked)}
              />
              <span className="wps-purchase-table-name" title={spreadsheet.url}>
                {storeName} · {spreadsheet.url}
              </span>
            </label>
            {checked && table && (
              <>
                <div className="wps-purchase-control">
                  <button
                    type="button"
                    className="wps-refresh-button"
                    aria-label="刷新子表"
                    title="刷新子表列表"
                    disabled={disabled || info.loadingSheets}
                    onClick={() => void readSheets(spreadsheet.id)}
                  >↻</button>
                  <select
                    aria-label="子表"
                    disabled={disabled || info.loadingSheets}
                    value={table.sheetName}
                    onChange={(event) => {
                      const sheetName = event.target.value
                      update(spreadsheet.id, { sheetName })
                      patchMeta(spreadsheet.id, { preview: null, error: '' })
                      if (sheetName.trim()) {
                        void readPreview({ ...table, sheetName })
                      }
                    }}
                  >
                    <option value="">请选择子表</option>
                    {withSaved(table.sheetName, info.sheets).map((name) => (
                      <option key={name} value={name}>{name}</option>
                    ))}
                  </select>
                </div>
                <div className="wps-purchase-control">
                  <button
                    type="button"
                    className="wps-refresh-button"
                    aria-label="刷新表头"
                    title="读取前10行"
                    disabled={disabled || info.loadingPreview || !table.sheetName}
                    onClick={() => void readPreview(table)}
                  >↻</button>
                  <select
                    aria-label="表头行号"
                    disabled={disabled || info.loadingPreview || !table.sheetName}
                    value={table.headerRow}
                    onChange={(event) => {
                      const headerRow = Math.max(1, Math.trunc(Number(event.target.value) || 1))
                      update(spreadsheet.id, { headerRow })
                    }}
                  >
                    {headerRowNumbers.map((rowNumber) => (
                      <option key={rowNumber} value={rowNumber}>
                        {headerRowLabel(
                          rowNumber,
                          info.preview
                            ? info.preview.rows[rowNumber - info.preview.firstRow]
                            : undefined,
                        )}
                      </option>
                    ))}
                  </select>
                </div>
                {WPS_PURCHASE_FIELDS.map((field) => (
                  <select
                    key={field.key}
                    aria-label={field.label}
                    disabled={disabled}
                    value={table.columns[field.key] ?? ''}
                    onChange={(event) =>
                      update(spreadsheet.id, {
                        columns: { ...table.columns, [field.key]: event.target.value },
                      })
                    }
                  >
                    <option value="">请选择表头</option>
                    {withSaved(table.columns[field.key] ?? '', columns).map((name) => (
                      <option key={name} value={name}>{name}</option>
                    ))}
                  </select>
                ))}
                {info.error && (
                  <div className="error-banner wps-purchase-error" role="alert">{info.error}</div>
                )}
              </>
            )}
          </div>
        )
      })}
      {orphanIds.map((id) => (
        <div className="wps-table-config" key={`orphan-${id}`}>
          <div className="error-banner" role="alert">在线表格绑定已失效：{id}</div>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange(value.filter((table) => table.spreadsheetId !== id))}
          >移除失效表格</button>
        </div>
      ))}
    </div>
  )
}
