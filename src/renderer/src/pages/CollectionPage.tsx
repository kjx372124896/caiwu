import { useEffect, useRef, useState, type JSX } from 'react'
import type { Account } from '../../../core/accounts/accounts'
import type { Category } from '../../../core/accounts/categories'
import type {
  CollectionBatch,
  CollectionBatchSummary,
  CollectionBinding,
  CollectionRun,
} from '../../../core/collection/runner'
import type { CollectionItemInfo, ParamField } from '../../../core/collection/types'
import { formatDateTime, lastMonth } from '../utils'

const RUN_STATUS_LABELS: Record<CollectionRun['status'], string> = {
  queued: '排队',
  running: '进行中',
  success: '成功',
  failed: '失败',
  login_required: '需重新登录',
}

const POLL_INTERVAL_MS = 1000

interface ItemDraft {
  categoryId: string
  accountIds: string[]
  params: Record<string, unknown>
  enabled: boolean
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function formatTime(iso: string | null): string {
  if (!iso) return ''
  return formatDateTime(iso)
}

function formatRowCounts(counts: Record<string, number>): string {
  const entries = Object.entries(counts)
  if (entries.length === 0) return '—'
  return entries.map(([key, value]) => `${key}: ${value}`).join('，')
}

function formatParseErrors(errors: { rowNumber?: number; message: string }[]): string {
  if (errors.length === 0) return '—'
  const details = errors.map((err) =>
    err.rowNumber !== undefined ? `第${err.rowNumber}行：${err.message}` : err.message,
  )
  return `${errors.length} 条：${details.join('；')}`
}

function buildDraft(
  item: CollectionItemInfo,
  binding: CollectionBinding | undefined,
  categories: Category[],
): ItemDraft {
  let categoryId = ''
  if (binding?.categoryId) {
    categoryId = binding.categoryId
  } else {
    const matched = categories.find((cat) => cat.name === item.categoryHint)
    categoryId = matched?.id ?? ''
  }
  const params: Record<string, unknown> = { ...(binding?.params ?? {}) }
  for (const field of item.paramFields) {
    if (params[field.key] === undefined) params[field.key] = field.default
  }
  return {
    categoryId,
    accountIds: binding ? [...binding.accountIds] : [],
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

function bindingSignature(binding: CollectionBinding | undefined): string {
  if (!binding) return ''
  return JSON.stringify({
    categoryId: binding.categoryId,
    accountIds: binding.accountIds,
    params: canonicalValue(binding.params),
    enabled: binding.enabled,
  })
}

function ItemCard(props: {
  item: CollectionItemInfo
  binding: CollectionBinding | undefined
  categories: Category[]
  accounts: Account[]
  onSave: (itemId: string, draft: ItemDraft) => Promise<void>
}): JSX.Element {
  const { item, binding, categories, accounts, onSave } = props
  const signature = bindingSignature(binding)
  const syncedSignatureRef = useRef(signature)
  const [draft, setDraft] = useState<ItemDraft>(() => buildDraft(item, binding, categories))
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    // Re-sync only when this item's persisted binding content changes; reloading
    // all bindings after another card saves must keep this card's unsaved edits.
    if (syncedSignatureRef.current === signature) return
    syncedSignatureRef.current = signature
    setDraft(buildDraft(item, binding, categories))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])

  const categoryAccounts = draft.categoryId
    ? accounts.filter((account) => account.categoryId === draft.categoryId)
    : []

  const setParam = (key: string, value: unknown): void => {
    setSaved(false)
    setDraft((current) => ({ ...current, params: { ...current.params, [key]: value } }))
  }

  const toggleAccount = (accountId: string, checked: boolean): void => {
    setSaved(false)
    setDraft((current) => {
      const already = current.accountIds.includes(accountId)
      if (checked) {
        return already ? current : { ...current, accountIds: [...current.accountIds, accountId] }
      }
      return { ...current, accountIds: current.accountIds.filter((id) => id !== accountId) }
    })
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
        categoryId: draft.categoryId,
        accountIds: draft.accountIds,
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
    const id = `collection-${item.id}-param-${field.key}`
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

      <div className="form-row">
        <label htmlFor={`collection-${item.id}-category`}>分类</label>
        <select
          id={`collection-${item.id}-category`}
          value={draft.categoryId}
          onChange={(e) => {
            const categoryId = e.target.value
            setSaved(false)
            setDraft((current) => ({ ...current, categoryId, accountIds: [] }))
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

      <fieldset className="link-group">
        <legend>账号</legend>
        {categoryAccounts.map((account) => (
          <label className="checkbox-label" key={account.id}>
            <input
              type="checkbox"
              checked={draft.accountIds.includes(account.id)}
              onChange={(e) => toggleAccount(account.id, e.target.checked)}
            />
            {account.name}
          </label>
        ))}
        {draft.categoryId && categoryAccounts.length === 0 && (
          <span className="empty-hint">该分类暂无账号</span>
        )}
        {!draft.categoryId && <span className="empty-hint">请先选择分类</span>}
      </fieldset>

      {draft.categoryId && draft.accountIds.length === 0 && (
        <p className="empty-hint">未勾选任何账号 = 该分类全部账号</p>
      )}

      {item.paramFields.length > 0 && (
        <div className="param-fields">{item.paramFields.map(renderParamField)}</div>
      )}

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
          保存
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

export default function CollectionPage(): JSX.Element {
  const [items, setItems] = useState<CollectionItemInfo[]>([])
  const [bindings, setBindings] = useState<CollectionBinding[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [batches, setBatches] = useState<CollectionBatchSummary[]>([])
  const [period, setPeriod] = useState<string>(() => lastMonth())
  const [batch, setBatch] = useState<CollectionBatch | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)

  const mountedRef = useRef(true)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const activeBatchIdRef = useRef<string | null>(null)

  const stopPolling = (): void => {
    if (pollRef.current !== null) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
  }

  const reloadBindings = async (): Promise<void> => {
    const list = await window.workbench.collection.bindings()
    if (mountedRef.current) setBindings(list)
  }

  const reloadBatches = async (): Promise<void> => {
    const list = await window.workbench.collection.listBatches()
    if (mountedRef.current) setBatches(list)
  }

  const applyBatch = async (batchId: string): Promise<CollectionBatch> => {
    const next = await window.workbench.collection.getBatch(batchId)
    if (!mountedRef.current) return next
    if (activeBatchIdRef.current !== batchId) return next
    setBatch(next)
    if (next.finishedAt) {
      stopPolling()
      try {
        await reloadBatches()
      } catch (err) {
        if (mountedRef.current) setError(errorMessage(err))
      }
    }
    return next
  }

  const startPolling = (batchId: string): void => {
    stopPolling()
    pollRef.current = setInterval(() => {
      void applyBatch(batchId).catch((err: unknown) => {
        if (mountedRef.current) setError(errorMessage(err))
      })
    }, POLL_INTERVAL_MS)
  }

  useEffect(() => {
    mountedRef.current = true
    const load = async (): Promise<void> => {
      setError(null)
      try {
        const [itemList, bindingList, categoryList, accountList, batchList] = await Promise.all([
          window.workbench.collection.items(),
          window.workbench.collection.bindings(),
          window.workbench.categories.list(),
          window.workbench.accounts.list(),
          window.workbench.collection.listBatches(),
        ])
        if (!mountedRef.current) return
        setItems(itemList)
        setBindings(bindingList)
        setCategories(categoryList)
        setAccounts(accountList)
        setBatches(batchList)
      } catch (err) {
        if (mountedRef.current) setError(errorMessage(err))
      }
    }
    void load()
    return () => {
      mountedRef.current = false
      stopPolling()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleSave = async (itemId: string, draft: ItemDraft): Promise<void> => {
    setError(null)
    try {
      const saved = await window.workbench.collection.saveBinding(itemId, {
        categoryId: draft.categoryId || null,
        accountIds: draft.accountIds,
        params: draft.params,
        enabled: draft.enabled,
      })
      if (!mountedRef.current) return
      setBindings((current) => [...current.filter((item) => item.itemId !== itemId), saved])
      await reloadBindings()
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
      throw err
    }
  }

  const handleRun = async (): Promise<void> => {
    setError(null)
    setRunning(true)
    stopPolling()
    try {
      const { batchId } = await window.workbench.collection.run({ period })
      if (!mountedRef.current) return
      activeBatchIdRef.current = batchId
      const first = await applyBatch(batchId)
      if (!mountedRef.current) return
      if (!first.finishedAt) startPolling(batchId)
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    } finally {
      if (mountedRef.current) setRunning(false)
    }
  }

  const handleLoadBatch = async (batchId: string): Promise<void> => {
    setError(null)
    stopPolling()
    activeBatchIdRef.current = batchId
    try {
      await applyBatch(batchId)
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    }
  }

  const handleRetry = async (run: CollectionRun): Promise<void> => {
    setError(null)
    try {
      await window.workbench.collection.retryRun(run.id)
      if (!mountedRef.current) return
      const batchId = activeBatchIdRef.current ?? run.batchId
      const next = await applyBatch(batchId)
      if (!mountedRef.current) return
      if (!next.finishedAt && pollRef.current === null) startPolling(batchId)
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    }
  }

  const handleOpenEnv = async (accountId: string): Promise<void> => {
    setError(null)
    try {
      await window.workbench.accounts.openEnv(accountId)
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    }
  }

  const bindingByItem = new Map<string, CollectionBinding>()
  for (const binding of bindings) {
    if (binding) bindingByItem.set(binding.itemId, binding)
  }

  return (
    <section className="accounts-page collection-page">
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      <section className="card">
        <h2>采集管理</h2>
        <div className="toolbar collection-toolbar">
          <label htmlFor="collection-period">账期</label>
          <input
            id="collection-period"
            className="period-input"
            value={period}
            placeholder="YYYY-MM"
            onChange={(e) => setPeriod(e.target.value)}
          />
          <button
            type="button"
            className="primary-button"
            disabled={running}
            onClick={() => void handleRun()}
          >
            一键采集
          </button>
        </div>
      </section>

      <section className="collection-items-section" aria-label="采集项">
        <h2>采集项</h2>
        <div className="collection-items">
          {items.map((item) => (
            <ItemCard
              key={item.id}
              item={item}
              binding={bindingByItem.get(item.id)}
              categories={categories}
              accounts={accounts}
              onSave={handleSave}
            />
          ))}
        </div>
        {items.length === 0 && <p className="empty-hint">暂无采集项</p>}
      </section>

      <section className="card" aria-label="运行结果">
        <h2>运行结果</h2>
        {batch ? (
          <>
            <p className="result-summary">
              {`批次 ${batch.id} · 账期 ${batch.period} `}
              <span className={`badge batch-${batch.finishedAt ? 'done' : 'running'}`}>
                {batch.finishedAt ? '批次已完成' : '批次进行中'}
              </span>
            </p>
            <table className="data-table collection-runs-table">
              <thead>
                <tr>
                  <th>采集项</th>
                  <th>账号</th>
                  <th>状态</th>
                  <th>信息</th>
                  <th>行数摘要</th>
                  <th>解析错误</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {batch.runs.map((run) => (
                  <tr key={run.id}>
                    <td>{run.itemName}</td>
                    <td>{run.accountName}</td>
                    <td>
                      <span className={`badge run-status-${run.status}`}>
                        {RUN_STATUS_LABELS[run.status]}
                      </span>
                    </td>
                    <td>{run.message || '—'}</td>
                    <td>{formatRowCounts(run.rowCounts)}</td>
                    <td>{formatParseErrors(run.parseErrors)}</td>
                    <td className="row-actions">
                      {run.status === 'login_required' && (
                        <button
                          type="button"
                          onClick={() => void handleOpenEnv(run.accountId)}
                        >
                          打开环境登录
                        </button>
                      )}
                      {(run.status === 'failed' || run.status === 'login_required') && (
                        <button type="button" onClick={() => void handleRetry(run)}>
                          重试
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {batch.runs.length === 0 && <p className="empty-hint">该批次暂无运行记录</p>}
          </>
        ) : (
          <p className="empty-hint">尚未运行采集，点击“一键采集”开始</p>
        )}
      </section>

      <section className="card" aria-label="历史批次">
        <h2>历史批次</h2>
        {batches.length === 0 ? (
          <p className="empty-hint">暂无历史批次</p>
        ) : (
          <table className="data-table history-table">
            <thead>
              <tr>
                <th>批次</th>
                <th>账期</th>
                <th>开始时间</th>
                <th>结束时间</th>
                <th>总数</th>
                <th>成功</th>
                <th>失败</th>
                <th>需重新登录</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((summary) => (
                <tr key={summary.id}>
                  <td>
                    <button
                      type="button"
                      className="link-text-button"
                      onClick={() => void handleLoadBatch(summary.id)}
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
    </section>
  )
}
