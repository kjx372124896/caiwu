import { useEffect, useRef, useState, type JSX } from 'react'
import type { Account } from '../../../core/accounts/accounts'
import type { Category } from '../../../core/accounts/categories'
import type { ParamField } from '../../../core/collection/types'
import { formatCents } from '../../../core/money'
import type { StatBinding } from '../../../core/statistics/bindings'
import type { Disposition, ExceptionRow, LatestStatRun } from '../../../core/statistics/runner'
import type { StatItemInfo } from '../../../core/statistics/types'
import { lastMonth } from '../utils'

interface ItemDraft {
  storeCategoryId: string
  params: Record<string, unknown>
  enabled: boolean
}

const DISPOSITION_LABELS: Record<Disposition, string> = {
  pending: '待处理',
  handled: '已处理',
  ignored: '已忽略',
}

const DISPOSITION_ACTIONS: ReadonlyArray<{ disposition: Disposition; label: string }> = [
  { disposition: 'handled', label: '已处理' },
  { disposition: 'ignored', label: '已忽略' },
  { disposition: 'pending', label: '待处理' },
]

const DETAIL_COLUMN_ORDER: ReadonlyArray<string> = [
  'storeId',
  'storeName',
  'orderCount',
  'orderSalesCents',
  'refundCount',
  'refundCents',
  'expenseCents',
  'salesCents',
  'netCents',
]

const DETAIL_HEADERS: Record<string, string> = {
  storeId: '店铺ID',
  storeName: '店铺',
  orderCount: '订单数',
  orderSalesCents: '订单销售额',
  refundCount: '退款笔数',
  refundCents: '退款金额',
  expenseCents: '支出',
  salesCents: '销售额',
  netCents: '净额',
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function buildDraft(
  item: StatItemInfo,
  binding: StatBinding | undefined,
): ItemDraft {
  const params: Record<string, unknown> = { ...(binding?.params ?? {}) }
  for (const field of item.paramFields) {
    if (params[field.key] === undefined) params[field.key] = field.default
  }
  return {
    storeCategoryId: binding?.storeCategoryId ?? '',
    params,
    enabled: binding ? binding.enabled : true,
  }
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) out[key] = canonicalValue(record[key])
    return out
  }
  return value
}

function bindingSignature(binding: StatBinding | undefined): string {
  if (!binding) return ''
  return JSON.stringify({
    storeCategoryId: binding.storeCategoryId,
    enabled: binding.enabled,
    params: canonicalValue(binding.params),
  })
}

function exceptionStatus(ex: ExceptionRow): string {
  if (!ex.isOpen) return '已消除'
  return DISPOSITION_LABELS[ex.disposition] ?? ex.disposition
}

function exceptionStatusClass(ex: ExceptionRow): string {
  if (!ex.isOpen) return 'badge'
  if (ex.disposition === 'handled') return 'badge status-handled'
  if (ex.disposition === 'ignored') return 'badge status-ignored'
  return 'badge'
}

function formatDetailCell(key: string, value: string | number | null): string {
  if (value === null || value === undefined) return '—'
  if (key.endsWith('Cents') && typeof value === 'number') return `¥${formatCents(value)}`
  return String(value)
}

function hasStoreId(row: Record<string, string | number | null>): boolean {
  const value = row.storeId
  return value !== null && value !== undefined && value !== ''
}

function detailKeys(rows: Record<string, string | number | null>[]): string[] {
  const present = new Set<string>()
  for (const row of rows) {
    for (const key of Object.keys(row)) present.add(key)
  }
  const ordered: string[] = []
  for (const key of DETAIL_COLUMN_ORDER) {
    if (present.has(key)) {
      ordered.push(key)
      present.delete(key)
    }
  }
  // Unknown keys keep their first-seen order.
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (present.has(key)) {
        ordered.push(key)
        present.delete(key)
      }
    }
  }
  return ordered
}

