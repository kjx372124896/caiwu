import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react'
import type { Account } from '../../../core/accounts/accounts'
import type { Category } from '../../../core/accounts/categories'
import type {
  CollectionBatch,
  CollectionBinding,
  CollectionRun,
} from '../../../core/collection/runner'
import type { CollectionItemInfo, ParamField } from '../../../core/collection/types'
import type { WpsSpreadsheet } from '../../../core/accounts/wpsSpreadsheets'
import { WPS_PURCHASE_ITEM_ID } from '../../../core/collection/items/wpsPurchaseRegistration'
import WpsPurchaseConfig, { type WpsPurchaseDraftTable } from '../components/WpsPurchaseConfig'
import Modal from '../components/Modal'
import MonthPicker from '../components/MonthPicker'
import { formatDateTime, lastMonth } from '../utils'

const RUN_STATUS_LABELS: Record<CollectionRun['status'], string> = {
  queued: '排队',
  running: '进行中',
  success: '成功',
  failed: '失败',
  login_required: '需重新登录',
}

const POLL_INTERVAL_MS = 1000

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** A batch keeps old failed runs after a retry; show only the latest run per account. */
function effectiveRuns(runs: CollectionRun[]): CollectionRun[] {
  const byAccount = new Map<string, CollectionRun>()
  for (const run of runs) {
    byAccount.set(run.accountId || run.id, run)
  }
  return [...byAccount.values()]
}

function aggregateStatus(runs: CollectionRun[]): CollectionRun['status'] {
  if (runs.some((run) => run.status === 'running')) return 'running'
  if (runs.some((run) => run.status === 'queued')) return 'queued'
  if (runs.some((run) => run.status === 'failed')) return 'failed'
  if (runs.some((run) => run.status === 'login_required')) return 'login_required'
  return 'success'
}

function totalRows(runs: CollectionRun[]): number {
  let total = 0
  for (const run of runs) {
    for (const value of Object.values(run.rowCounts)) total += Number(value) || 0
  }
  return total
}

function summaryText(runs: CollectionRun[], status: CollectionRun['status']): string {
  if (runs.length === 0) return '—'
  if (status === 'success') return `写入 ${totalRows(runs)} 行`
  const messages = [
    ...new Set(
      runs
        .filter((run) => run.status === 'failed' || run.status === 'login_required')
        .map((run) => run.message)
        .filter((message) => message.length > 0),
    ),
  ]
  return messages.length > 0 ? messages.join('；') : '—'
}

function timeText(runs: CollectionRun[]): string {
  for (let i = runs.length - 1; i >= 0; i--) {
    const value = runs[i].finishedAt ?? runs[i].startedAt
    if (value) return formatDateTime(value)
  }
  return ''
}

