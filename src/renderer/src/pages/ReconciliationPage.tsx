import { useEffect, useMemo, useRef, useState, type FormEvent, type JSX } from 'react'
import { formatCents } from '../../../core/money'
import type { Store } from '../../../core/records/service'
import type { Disposition, ExceptionRow, LatestRun } from '../../../core/reconciliations/runner'
import { lastMonth } from '../utils'

const DISPOSITION_LABELS: Record<Disposition, string> = {
  pending: '待处理',
  handled: '已处理',
  ignored: '已忽略'
}

const DISPOSITIONS: Disposition[] = ['handled', 'ignored', 'pending']

const DETAIL_LABELS: Record<string, string> = {
  storeId: '店铺ID',
  storeName: '店铺',
  orderCount: '订单数',
  orderSalesCents: '订单销售额',
  refundCount: '退款笔数',
  refundCents: '退款金额',
  expenseCents: '支出',
  salesCents: '销售额',
  netCents: '净额'
}

function detailColumnLabel(key: string): string {
  return DETAIL_LABELS[key] ?? key
}

function formatDetailValue(key: string, value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  if (key.endsWith('Cents') && typeof value === 'number') return `¥${formatCents(value)}`
  return String(value)
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export default function ReconciliationPage(): JSX.Element {
  const [items, setItems] = useState<{ id: string; name: string }[]>([])
  const [stores, setStores] = useState<Store[]>([])
  const [itemId, setItemId] = useState('')
  const [period, setPeriod] = useState(() => lastMonth())
  const [includeRefunds, setIncludeRefunds] = useState(true)
  const [result, setResult] = useState<LatestRun | null | undefined>(undefined)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const selectionRef = useRef({ itemId, period })
  selectionRef.current = { itemId, period }
  const latestRequestRef = useRef(0)

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        const [list, storeList] = await Promise.all([
          window.workbench.reconciliations.list(),
          window.workbench.records.listStores()
        ])
        if (cancelled) return
        setItems(list)
        setStores(storeList)
        setItemId((current) => current || (list[0]?.id ?? ''))
      } catch (e) {
        if (!cancelled) setError(errorMessage(e))
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    setResult(undefined)
    if (!itemId || !period) return
    let cancelled = false
    const requestId = ++latestRequestRef.current
    const fetchLatest = async (): Promise<void> => {
      try {
        const latest = await window.workbench.reconciliations.latest(itemId, period)
        if (!cancelled && requestId === latestRequestRef.current) setResult(latest)
      } catch (e) {
        if (!cancelled && requestId === latestRequestRef.current) setError(errorMessage(e))
      }
    }
    void fetchLatest()
    return () => {
      cancelled = true
    }
  }, [itemId, period])

  const storesById = useMemo(() => new Map(stores.map((store) => [store.id, store])), [stores])

  const storeLabel = (storeId: string | null): string => {
    if (storeId === null) return '全部店铺'
    return storesById.get(storeId)?.name ?? storeId
  }

  const metricGroups = useMemo(() => {
    if (!result) return []
    const groups = new Map<string | null, LatestRun['metrics']>()
    for (const metric of result.metrics) {
      const existing = groups.get(metric.storeId)
      if (existing) existing.push(metric)
      else groups.set(metric.storeId, [metric])
    }
    return [...groups.entries()]
  }, [result])

  const detailColumns = useMemo(() => {
    if (!result || result.details.length === 0) return []
    const columns = new Set<string>()
    for (const row of result.details) {
      for (const key of Object.keys(row)) columns.add(key)
    }
    return [...columns]
  }, [result])

  const refreshLatest = async (targetItemId: string, targetPeriod: string): Promise<void> => {
    const current = selectionRef.current
    if (current.itemId !== targetItemId || current.period !== targetPeriod) return
    const requestId = ++latestRequestRef.current
    const latest = await window.workbench.reconciliations.latest(targetItemId, targetPeriod)
    const after = selectionRef.current
    if (
      requestId === latestRequestRef.current &&
      after.itemId === targetItemId &&
      after.period === targetPeriod
    ) {
      setResult(latest)
    }
  }

  const onRun = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!itemId || running) return
    setRunning(true)
    setError(null)
    try {
      await window.workbench.reconciliations.run({
        itemId,
        period,
        params: { includeRefunds }
      })
      await refreshLatest(itemId, period)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setRunning(false)
    }
  }

  const onSetDisposition = async (id: number, disposition: Disposition): Promise<void> => {
    if (!itemId) return
    setError(null)
    try {
      await window.workbench.exceptions.setDisposition(id, { disposition })
      await refreshLatest(itemId, period)
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  const renderException = (ex: ExceptionRow): JSX.Element => (
    <li className="exception-row" key={ex.id}>
      <div className="exception-main">
        <span className="exception-message">{ex.message}</span>
        {ex.amountCents !== null && (
          <span className="exception-amount">{`¥${formatCents(ex.amountCents)}`}</span>
        )}
        <span className={`account-status exception-status status-${ex.disposition}`}>
          {ex.isOpen ? DISPOSITION_LABELS[ex.disposition] : '已消除'}
        </span>
      </div>
      <div className="exception-actions">
        {DISPOSITIONS.map((disposition) => (
          <button
            key={disposition}
            type="button"
            className={ex.disposition === disposition && ex.isOpen ? 'secondary active' : 'secondary'}
            onClick={() => void onSetDisposition(ex.id, disposition)}
          >
            {DISPOSITION_LABELS[disposition]}
          </button>
        ))}
      </div>
    </li>
  )

  return (
    <section className="reconciliation-page page">
      <form className="account-form" onSubmit={(e) => void onRun(e)}>
        <label>
          对账项
          <select value={itemId} onChange={(e) => setItemId(e.target.value)}>
            {items.length === 0 && <option value="">暂无对账项</option>}
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          账期
          <input
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            placeholder="YYYY-MM"
          />
        </label>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={includeRefunds}
            onChange={(e) => setIncludeRefunds(e.target.checked)}
          />
          扣减售后退款
        </label>
        <button type="submit" disabled={running || !itemId}>
          {running ? '运行中…' : '运行'}
        </button>
      </form>

      {error && <div className="error-banner">{error}</div>}

      {result === undefined && !error && <div className="empty-hint">加载中…</div>}
      {result === null && <div className="empty-hint">暂无结果</div>}

      {result && (
        <>
          <div className="panel">
            <h2>指标</h2>
            {metricGroups.length === 0 && <div className="empty-hint">暂无指标</div>}
            {metricGroups.map(([storeId, metrics]) => (
              <div className="metric-group" key={storeId ?? 'all'}>
                <h3>{storeLabel(storeId)}</h3>
                <ul className="metric-list">
                  {metrics.map((metric) => (
                    <li className="metric-row" key={`${storeId ?? 'all'}:${metric.key}`}>
                      <span className="metric-label">{metric.label}</span>
                      <span className="metric-value">{`¥${formatCents(metric.valueCents)}`}</span>
                      {metric.note && <span className="metric-note">{metric.note}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>

          <div className="panel">
            <h2>详情</h2>
            {result.details.length === 0 ? (
              <div className="empty-hint">暂无详情</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    {detailColumns.map((column) => (
                      <th key={column}>{detailColumnLabel(column)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.details.map((row, index) => (
                    <tr key={index}>
                      {detailColumns.map((column) => (
                        <td key={column}>{formatDetailValue(column, row[column])}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="panel">
            <h2>异常</h2>
            {result.exceptions.length === 0 ? (
              <div className="empty-hint">暂无异常</div>
            ) : (
              <ul className="exception-list">
                {result.exceptions.map((ex) => renderException(ex))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  )
}