function StatItemCard(props: {
  item: StatItemInfo
  binding: StatBinding | undefined
  categories: Category[]
  onSave: (itemId: string, draft: ItemDraft) => Promise<void>
}): JSX.Element {
  const { item, binding, categories, onSave } = props
  const signature = bindingSignature(binding)
  const syncedSignatureRef = useRef(signature)
  const [draft, setDraft] = useState<ItemDraft>(() => buildDraft(item, binding))
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    // Re-sync only when this item's persisted binding content changes; reloading
    // all bindings after another card saves must keep this card's unsaved edits.
    if (syncedSignatureRef.current === signature) return
    syncedSignatureRef.current = signature
    setDraft(buildDraft(item, binding))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])

  const setParam = (key: string, value: unknown): void => {
    setSaved(false)
    setDraft((current) => ({ ...current, params: { ...current.params, [key]: value } }))
  }

  const handleSave = async (): Promise<void> => {
    setSaving(true)
    const params: Record<string, unknown> = {}
    for (const field of item.paramFields) {
      const value = draft.params[field.key]
      params[field.key] = value !== undefined ? value : field.default
    }
    try {
      await onSave(item.id, {
        storeCategoryId: draft.storeCategoryId,
        params,
        enabled: draft.enabled,
      })
      setSaved(true)
    } catch {
      // The parent shows the error banner; keep the current draft untouched.
    } finally {
      setSaving(false)
    }
  }

  const renderParamField = (field: ParamField): JSX.Element => {
    const id = `statistics-${item.id}-param-${field.key}`
    const value = draft.params[field.key]
    if (field.kind === 'boolean') {
      return (
        <label className="checkbox-label" key={field.key} htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            checked={Boolean(value)}
            onChange={(e) => setParam(field.key, e.target.checked)}
          />
          {field.label}
        </label>
      )
    }
    if (field.kind === 'number') {
      return (
        <div className="form-row" key={field.key}>
          <label htmlFor={id}>{field.label}</label>
          <input
            id={id}
            type="number"
            value={value === undefined || value === null ? '' : String(value)}
            onChange={(e) =>
              setParam(field.key, e.target.value === '' ? 0 : Number(e.target.value))
            }
          />
        </div>
      )
    }
    return (
      <div className="form-row" key={field.key}>
        <label htmlFor={id}>{field.label}</label>
        <input
          id={id}
          type="text"
          value={value === undefined || value === null ? '' : String(value)}
          onChange={(e) => setParam(field.key, e.target.value)}
        />
      </div>
    )
  }

  return (
    <article className="card collection-item" aria-label={item.name}>
      <div className="collection-item-head">
        <h3>{item.name}</h3>
        <code className="item-key">{item.id}</code>
      </div>
      <p className="item-meta collection-item-desc">{item.description}</p>

      {item.paramFields.length > 0 && (
        <div className="param-fields">{item.paramFields.map(renderParamField)}</div>
      )}

      <div className="form-row">
        <label htmlFor={`statistics-${item.id}-store-category`}>店铺分类</label>
        <select
          id={`statistics-${item.id}-store-category`}
          value={draft.storeCategoryId}
          onChange={(e) => {
            const storeCategoryId = e.target.value
            setSaved(false)
            setDraft((current) => ({ ...current, storeCategoryId }))
          }}
        >
          <option value="">未绑定分类</option>
          {categories.map((cat) => (
            <option key={cat.id} value={cat.id}>
              {cat.name}
            </option>
          ))}
        </select>
      </div>

      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(e) => {
            setSaved(false)
            setDraft((current) => ({ ...current, enabled: e.target.checked }))
          }}
        />
        启用
      </label>

      <div className="inline-actions">
        <button type="button" disabled={saving} onClick={() => void handleSave()}>
          保存绑定
        </button>
        {saved && (
          <span className="saved-hint" role="status">
            已保存
          </span>
        )}
      </div>
    </article>
  )
}

