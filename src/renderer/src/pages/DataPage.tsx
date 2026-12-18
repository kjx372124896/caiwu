import { useEffect, useRef, useState, type JSX } from 'react'
import type {
  DatasetColumn,
  DatasetDef,
  DatasetQueryResult,
  RawFileInfo,
} from '../../../core/data/datasets'
import type {
  CollectionBatch,
  CollectionBatchSummary,
  CollectionRun,
} from '../../../core/collection/runner'
import { formatCents } from '../../../core/money'
import { formatDateTime } from '../utils'

type TabKey = 'datasets' | 'rawFiles' | 'batches'

const TABS: ReadonlyArray<{ key: TabKey; label: string }> = [
  { key: 'datasets', label: '数据集' },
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

function formatCell(column: DatasetColumn, value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  if (column.kind === 'money' && typeof value === 'number') return `¥${formatCents(value)}`
  return String(value)
}

function firstTextColumn(dataset: DatasetDef | null): DatasetColumn | undefined {
  return dataset?.columns.find((column) => column.kind === 'text')
}

function buildQueryInput(
  dataset: DatasetDef,
  period: string,
  keyword: string,
  offset: number,
): {
  datasetId: string
  period?: string
  filters?: Record<string, string>
  limit: number
  offset: number
} {
  const textColumn = firstTextColumn(dataset)
  return {
    datasetId: dataset.id,
    period: period || undefined,
    filters: keyword && textColumn ? { [textColumn.key]: keyword } : undefined,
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
  const [error, setError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const requestSeqRef = useRef(0)

  const selected = datasets.find((dataset) => dataset.id === selectedId) ?? null
  const textColumn = firstTextColumn(selected)

  const runQuery = async (
    dataset: DatasetDef,
    period: string,
    keyword: string,
    nextOffset: number,
  ): Promise<void> => {
    const seq = ++requestSeqRef.current
    setError(null)
    try {
      const next = await window.workbench.data.queryDataset(
        buildQueryInput(dataset, period, keyword, nextOffset),
      )
      if (!mountedRef.current || seq !== requestSeqRef.current) return
      setResult(next)
      setOffset(nextOffset)
    } catch (err) {
      if (mountedRef.current && seq === requestSeqRef.current) setError(errorMessage(err))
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
    void runQuery(dataset, '', '', 0)
  }

  const handleSearch = (): void => {
    if (!selected) return
    const period = periodInput
    const keyword = textColumn ? keywordInput : ''
    setAppliedPeriod(period)
    setAppliedKeyword(keyword)
    void runQuery(selected, period, keyword, 0)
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

  return (
    <>
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      <div className="dataset-layout">
        <aside className="card dataset-list-pane" aria-label="数据集列表">
          <h3>数据集列表</h3>
          {datasets.length === 0 ? (
            <p className="empty-hint">暂无数据集</p>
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
                      {dataset.title}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </aside>

        <section className="card dataset-result-pane" aria-label="数据集查询">
          {selected ? (
            <>
              <div className="toolbar dataset-toolbar">
                <label htmlFor="dataset-period">账期</label>
                <input
                  id="dataset-period"
                  className="period-input"
                  value={periodInput}
                  placeholder="全部"
                  onChange={(e) => setPeriodInput(e.target.value)}
                />
                {textColumn && (
                  <>
                    <label htmlFor="dataset-keyword">关键词</label>
                    <input
                      id="dataset-keyword"
                      className="keyword-input"
                      type="text"
                      value={keywordInput}
                      placeholder={`按${textColumn.label}筛选`}
                      onChange={(e) => setKeywordInput(e.target.value)}
                    />
                  </>
                )}
                <button type="button" className="primary-button" onClick={handleSearch}>
                  查询
                </button>
              </div>

              {result ? (
                <>
                  <table className="data-table dataset-table">
                    <thead>
                      <tr>
                        {result.columns.map((column) => (
                          <th key={column.key}>{column.label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.map((row, rowIndex) => (
                        <tr key={rowIndex}>
                          {result.columns.map((column) => (
                            <td key={column.key}>{formatCell(column, row[column.key])}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {result.rows.length === 0 && <p className="empty-hint">暂无数据</p>}
                  <div className="pagination">
                    <span className="result-count">{`共 ${result.total} 条`}</span>
                    {result.total > PAGE_SIZE && (
                      <>
                        <button type="button" disabled={offset <= 0} onClick={handlePrev}>
                          上一页
                        </button>
                        <button
                          type="button"
                          disabled={offset + PAGE_SIZE >= result.total}
                          onClick={handleNext}
                        >
                          下一页
                        </button>
                      </>
                    )}
                  </div>
                </>
              ) : (
                <p className="empty-hint">加载中…</p>
              )}
            </>
          ) : (
            <p className="empty-hint">请选择数据集</p>
          )}
        </section>
      </div>
    </>
  )
}

function RawFilesView(): JSX.Element {
  const [files, setFiles] = useState<RawFileInfo[]>([])
  const [error, setError] = useState<string | null>(null)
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

  return (
    <>
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      <section className="card" aria-label="原始报表">
        <h3>原始报表</h3>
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

  return (
    <>
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      <section className="card" aria-label="历史批次">
        <h3>历史批次</h3>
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
        <h3>批次明细</h3>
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
