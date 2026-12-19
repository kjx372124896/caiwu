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

interface TableMeta {
  loadingSheets: boolean
  loadingColumns: boolean
  sheets: string[]
  columns: string[]
  error: string
}

function emptyColumns(): Record<WpsPurchaseFieldKey, string> {
  return { date: '', subOrderNo: '', purchaseNo: '', purchaseAmount: '', refundAmount: '' }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export default function WpsPurchaseConfig({
  spreadsheets,
  storeNameById,
  value,
  onChange,
  disabled = false,
}: WpsPurchaseConfigProps): JSX.Element {
  const [meta, setMeta] = useState<Record<string, TableMeta>>({})

  const getMeta = (id: string): TableMeta =>
    meta[id] ?? { loadingSheets: false, loadingColumns: false, sheets: [], columns: [], error: '' }

  const patchMeta = (id: string, patch: Partial<TableMeta>): void => {
    setMeta((current) => ({
      ...current,
      [id]: { ...(current[id] ?? { loadingSheets: false, loadingColumns: false, sheets: [], columns: [], error: '' }), ...patch },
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

  const readColumns = async (table: WpsPurchaseDraftTable): Promise<void> => {
    if (!table.sheetName.trim()) {
      patchMeta(table.spreadsheetId, { error: '请先选择子表' })
      return
    }
    patchMeta(table.spreadsheetId, { loadingColumns: true, error: '' })
    try {
      const result = await window.workbench.collection.inspectWpsSpreadsheet({
        spreadsheetId: table.spreadsheetId,
        sheetName: table.sheetName,
        headerRow: table.headerRow,
      })
      patchMeta(table.spreadsheetId, {
        loadingColumns: false,
        columns: 'columns' in result ? result.columns : [],
      })
    } catch (err) {
      patchMeta(table.spreadsheetId, { loadingColumns: false, error: errorMessage(err) })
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
      {spreadsheets.map((spreadsheet) => {
        const checked = selectedIds.has(spreadsheet.id)
        const table = value.find((candidate) => candidate.spreadsheetId === spreadsheet.id)
        const storeName = storeNameById[spreadsheet.storeAccountId] ?? spreadsheet.storeAccountId
        const info = getMeta(spreadsheet.id)
        return (
          <div className="wps-table-config" key={spreadsheet.id}>
            <label className="checkbox-label">
              <input
                type="checkbox"
                disabled={disabled}
                checked={checked}
                onChange={(event) => toggle(spreadsheet, event.target.checked)}
              />
              {storeName} · {spreadsheet.url}
            </label>
            {checked && table && (
              <div className="wps-table-mapping">
                {info.error && <div className="error-banner" role="alert">{info.error}</div>}
                <div className="form-row">
                  <label htmlFor={`wps-sheet-${spreadsheet.id}`}>子表</label>
                  <select
                    id={`wps-sheet-${spreadsheet.id}`}
                    disabled={disabled || info.loadingSheets}
                    value={table.sheetName}
                    onChange={(event) => {
                      const sheetName = event.target.value
                      update(spreadsheet.id, { sheetName })
                      patchMeta(spreadsheet.id, { columns: [], error: '' })
                      if (sheetName.trim()) {
                        void readColumns({ ...table, sheetName })
                      }
                    }}
                  >
                    <option value="">请选择子表</option>
                    {withSaved(table.sheetName, info.sheets).map((name) => (
                      <option key={name} value={name}>{name}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={disabled || info.loadingSheets}
                    onClick={() => void readSheets(spreadsheet.id)}
                  >读取子表</button>
                </div>
                <div className="form-row">
                  <label htmlFor={`wps-header-${spreadsheet.id}`}>表头行号</label>
                  <input
                    id={`wps-header-${spreadsheet.id}`}
                    type="number"
                    min={1}
                    disabled={disabled}
                    value={table.headerRow}
                    onChange={(event) =>
                      update(spreadsheet.id, {
                        headerRow: Math.max(1, Math.trunc(Number(event.target.value) || 1)),
                      })
                    }
                  />
                  <button
                    type="button"
                    disabled={disabled || info.loadingColumns || !table.sheetName}
                    onClick={() => void readColumns(table)}
                  >读取表头</button>
                </div>
                {WPS_PURCHASE_FIELDS.map((field) => (
                  <div className="form-row" key={field.key}>
                    <label htmlFor={`wps-col-${spreadsheet.id}-${field.key}`}>{field.label}</label>
                    <select
                      id={`wps-col-${spreadsheet.id}-${field.key}`}
                      disabled={disabled}
                      value={table.columns[field.key] ?? ''}
                      onChange={(event) =>
                        update(spreadsheet.id, {
                          columns: { ...table.columns, [field.key]: event.target.value },
                        })
                      }
                    >
                      <option value="">请选择表头</option>
                      {withSaved(table.columns[field.key] ?? '', info.columns).map((name) => (
                        <option key={name} value={name}>{name}</option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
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