export default function CollectionPage(): JSX.Element {
  const [items, setItems] = useState<CollectionItemInfo[]>([])
  const [bindings, setBindings] = useState<CollectionBinding[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [lastRuns, setLastRuns] = useState<Record<string, CollectionRun | null>>({})
  const [period, setPeriod] = useState<string>(() => lastMonth())
  const [error, setError] = useState<string | null>(null)

  const [configItem, setConfigItem] = useState<CollectionItemInfo | null>(null)
  const [draftCategoryId, setDraftCategoryId] = useState('')
  const [draftAccountIds, setDraftAccountIds] = useState<string[]>([])
  const [draftParams, setDraftParams] = useState<Record<string, unknown>>({})
  const [wpsSpreadsheets, setWpsSpreadsheets] = useState<WpsSpreadsheet[]>([])
  const [wpsTables, setWpsTables] = useState<WpsPurchaseDraftTable[]>([])
  const [wpsLoading, setWpsLoading] = useState(false)
  const [saving, setSaving] = useState(false)

  const [activeItemId, setActiveItemId] = useState<string | null>(null)
  const [activeBatch, setActiveBatch] = useState<CollectionBatch | null>(null)

  const mountedRef = useRef(true)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const stopPolling = (): void => {
    if (pollRef.current !== null) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
  }

  const refreshLastRuns = async (): Promise<void> => {
    const runs = await window.workbench.collection.latestRuns()
    if (mountedRef.current) setLastRuns(runs)
  }

  const applyBatch = async (itemId: string, batchId: string): Promise<CollectionBatch | null> => {
    const batch = await window.workbench.collection.getBatch(batchId)
    if (!mountedRef.current) return null
    setActiveItemId(itemId)
    setActiveBatch(batch)
    if (batch.finishedAt) {
      stopPolling()
      try {
        await refreshLastRuns()
      } catch (err) {
        if (mountedRef.current) setError(errorMessage(err))
      }
    }
    return batch
  }

  const startPolling = (itemId: string, batchId: string): void => {
    stopPolling()
    pollRef.current = setInterval(() => {
      void applyBatch(itemId, batchId).catch((err: unknown) => {
        stopPolling()
        if (mountedRef.current) setError(errorMessage(err))
      })
    }, POLL_INTERVAL_MS)
  }

  useEffect(() => {
    mountedRef.current = true
    const load = async (): Promise<void> => {
      setError(null)
      try {
        const [itemList, bindingList, categoryList, accountList, runs] = await Promise.all([
          window.workbench.collection.items(),
          window.workbench.collection.bindings(),
          window.workbench.categories.list(),
          window.workbench.accounts.list(),
          window.workbench.collection.latestRuns(),
        ])
        if (!mountedRef.current) return
        setItems(itemList)
        setBindings(bindingList)
        setCategories(categoryList)
        setAccounts(accountList)
        setLastRuns(runs)
      } catch (err) {
        if (mountedRef.current) setError(errorMessage(err))
      }
    }
    void load()
    return () => {
      mountedRef.current = false
      stopPolling()
    }
  }, [])

  const isBusy = activeBatch !== null && activeBatch.finishedAt === null

  const handleRun = async (item: CollectionItemInfo): Promise<void> => {
    if (isBusy) return
    setError(null)
    stopPolling()
    try {
      setActiveItemId(null)
      setActiveBatch(null)
      const { batchId } = await window.workbench.collection.runItem(item.id, { period })
      if (!mountedRef.current) return
      const batch = await applyBatch(item.id, batchId)
      if (!mountedRef.current || !batch) return
      if (!batch.finishedAt) startPolling(item.id, batchId)
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    }
  }

  const handleRetry = async (run: CollectionRun): Promise<void> => {
    if (isBusy) return
    setError(null)
    stopPolling()
    try {
      await window.workbench.collection.retryRun(run.id)
      if (!mountedRef.current) return
      const batch = await applyBatch(run.itemId, run.batchId)
      if (!mountedRef.current || !batch) return
      if (!batch.finishedAt) startPolling(run.itemId, run.batchId)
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

  const openConfig = (item: CollectionItemInfo): void => {
    setError(null)
    const binding = bindings.find((candidate) => candidate.itemId === item.id)
    const hintCategory = categories.find((category) => category.name === item.categoryHint)
    setDraftCategoryId(binding?.categoryId ?? hintCategory?.id ?? '')
    setDraftAccountIds(binding ? [...binding.accountIds] : [])
    const params: Record<string, unknown> = {}
    for (const field of item.paramFields) {
      const stored = binding?.params?.[field.key]
      params[field.key] = stored !== undefined ? stored : field.default
    }
    setDraftParams(params)
    if (item.id === WPS_PURCHASE_ITEM_ID) {
      const rawTables = binding?.params?.tables
      setWpsTables(
        Array.isArray(rawTables)
          ? (rawTables as WpsPurchaseDraftTable[]).map((table) => ({
              spreadsheetId: String(table.spreadsheetId ?? ''),
              sheetName: String(table.sheetName ?? ''),
              headerRow: Number(table.headerRow) >= 1 ? Math.trunc(Number(table.headerRow)) : 1,
              columns: {
                date: String(table.columns?.date ?? ''),
                subOrderNo: String(table.columns?.subOrderNo ?? ''),
                purchaseNo: String(table.columns?.purchaseNo ?? ''),
                purchaseAmount: String(table.columns?.purchaseAmount ?? ''),
                refundAmount: String(table.columns?.refundAmount ?? ''),
              },
            }))
          : [],
      )
      setWpsSpreadsheets([])
      setWpsLoading(true)
      void window.workbench.wpsSpreadsheets
        .list()
        .then((rows) => {
          if (mountedRef.current) setWpsSpreadsheets(rows)
        })
        .catch((err: unknown) => {
          if (mountedRef.current) setError(errorMessage(err))
        })
        .finally(() => {
          if (mountedRef.current) setWpsLoading(false)
        })
    }
    setConfigItem(item)
  }

  const closeConfig = (): void => {
    if (saving) return
    setConfigItem(null)
    setError(null)
  }

  const handleSaveConfig = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!configItem) return
    setSaving(true)
    setError(null)
    try {
      const params: Record<string, unknown> = {}
      for (const field of configItem.paramFields) {
        const value = draftParams[field.key]
        params[field.key] = value !== undefined ? value : field.default
      }
      const isWps = configItem.id === WPS_PURCHASE_ITEM_ID
      const saved = await window.workbench.collection.saveBinding(configItem.id, {
        categoryId: isWps ? null : draftCategoryId || null,
        accountIds: isWps ? [] : draftAccountIds,
        params: isWps ? { tables: wpsTables } : params,
        enabled: true,
      })
      if (!mountedRef.current) return
      setBindings((current) => [
        ...current.filter((binding) => binding.itemId !== configItem.id),
        saved,
      ])
      setConfigItem(null)
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const summarizeBinding = (item: CollectionItemInfo): string => {
    const binding = bindings.find((candidate) => candidate.itemId === item.id)
    if (item.id === WPS_PURCHASE_ITEM_ID) {
      const tables = binding?.params?.tables
      return Array.isArray(tables) && tables.length > 0
        ? `已配置 ${tables.length} 份表格`
        : '未配置'
    }
    if (!binding || !binding.categoryId) return '未配置账号'
    const category = categories.find((candidate) => candidate.id === binding.categoryId)
    if (!category) return '未配置账号'
    if (binding.accountIds.length === 0) return `${category.name} / 全部账号`
    const names = binding.accountIds
      .map((id) => accounts.find((account) => account.id === id)?.name)
      .filter((name): name is string => Boolean(name))
    return names.length > 0
      ? `${category.name} / ${names.join('、')}`
      : `${category.name} / 全部账号`
  }

  const runsForItem = (item: CollectionItemInfo): CollectionRun[] => {
    if (activeItemId === item.id && activeBatch) return effectiveRuns(activeBatch.runs)
    const last = lastRuns[item.id]
    return last ? [last] : []
  }

  const toggleAccount = (accountId: string, checked: boolean): void => {
    setDraftAccountIds((current) => {
      if (checked) return current.includes(accountId) ? current : [...current, accountId]
      return current.filter((id) => id !== accountId)
    })
  }

  const setParam = (key: string, value: unknown): void => {
    setDraftParams((current) => ({ ...current, [key]: value }))
  }

  const renderParamField = (field: ParamField): JSX.Element => {
    const id = `collection-param-${field.key}`
    const value = draftParams[field.key]
    if (field.kind === 'boolean') {
      return (
        <label className="checkbox-label" key={field.key} htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            checked={Boolean(value)}
            onChange={(event) => setParam(field.key, event.target.checked)}
          />
          {field.label}
        </label>
      )
    }
    return (
      <div className="form-row" key={field.key}>
        <label htmlFor={id}>{field.label}</label>
        <input
          id={id}
          type={field.kind === 'number' ? 'number' : 'text'}
          value={value === undefined || value === null ? '' : String(value)}
          onChange={(event) =>
            setParam(
              field.key,
              field.kind === 'number'
                ? event.target.value === ''
                  ? 0
                  : Number(event.target.value)
                : event.target.value,
            )
          }
        />
      </div>
    )
  }

  const configAccounts = draftCategoryId
    ? accounts.filter((account) => account.categoryId === draftCategoryId)
    : []

  return (
    <section className="accounts-page collection-page">
      {error && !configItem && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      <section className="card">
        <div className="accounts-header">
          <div className="account-heading">
            <h2>采集管理</h2>
          </div>
          <div className="toolbar collection-toolbar">
            <label htmlFor="collection-period">账期</label>
            <MonthPicker id="collection-period" value={period} onChange={setPeriod} />
          </div>
        </div>

        <div className="table-scroll">
          <table className="data-table collection-list-table">
            <thead>
              <tr>
                <th>功能</th>
                <th>账号</th>
                <th>上次采集</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const runs = runsForItem(item)
                const status = runs.length > 0 ? aggregateStatus(runs) : null
                const runningThisItem = activeItemId === item.id && isBusy
                const loginRun = runs.find(
                  (run) => run.status === 'login_required' && run.accountId,
                )
                const retryRun = runs.find(
                  (run) => run.status === 'failed' || run.status === 'login_required',
                )
                return (
                  <tr key={item.id}>
                    <td>
                      <div className="collection-item-name">{item.name}</div>
                      <div className="item-meta collection-item-desc">{item.description}</div>
                    </td>
                    <td>{summarizeBinding(item)}</td>
                    <td>
                      {status ? (
                        <>
                          <span className={`badge run-status-${status}`}>
                            {RUN_STATUS_LABELS[status]}
                          </span>
                          <span className="collection-last-time">{timeText(runs)}</span>
                          <div className="collection-last-message">
                            {summaryText(runs, status)}
                          </div>
                        </>
                      ) : (
                        <span className="empty-hint">尚未采集</span>
                      )}
                    </td>
                    <td className="row-actions">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => openConfig(item)}
                      >
                        配置
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRun(item)}
                      >
                        {runningThisItem ? '采集中…' : '采集'}
                      </button>
                      {loginRun && (
                        <button
                          type="button"
                          onClick={() => void handleOpenEnv(loginRun.executorAccountId ?? loginRun.accountId)}
                        >
                          打开环境登录
                        </button>
                      )}
                      {retryRun && !isBusy && (
                        <button type="button" onClick={() => void handleRetry(retryRun)}>
                          重试
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {items.length === 0 && <p className="empty-hint">暂无采集功能</p>}
      </section>

      {configItem && (
        <Modal
          title={`配置 · ${configItem.name}`}
          onClose={closeConfig}
          closeDisabled={saving}
          className={configItem.id === WPS_PURCHASE_ITEM_ID ? 'wps-purchase-modal-dialog' : undefined}
        >
          {error && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}
          <form
            className="modal-form"
            aria-label={`配置 ${configItem.name}`}
            onSubmit={(event) => void handleSaveConfig(event)}
          >
            {configItem.id === WPS_PURCHASE_ITEM_ID ? (
              wpsLoading ? (
                <p className="empty-hint">加载在线表格…</p>
              ) : (
                <WpsPurchaseConfig
                  spreadsheets={wpsSpreadsheets}
                  storeNameById={Object.fromEntries(accounts.map((account) => [account.id, account.name]))}
                  value={wpsTables}
                  onChange={setWpsTables}
                  disabled={saving}
                />
              )
            ) : (
              <>
                <div className="form-row">
                  <label htmlFor="collection-config-category">分类</label>
                  <select
                    id="collection-config-category"
                    disabled={saving}
                    value={draftCategoryId}
                    onChange={(event) => {
                      setDraftCategoryId(event.target.value)
                      setDraftAccountIds([])
                    }}
                  >
                    <option value="">未绑定分类</option>
                    {categories.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.name}
                      </option>
                    ))}
                  </select>
                </div>

                <fieldset className="link-group">
                  <legend>账号</legend>
                  {configAccounts.map((account) => (
                    <label className="checkbox-label" key={account.id}>
                      <input
                        type="checkbox"
                        disabled={saving}
                        checked={draftAccountIds.includes(account.id)}
                        onChange={(event) => toggleAccount(account.id, event.target.checked)}
                      />
                      {account.name}
                    </label>
                  ))}
                  {draftCategoryId && configAccounts.length === 0 && (
                    <span className="empty-hint">该分类暂无账号</span>
                  )}
                  {!draftCategoryId && <span className="empty-hint">请先选择分类</span>}
                </fieldset>

                {draftCategoryId && draftAccountIds.length === 0 && (
                  <p className="form-hint">未勾选任何账号 = 该分类全部账号</p>
                )}

                {configItem.paramFields.length > 0 && (
                  <div className="param-fields">{configItem.paramFields.map(renderParamField)}</div>
                )}
              </>
            )}

            <div className="modal-actions">
              <button type="button" disabled={saving} onClick={closeConfig}>
                取消
              </button>
              <button type="submit" disabled={saving}>
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  )
}
