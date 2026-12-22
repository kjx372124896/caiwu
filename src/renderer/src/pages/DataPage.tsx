import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react'
import type {
  DatasetColumn,
  DatasetDef,
  DatasetQueryResult,
  RawFileInfo,
} from '../../../core/data/datasets'
import type { ExportColumn } from '../../../core/data/excelExport'
import type {
  CollectionBatch,
  CollectionBatchSummary,
  CollectionRun,
} from '../../../core/collection/runner'
import ColumnSettings from '../components/ColumnSettings'
import AccountMappingModal from '../components/AccountMappingModal'
import ImportBillModal from '../components/ImportBillModal'
import MonthPicker from '../components/MonthPicker'
import { formatDateTime } from '../utils'

type TabKey = 'datasets' | 'rawFiles' | 'batches'

const TABS: ReadonlyArray<{ key: TabKey; label: string }> = [
  { key: 'datasets', label: '数据表' },
  { key: 'rawFiles', label: '原始报表' },
  { key: 'batches', label: '采集记录' },
]

const PAGE_SIZE = 50

const PARSE_STATUS_LABELS: Record<RawFileInfo['parseStatus'], string> = {
  pending: '待解析',
  done: '已解析',
  failed: '解析失败',
}

const RUN_STATUS_LABELS: Record<CollectionRun['status'], string> = {
  queued: '排队',
  running: '进行中',
  success: '成功',
  failed: '失败',
  login_required: '需重新登录',
}

const RAW_FILE_EXPORT_COLUMNS: ExportColumn[] = [
  { key: 'period', label: '账期' },
  { key: 'source', label: '来源' },
  { key: 'ownerName', label: '所属账号' },
  { key: 'fileName', label: '文件名' },
  { key: 'importedAt', label: '采集时间' },
  { key: 'version', label: '版本' },
  { key: 'parseStatus', label: '解析状态' },
]

const BATCH_EXPORT_COLUMNS: ExportColumn[] = [
  { key: 'id', label: '批次' },
  { key: 'period', label: '账期' },
  { key: 'startedAt', label: '开始时间' },
  { key: 'finishedAt', label: '完成时间' },
  { key: 'total', label: '总数' },
  { key: 'succeeded', label: '成功' },
  { key: 'failed', label: '失败' },
  { key: 'loginRequired', label: '需登录' },
]

const BATCH_RUN_EXPORT_COLUMNS: ExportColumn[] = [
  { key: 'item', label: '采集项' },
  { key: 'account', label: '账号' },
  { key: 'status', label: '状态' },
  { key: 'message', label: '信息' },
  { key: 'rowCounts', label: '行数摘要' },
  { key: 'parseErrors', label: '解析错误' },
]

function exportNoticeText(filePath: string, rowCount: number): string {
  return `已导出 ${rowCount} 条到 ${filePath}`
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function formatTime(iso: string | null): string {
  if (!iso) return ''
  return formatDateTime(iso)
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0)
  return parts.length > 0 ? parts[parts.length - 1] : path
}

function formatCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  return String(value)
}

const HIDDEN_COLUMNS_STORAGE_PREFIX = 'data-page:hidden-columns:'

function columnWidth(label: string): number {
  return Math.min(220, Math.max(96, label.length * 14 + 32))
}

function loadHiddenColumnKeys(datasetId: string, columns: DatasetColumn[]): string[] {
  try {
    const raw = localStorage.getItem(HIDDEN_COLUMNS_STORAGE_PREFIX + datasetId)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const knownKeys = new Set(columns.map((column) => column.key))
    return parsed.filter(
      (item): item is string => typeof item === 'string' && knownKeys.has(item),
    )
  } catch {
    return []
  }
}

function saveHiddenColumnKeys(datasetId: string, hiddenKeys: string[]): void {
  try {
    const storageKey = HIDDEN_COLUMNS_STORAGE_PREFIX + datasetId
    if (hiddenKeys.length === 0) localStorage.removeItem(storageKey)
    else localStorage.setItem(storageKey, JSON.stringify(hiddenKeys))
  } catch {
    // localStorage may be unavailable; column visibility still works in memory.
  }
}