export default function StatisticsPage(): JSX.Element {
  const [items, setItems] = useState<StatItemInfo[]>([])
  const [bindings, setBindings] = useState<StatBinding[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [period, setPeriod] = useState<string>(() => lastMonth())
  const [selectedStoreId, setSelectedStoreId] = useState('')
  const [latestByItem, setLatestByItem] = useState<Record<string, LatestStatRun | null>>({})
  const [metaLoaded, setMetaLoaded] = useState(false)
  const [latestLoaded, setLatestLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)

  const mountedRef = useRef(true)
  const requestSeqRef = useRef(0)
  const periodRef = useRef(period)
  periodRef.current = period

  const fetchLatest = async (
    itemList: StatItemInfo[],
    bindingList: StatBinding[],
    targetPeriod: string,
  ): Promise<void> => {
    const seq = ++requestSeqRef.current
    const targets = itemList.filter((item) => {
      const binding = bindingList.find((candidate) => candidate.itemId === item.id)
      return Boolean(binding && binding.enabled && binding.storeCategoryId)
    })
    try {
      const results = await Promise.all(
        targets.map((item) => window.workbench.statistics.latest(item.id, targetPeriod)),
      )
      if (
        !mountedRef.current ||
        seq !== requestSeqRef.current ||
        targetPeriod !== periodRef.current
      ) {
        return
      }
      const next: Record<string, LatestStatRun | null> = {}
      targets.forEach((item, index) => {
        next[item.id] = results[index] ?? null
      })
      setLatestByItem(next)
      setLatestLoaded(true)
    } catch (err) {
      if (
        mountedRef.current &&
        seq === requestSeqRef.current &&
        targetPeriod === periodRef.current
      ) {
        setError(errorMessage(err))
        setLatestLoaded(true)
      }
    }
  }

  const reloadItem = async (itemId: string): Promise<void> => {
    const seq = requestSeqRef.current
    const targetPeriod = periodRef.current
    const result = await window.workbench.statistics.latest(itemId, targetPeriod)
    if (
      !mountedRef.current ||
      seq !== requestSeqRef.current ||
      targetPeriod !== periodRef.current
    ) {
      return
    }
    setLatestByItem((current) => ({ ...current, [itemId]: result ?? null }))
  }

  useEffect(() => {
    mountedRef.current = true
    const load = async (): Promise<void> => {
      setError(null)
      try {
        const [itemList, bindingList, categoryList, accountList] = await Promise.all([
          window.workbench.statistics.items(),
          window.workbench.statistics.bindings(),
          window.workbench.categories.list(),
          window.workbench.accounts.list(),
        ])
        if (!mountedRef.current) return
        setItems(itemList)
        setBindings(bindingList)
        setCategories(categoryList)
        setAccounts(accountList)
        setMetaLoaded(true)
      } catch (err) {
        if (mountedRef.current) setError(errorMessage(err))
      }
    }
    void load()
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!metaLoaded) return
    // 账期变化时先清空旧结果，避免新账期下短暂显示旧账期数据。
    setLatestByItem({})
    setLatestLoaded(false)
    void fetchLatest(items, bindings, period)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metaLoaded, period])

  const handleSave = async (itemId: string, draft: ItemDraft): Promise<void> => {
    setError(null)
    try {
      await window.workbench.statistics.saveBinding(itemId, {
        storeCategoryId: draft.storeCategoryId || null,
        enabled: draft.enabled,
        params: draft.params,
      })
      const list = await window.workbench.statistics.bindings()
      if (!mountedRef.current) return
      setBindings(list)
      await fetchLatest(items, list, period)
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
      throw err
    }
  }

  const handleRun = async (): Promise<void> => {
    setError(null)
    setRunning(true)
    try {
      await window.workbench.statistics.run({ period })
      if (!mountedRef.current) return
      await fetchLatest(items, bindings, period)
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    } finally {
      if (mountedRef.current) setRunning(false)
    }
  }

  const handleDisposition = async (
    itemId: string,
    exceptionId: number,
    disposition: Disposition,
  ): Promise<void> => {
    setError(null)
    try {
      await window.workbench.exceptions.setDisposition(exceptionId, { disposition })
      if (!mountedRef.current) return
      await reloadItem(itemId)
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    }
  }

  const bindingByItem = new Map<string, StatBinding>()
  for (const binding of bindings) {
    if (binding) bindingByItem.set(binding.itemId, binding)
  }

  const firstBound = bindings.find((binding) => binding.enabled && binding.storeCategoryId)
  const storeCategoryId = firstBound?.storeCategoryId ?? null
  const storeAccounts = storeCategoryId
    ? accounts.filter((account) => account.categoryId === storeCategoryId)
    : []
  const visibleStores = selectedStoreId
    ? storeAccounts.filter((account) => account.id === selectedStoreId)
    : storeAccounts

  const itemsWithResult = items.filter((item) => latestByItem[item.id] != null)

  interface SummaryColumn {
    itemId: string
    metricKey: string
    header: string
  }
  const summaryColumns: SummaryColumn[] = []
  for (const item of itemsWithResult) {
    const run = latestByItem[item.id]
    if (!run) continue
    const labelsByKey = new Map<string, string>()
    const keys: string[] = []
    for (const metric of run.metrics) {
      if (!labelsByKey.has(metric.key)) {
        labelsByKey.set(metric.key, metric.label)
        keys.push(metric.key)
      }
    }
    for (const key of keys) {
      summaryColumns.push({
        itemId: item.id,
        metricKey: key,
        header: `${item.name}-${labelsByKey.get(key) ?? key}`,
      })
    }
  }

  const summaryCell = (itemId: string, metricKey: string, storeId: string): string => {
    const run = latestByItem[itemId]
    if (!run) return '—'
    const metric = run.metrics.find(
      (candidate) => candidate.storeId === storeId && candidate.key === metricKey,
    )
    return metric ? `¥${formatCents(metric.valueCents)}` : '—'
  }

  const hasAnyResult = itemsWithResult.length > 0

  return (
    <section className="accounts-page collection-page statistics-page">
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      <section className="card">
        <h2>财务统计</h2>
        <div className="toolbar collection-toolbar statistics-toolbar">
          <label htmlFor="statistics-period">账期</label>
          <input
            id="statistics-period"
            className="period-input"
            value={period}
            placeholder="YYYY-MM"
            onChange={(e) => setPeriod(e.target.value)}
          />
          <label htmlFor="statistics-store">店铺</label>
          <select
            id="statistics-store"
            value={selectedStoreId}
            onChange={(e) => setSelectedStoreId(e.target.value)}
          >
            <option value="">全部店铺</option>
            {storeAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="primary-button"
            disabled={running}
            onClick={() => void handleRun()}
          >
            运行统计
          </button>
        </div>
      </section>

      <section className="collection-items-section" aria-label="统计项">
        <h2>统计项</h2>
        <div className="collection-items">
          {items.map((item) => (
            <StatItemCard
              key={item.id}
              item={item}
              binding={bindingByItem.get(item.id)}
              categories={categories}
              onSave={handleSave}
            />
          ))}
        </div>
        {metaLoaded && items.length === 0 && <p className="empty-hint">暂无统计项</p>}
      </section>

      <section className="card" aria-label="每店汇总">
        <h2>每店汇总</h2>
        {!latestLoaded ? (
          <p className="empty-hint">加载中…</p>
        ) : !hasAnyResult ? (
          <p className="empty-hint">暂无统计结果，请先采集数据后运行统计</p>
        ) : (
          <>
            <table className="data-table statistics-summary-table">
              <thead>
                <tr>
                  <th>店铺</th>
                  {summaryColumns.map((column) => (
                    <th key={`${column.itemId}::${column.metricKey}`}>{column.header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visibleStores.map((store) => (
                  <tr key={store.id}>
                    <td>{store.name}</td>
                    {summaryColumns.map((column) => (
                      <td key={`${column.itemId}::${column.metricKey}`}>
                        {summaryCell(column.itemId, column.metricKey, store.id)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {visibleStores.length === 0 && <p className="empty-hint">暂无店铺</p>}
          </>
        )}
      </section>

      {itemsWithResult.map((item) => {
        const run = latestByItem[item.id]
        if (!run) return null

        const details = run.details.filter((row) => {
          if (!selectedStoreId) return true
          if (!hasStoreId(row)) return true
          return row.storeId === selectedStoreId
        })
        const keys = detailKeys(details)

        const exceptions = run.exceptions.filter(
          (ex) => !selectedStoreId || ex.storeId === selectedStoreId || ex.storeId === null,
        )

        return (
          <section
            className="card"
            key={item.id}
            aria-label={`${item.name}结果`}
          >
            <h2>{item.name}</h2>

            {details.length > 0 && (
              <div className="statistics-details">
                <h3>明细</h3>
                <table className="data-table statistics-details-table">
                  <thead>
                    <tr>
                      {keys.map((key) => (
                        <th key={key}>{DETAIL_HEADERS[key] ?? key}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {details.map((row, rowIndex) => (
                      <tr key={rowIndex}>
                        {keys.map((key) => (
                          <td key={key}>
                            {formatDetailCell(
                              key,
                              row[key] === undefined ? null : row[key],
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="statistics-exceptions">
              <h3>异常</h3>
              {exceptions.length === 0 ? (
                <p className="empty-hint">暂无异常</p>
              ) : (
                <ul className="exception-list">
                  {exceptions.map((ex) => (
                    <li key={ex.id} className="exception-row">
                      <div className="exception-main">
                        <span className="exception-message">{ex.message}</span>
                        {ex.amountCents !== null && (
                          <span className="exception-amount">{`¥${formatCents(ex.amountCents)}`}</span>
                        )}
                        <span className={exceptionStatusClass(ex)}>{exceptionStatus(ex)}</span>
                        {ex.note !== '' && <span className="metric-note">{ex.note}</span>}
                      </div>
                      <div className="exception-actions">
                        {DISPOSITION_ACTIONS.map((action) => {
                          const isCurrent = ex.isOpen && ex.disposition === action.disposition
                          return (
                            <button
                              key={action.disposition}
                              type="button"
                              className={isCurrent ? 'active' : undefined}
                              disabled={!ex.isOpen || isCurrent}
                              onClick={() =>
                                void handleDisposition(item.id, ex.id, action.disposition)
                              }
                            >
                              {action.label}
                            </button>
                          )
                        })}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )
      })}
    </section>
  )
}