function buildQueryInput(
  dataset: DatasetDef,
  period: string,
  keyword: string,
  offset: number,
): {
  datasetId: string
  period?: string
  keyword?: string
  limit: number
  offset: number
} {
  return {
    datasetId: dataset.id,
    period: period || undefined,
    keyword: keyword || undefined,
    limit: PAGE_SIZE,
    offset,
  }
}

function formatRowCounts(counts: Record<string, number>): string {
  const entries = Object.entries(counts)
  if (entries.length === 0) return ''
  return entries.map(([key, value]) => `${key}: ${value}`).join('，')
}

function formatParseErrors(errors: { rowNumber?: number; message: string }[]): string {
  if (errors.length === 0) return '—'
  const details = errors.map((err) =>
    err.rowNumber !== undefined ? `第${err.rowNumber}行：${err.message}` : err.message,
  )
  return `${errors.length} 条：${details.join('；')}`
}

function DatasetsView(): JSX.Element {
  const [datasets, setDatasets] = useState<DatasetDef[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [periodInput, setPeriodInput] = useState('')
  const [keywordInput, setKeywordInput] = useState('')
  const [appliedPeriod, setAppliedPeriod] = useState('')
  const [appliedKeyword, setAppliedKeyword] = useState('')
  const [offset, setOffset] = useState(0)
  const [result, setResult] = useState<DatasetQueryResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [hiddenKeys, setHiddenKeys] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [importTarget, setImportTarget] = useState<DatasetDef | null>(null)
  const [mappingTarget, setMappingTarget] = useState<DatasetDef | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportNotice, setExportNotice] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const requestSeqRef = useRef(0)

  const selected = datasets.find((dataset) => dataset.id === selectedId) ?? null

  const runQuery = async (
    dataset: DatasetDef,
    period: string,
    keyword: string,
    nextOffset: number,
  ): Promise<void> => {
    const seq = ++requestSeqRef.current
    setError(null)
    setLoading(true)
    try {
      const next = await window.workbench.data.queryDataset(
        buildQueryInput(dataset, period, keyword, nextOffset),
      )
      if (!mountedRef.current || seq !== requestSeqRef.current) return
      setResult(next)
      setOffset(nextOffset)
      setLoading(false)
    } catch (err) {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setError(errorMessage(err))
        setLoading(false)
      }
    }
  }

  const reloadDatasets = async (preferId: string): Promise<void> => {
    setError(null)
    try {
      const list = await window.workbench.data.datasets()
      if (!mountedRef.current) return
      setDatasets(list)
      const target = list.find((dataset) => dataset.id === preferId) ?? list[0] ?? null
      if (!target) {
        setSelectedId(null)
        setResult(null)
        return
      }
      setSelectedId(target.id)
      setPeriodInput('')
      setKeywordInput('')
      setAppliedPeriod('')
      setAppliedKeyword('')
      setOffset(0)
      setHiddenKeys(loadHiddenColumnKeys(target.id, target.columns))
      await runQuery(target, '', '', 0)
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    }
  }

  useEffect(() => {
    mountedRef.current = true
    const load = async (): Promise<void> => {
      setError(null)
      try {
        const list = await window.workbench.data.datasets()
        if (!mountedRef.current) return
        setDatasets(list)
        const first = list[0]
        if (first) {
          setSelectedId(first.id)
          setPeriodInput('')
          setKeywordInput('')
          setAppliedPeriod('')
          setAppliedKeyword('')
          setOffset(0)
          setHiddenKeys(loadHiddenColumnKeys(first.id, first.columns))
          await runQuery(first, '', '', 0)
        }
      } catch (err) {
        if (mountedRef.current) setError(errorMessage(err))
      }
    }
    void load()
    return () => {
      mountedRef.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleSelect = (dataset: DatasetDef): void => {
    if (dataset.id === selectedId) return
    setSelectedId(dataset.id)
    setPeriodInput('')
    setKeywordInput('')
    setAppliedPeriod('')
    setAppliedKeyword('')
    setOffset(0)
    setResult(null)
    setHiddenKeys(loadHiddenColumnKeys(dataset.id, dataset.columns))
    void runQuery(dataset, '', '', 0)
  }

  const handleSearch = (event?: FormEvent<HTMLFormElement>): void => {
    event?.preventDefault()
    if (!selected) return
    const period = periodInput
    const keyword = keywordInput
    setAppliedPeriod(period)
    setAppliedKeyword(keyword)
    setOffset(0)
    void runQuery(selected, period, keyword, 0)
  }

  const handleReset = (): void => {
    if (!selected) return
    setPeriodInput('')
    setKeywordInput('')
    setAppliedPeriod('')
    setAppliedKeyword('')
    setOffset(0)
    void runQuery(selected, '', '', 0)
  }

  const handleColumnSettingsChange = (nextVisibleKeys: string[]): void => {
    if (!selected) return
    const nextVisible = new Set(nextVisibleKeys)
    const hidden = selected.columns
      .filter((column) => !nextVisible.has(column.key))
      .map((column) => column.key)
    setHiddenKeys(hidden)
    saveHiddenColumnKeys(selected.id, hidden)
  }

  const handlePrev = (): void => {
    if (!selected || offset <= 0) return
    void runQuery(selected, appliedPeriod, appliedKeyword, Math.max(0, offset - PAGE_SIZE))
  }

  const handleNext = (): void => {
    if (!selected) return
    const total = result?.total ?? 0
    if (offset + PAGE_SIZE >= total) return
    void runQuery(selected, appliedPeriod, appliedKeyword, offset + PAGE_SIZE)
  }

  const handleExport = async (): Promise<void> => {
    if (!selected || visibleColumnKeys.length === 0) return
    setExporting(true)
    setError(null)
    setExportNotice(null)
    try {
      const exported = await window.workbench.data.exportDataset({
        fileName: `${selected.title}.xlsx`,
        datasetId: selected.id,
        title: selected.title,
        period: appliedPeriod || undefined,
        keyword: appliedKeyword || undefined,
        columns: visibleColumnKeys,
      })
      if (!exported.canceled) {
        setExportNotice(exportNoticeText(exported.filePath, exported.rowCount))
      }
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    } finally {
      if (mountedRef.current) setExporting(false)
    }
  }

  const selectedColumns = selected?.columns ?? []
  const columns = result?.columns ?? selectedColumns
  const visibleColumns = columns.filter((column) => !hiddenKeys.includes(column.key))
  const visibleColumnKeys = visibleColumns.map((column) => column.key)
  const totalWidth = visibleColumns.reduce(
    (sum, column) => sum + columnWidth(column.label),
    0,
  )
  const hasAppliedFilters = appliedPeriod !== '' || appliedKeyword !== ''
  const rangeLabel = result
    ? result.rows.length === 0
      ? `共 ${result.total} 条`
      : `第 ${offset + 1}–${offset + result.rows.length} 条，共 ${result.total} 条`
    : ''
  const page = result ? Math.floor(offset / PAGE_SIZE) + 1 : 1
  const pageCount = result ? Math.max(1, Math.ceil(result.total / PAGE_SIZE)) : 1

  return (
    <>
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      <div className="dataset-layout">
        <aside className="card dataset-list-pane" aria-label="数据表列表">
          <h3>数据表列表</h3>
          {datasets.length === 0 ? (
            <p className="empty-hint">暂无数据表</p>
          ) : (
            <ul className="dataset-list">
              {datasets.map((dataset) => {
                const isActive = dataset.id === selectedId
                return (
                  <li key={dataset.id}>
                    <button
                      type="button"
                      className={isActive ? 'dataset-item active' : 'dataset-item'}
                      aria-pressed={isActive}
                      onClick={() => handleSelect(dataset)}
                    >
                      <span className="dataset-item-title">{dataset.title}</span>
                      <span className="dataset-item-meta">
                        {dataset.columns.length} 个字段
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </aside>

        <section
          className={
            loading && result
              ? 'card dataset-result-pane loading'
              : 'card dataset-result-pane'
          }
          aria-label="数据表查询"
        >
          {selected ? (
            <>
              <header className="dataset-panel-header">
                <div className="dataset-panel-title">
                  <h3>{selected.title}</h3>
                  <span className="dataset-field-count">
                    {selected.columns.length} 个字段
                  </span>
                </div>
                <div className="dataset-panel-actions">
                  {selected.manualImport && (
                    <>
                      <button
                        type="button"
                        className="ghost-button"
                        onClick={() => setMappingTarget(selected)}
                      >
                        账号映射
                      </button>
                      <button
                        type="button"
                        className="primary-button"
                        onClick={() => setImportTarget(selected)}
                      >
                        导入账单
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="ghost-button"
                    disabled={exporting || visibleColumns.length === 0}
                    onClick={() => void handleExport()}
                  >
                    {exporting ? '导出中…' : '导出 Excel'}
                  </button>
                  <ColumnSettings
                    columns={columns}
                    visibleKeys={visibleColumnKeys}
                    onChange={handleColumnSettingsChange}
                  />
                </div>
              </header>

              {exportNotice && (
                <div className="export-notice" role="status">
                  {exportNotice}
                </div>
              )}

              <form className="toolbar dataset-toolbar" onSubmit={handleSearch}>
                <label htmlFor="dataset-period">账期</label>
                <MonthPicker
                  id="dataset-period"
                  value={periodInput}
                  onChange={setPeriodInput}
                  placeholder="全部"
                  allowClear
                />
                <label htmlFor="dataset-keyword">关键词</label>
                <div className="dataset-search-field">
                  <svg
                    className="dataset-search-icon"
                    viewBox="0 0 16 16"
                    width="14"
                    height="14"
                    aria-hidden="true"
                    focusable="false"
                  >
                    <circle
                      cx="7"
                      cy="7"
                      r="4.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    />
                    <line
                      x1="10.5"
                      y1="10.5"
                      x2="14"
                      y2="14"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                  </svg>
                  <input
                    id="dataset-keyword"
                    className="keyword-input"
                    type="text"
                    value={keywordInput}
                    placeholder="搜索全部字段"
                    onChange={(e) => setKeywordInput(e.target.value)}
                  />
                </div>
                <button type="submit" className="primary-button">
                  查询
                </button>
                {hasAppliedFilters && (
                  <button type="button" className="ghost-button" onClick={handleReset}>
                    重置
                  </button>
                )}
              </form>

              {result ? (
                <>
                  {visibleColumns.length === 0 ? (
                    <div className="dataset-table-scroll dataset-empty-state">
                      <p>请在上方「列设置」中勾选要显示的列</p>
                    </div>
                  ) : result.rows.length === 0 ? (
                    <div className="dataset-table-scroll dataset-empty-state">
                      {hasAppliedFilters ? (
                        <>
                          <p>没有匹配的数据</p>
                          <button
                            type="button"
                            className="ghost-button"
                            onClick={handleReset}
                          >
                            清空筛选
                          </button>
                        </>
                      ) : (
                        <p>该数据表暂无数据</p>
                      )}
                    </div>
                  ) : (
                    <div className="dataset-table-scroll">
                      <table
                        className="data-table dataset-table"
                        style={{ width: totalWidth }}
                      >
                        <colgroup>
                          {visibleColumns.map((column) => (
                            <col
                              key={column.key}
                              style={{ width: columnWidth(column.label) }}
                            />
                          ))}
                        </colgroup>
                        <thead>
                          <tr>
                            {visibleColumns.map((column, index) => (
                              <th
                                key={column.key}
                                scope="col"
                                className={
                                  index === 0
                                    ? 'cell-ellipsis sticky-col'
                                    : 'cell-ellipsis'
                                }
                                title={column.label}
                              >
                                {column.label}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {result.rows.map((row, rowIndex) => (
                            <tr key={rowIndex}>
                              {visibleColumns.map((column, index) => {
                                const value = formatCell(row[column.key])
                                return (
                                  <td
                                    key={column.key}
                                    className={
                                      index === 0
                                        ? 'cell-ellipsis sticky-col'
                                        : 'cell-ellipsis'
                                    }
                                    title={value !== '' ? value : undefined}
                                  >
                                    {value}
                                  </td>
                                )
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <div className="dataset-footer">
                    <span className="result-count">{rangeLabel}</span>
                    {result.total > PAGE_SIZE && (
                      <div className="dataset-pager">
                        <button type="button" disabled={offset <= 0} onClick={handlePrev}>
                          上一页
                        </button>
                        <span className="dataset-page-indicator">
                          {`${page} / ${pageCount}`}
                        </span>
                        <button
                          type="button"
                          disabled={offset + PAGE_SIZE >= result.total}
                          onClick={handleNext}
                        >
                          下一页
                        </button>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="dataset-table-scroll dataset-empty-state">
                  <p>加载中…</p>
                </div>
              )}
            </>
          ) : (
            <div className="dataset-table-scroll dataset-empty-state">
              <p>请选择数据表</p>
            </div>
          )}
        </section>
      </div>
      {importTarget && (
        <ImportBillModal
          dataset={importTarget}
          onClose={() => setImportTarget(null)}
          onImported={() => {
            void reloadDatasets(importTarget.id)
          }}
        />
      )}
      {mappingTarget && (
        <AccountMappingModal
          dataset={mappingTarget}
          onClose={() => setMappingTarget(null)}
          onChanged={() => {
            void reloadDatasets(mappingTarget.id)
          }}
        />
      )}
    </>
  )
}

function RawFilesView(): JSX.Element {
  const [files, setFiles] = useState<RawFileInfo[]>([])
  const [error, setError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportNotice, setExportNotice] = useState<string | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    const load = async (): Promise<void> => {
      setError(null)
      try {
        const list = await window.workbench.data.listRawFiles()
        if (mountedRef.current) setFiles(list)
      } catch (err) {
        if (mountedRef.current) setError(errorMessage(err))
      }
    }
    void load()
    return () => {
      mountedRef.current = false
    }
  }, [])

  const handleReveal = async (id: string): Promise<void> => {
    setError(null)
    try {
      await window.workbench.data.revealRawFile(id)
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    }
  }

  const handleExport = async (): Promise<void> => {
    setExporting(true)
    setError(null)
    setExportNotice(null)
    try {
      const rows = files.map((file) => ({
        period: file.period,
        source: file.source,
        ownerName: file.ownerName,
        fileName: baseName(file.path),
        importedAt: formatTime(file.importedAt),
        version: file.isCurrent ? '当前' : '历史',
        parseStatus: PARSE_STATUS_LABELS[file.parseStatus],
      }))
      const exported = await window.workbench.data.exportTable({
        fileName: '原始报表.xlsx',
        sheetName: '原始报表',
        columns: RAW_FILE_EXPORT_COLUMNS,
        rows,
      })
      if (!exported.canceled) {
        setExportNotice(exportNoticeText(exported.filePath, exported.rowCount))
      }
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    } finally {
      if (mountedRef.current) setExporting(false)
    }
  }

  return (
    <>
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      <section className="card" aria-label="原始报表">
        <div className="table-card-header">
          <h3>原始报表</h3>
          <button
            type="button"
            className="ghost-button"
            disabled={exporting}
            onClick={() => void handleExport()}
          >
            {exporting ? '导出中…' : '导出 Excel'}
          </button>
        </div>
        {exportNotice && (
          <div className="export-notice" role="status">
            {exportNotice}
          </div>
        )}
        {files.length === 0 ? (
          <p className="empty-hint">暂无原始报表</p>
        ) : (
          <table className="data-table raw-files-table">
            <thead>
              <tr>
                <th>账期</th>
                <th>来源</th>
                <th>所属账号</th>
                <th>文件名</th>
                <th>采集时间</th>
                <th>版本</th>
                <th>解析状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {files.map((file) => (
                <tr key={file.id}>
                  <td>{file.period}</td>
                  <td>{file.source}</td>
                  <td>{file.ownerName}</td>
                  <td title={file.path}>{baseName(file.path)}</td>
                  <td>{formatTime(file.importedAt)}</td>
                  <td>
                    <span className={`badge raw-version-${file.isCurrent ? 'current' : 'history'}`}>
                      {file.isCurrent ? '当前' : '历史'}
                    </span>
                  </td>
                  <td>
                    <span className={`badge parse-status-${file.parseStatus}`}>
                      {PARSE_STATUS_LABELS[file.parseStatus]}
                    </span>
                  </td>
                  <td className="row-actions">
                    <button type="button" onClick={() => void handleReveal(file.id)}>
                      在文件夹中显示
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  )
}

function BatchesView(): JSX.Element {
  const [batches, setBatches] = useState<CollectionBatchSummary[]>([])
  const [selectedBatch, setSelectedBatch] = useState<CollectionBatch | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [exporting, setExporting] = useState<'summary' | 'detail' | null>(null)
  const [exportNotice, setExportNotice] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const requestSeqRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    const load = async (): Promise<void> => {
      setError(null)
      try {
        const list = await window.workbench.collection.listBatches()
        if (mountedRef.current) setBatches(list)
      } catch (err) {
        if (mountedRef.current) setError(errorMessage(err))
      }
    }
    void load()
    return () => {
      mountedRef.current = false
    }
  }, [])

  const handleSelect = async (batchId: string): Promise<void> => {
    const seq = ++requestSeqRef.current
    setError(null)
    setSelectedBatch(null)
    try {
      const batch = await window.workbench.collection.getBatch(batchId)
      if (mountedRef.current && seq === requestSeqRef.current) setSelectedBatch(batch)
    } catch (err) {
      if (mountedRef.current && seq === requestSeqRef.current) setError(errorMessage(err))
    }
  }

  const handleExportSummaries = async (): Promise<void> => {
    setExporting('summary')
    setError(null)
    setExportNotice(null)
    try {
      const exported = await window.workbench.data.exportTable({
        fileName: '采集记录.xlsx',
        sheetName: '采集记录',
        columns: BATCH_EXPORT_COLUMNS,
        rows: batches.map((summary) => ({
          id: summary.id,
          period: summary.period,
          startedAt: formatTime(summary.startedAt),
          finishedAt: summary.finishedAt ? formatTime(summary.finishedAt) : '进行中',
          total: summary.total,
          succeeded: summary.succeeded,
          failed: summary.failed,
          loginRequired: summary.loginRequired,
        })),
      })
      if (!exported.canceled) {
        setExportNotice(exportNoticeText(exported.filePath, exported.rowCount))
      }
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    } finally {
      if (mountedRef.current) setExporting(null)
    }
  }

  const handleExportRuns = async (): Promise<void> => {
    if (!selectedBatch) return
    setExporting('detail')
    setError(null)
    setExportNotice(null)
    try {
      const exported = await window.workbench.data.exportTable({
        fileName: `批次明细-${selectedBatch.id}.xlsx`,
        sheetName: '批次明细',
        columns: BATCH_RUN_EXPORT_COLUMNS,
        rows: selectedBatch.runs.map((run) => ({
          item: run.itemName || run.itemId,
          account: run.accountName,
          status: RUN_STATUS_LABELS[run.status],
          message: run.message,
          rowCounts: formatRowCounts(run.rowCounts),
          parseErrors: formatParseErrors(run.parseErrors),
        })),
      })
      if (!exported.canceled) {
        setExportNotice(exportNoticeText(exported.filePath, exported.rowCount))
      }
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    } finally {
      if (mountedRef.current) setExporting(null)
    }
  }

  return (
    <>
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {exportNotice && (
        <div className="export-notice" role="status">
          {exportNotice}
        </div>
      )}

      <section className="card" aria-label="历史批次">
        <div className="table-card-header">
          <h3>历史批次</h3>
          <button
            type="button"
            className="ghost-button"
            disabled={exporting !== null}
            onClick={() => void handleExportSummaries()}
          >
            {exporting === 'summary' ? '导出中…' : '导出 Excel'}
          </button>
        </div>
        {batches.length === 0 ? (
          <p className="empty-hint">暂无历史批次</p>
        ) : (
          <table className="data-table batches-table">
            <thead>
              <tr>
                <th>批次</th>
                <th>账期</th>
                <th>开始时间</th>
                <th>完成时间</th>
                <th>总数</th>
                <th>成功</th>
                <th>失败</th>
                <th>需登录</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((summary) => (
                <tr key={summary.id}>
                  <td>
                    <button
                      type="button"
                      className="link-text-button"
                      onClick={() => void handleSelect(summary.id)}
                    >
                      {summary.id}
                    </button>
                  </td>
                  <td>{summary.period}</td>
                  <td>{formatTime(summary.startedAt)}</td>
                  <td>{summary.finishedAt ? formatTime(summary.finishedAt) : '进行中'}</td>
                  <td>{summary.total}</td>
                  <td>{summary.succeeded}</td>
                  <td>{summary.failed}</td>
                  <td>{summary.loginRequired}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card" aria-label="批次明细">
        <div className="table-card-header">
          <h3>批次明细</h3>
          {selectedBatch && (
            <button
              type="button"
              className="ghost-button"
              disabled={exporting !== null}
              onClick={() => void handleExportRuns()}
            >
              {exporting === 'detail' ? '导出中…' : '导出 Excel'}
            </button>
          )}
        </div>
        {selectedBatch ? (
          <>
            <p className="result-summary">
              {`批次 ${selectedBatch.id} · 账期 ${selectedBatch.period} `}
              <span className={`badge batch-${selectedBatch.finishedAt ? 'done' : 'running'}`}>
                {selectedBatch.finishedAt ? '批次已完成' : '批次进行中'}
              </span>
            </p>
            {selectedBatch.runs.length === 0 ? (
              <p className="empty-hint">该批次暂无运行记录</p>
            ) : (
              <table className="data-table batch-runs-table">
                <thead>
                  <tr>
                    <th>采集项</th>
                    <th>账号</th>
                    <th>状态</th>
                    <th>信息</th>
                    <th>行数摘要</th>
                    <th>解析错误</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedBatch.runs.map((run) => (
                    <tr key={run.id}>
                      <td>{run.itemName || run.itemId}</td>
                      <td>{run.accountName}</td>
                      <td>
                        <span className={`badge run-status-${run.status}`}>
                          {RUN_STATUS_LABELS[run.status]}
                        </span>
                      </td>
                      <td>{run.message}</td>
                      <td>{formatRowCounts(run.rowCounts)}</td>
                      <td>{formatParseErrors(run.parseErrors)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        ) : (
          <p className="empty-hint">点击批次查看运行明细</p>
        )}
      </section>
    </>
  )
}

export default function DataPage(): JSX.Element {
  const [tab, setTab] = useState<TabKey>('datasets')

  return (
    <section className="accounts-page data-page">
      <h2>数据管理</h2>
      <div className="subtabs" role="group" aria-label="数据子标签">
        {TABS.map((item) => {
          const isActive = tab === item.key
          return (
            <button
              key={item.key}
              type="button"
              className={isActive ? 'subtab active' : 'subtab'}
              aria-pressed={isActive}
              onClick={() => setTab(item.key)}
            >
              {item.label}
            </button>
          )
        })}
      </div>

      {tab === 'datasets' && <DatasetsView />}
      {tab === 'rawFiles' && <RawFilesView />}
      {tab === 'batches' && <BatchesView />}
    </section>
  )
}
